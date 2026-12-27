import { blockedDestinationHost } from "../../li1-core/src/destination-host";
import {
  BANNER_NAME_MAX_LENGTH,
  IMAGE_CONTENT_TYPES as IMAGE_CONTENT_TYPE_MAP,
  VIDEO_CONTENT_TYPES as VIDEO_CONTENT_TYPE_MAP,
} from "./banner-limits";
import { BannerApiError } from "./http";
import type {
  BannerAccountWork,
  BannerAuthorizationContext,
  BannerAuthorizedCircle,
  BannerPermission,
  BannerRuntime,
} from "./runtime";

const IMAGE_CONTENT_TYPES = new Set(Object.keys(IMAGE_CONTENT_TYPE_MAP));
const VIDEO_CONTENT_TYPES = new Set(Object.keys(VIDEO_CONTENT_TYPE_MAP));

export type BannerScope = "circle" | "work";

export type BannerRow = {
  id: string;
  scope: BannerScope;
  circle_id: string;
  work_id: string | null;
  name: string | null;
  paused: 0 | 1;
  excluded_work_ids_json: string;
  priority: number;
  starts_at: number | null;
  ends_at: number | null;
  created_by_user_id: string;
  created_at: number;
  updated_at: number;
};

export type BannerVariantRow = {
  banner_id: string;
  locale: string;
  use_default_content: 0 | 1;
  destination_url: string;
  media_key: string;
  media_type: "image" | "video";
  content_type: string;
  file_name: string;
  byte_size: number;
  created_at: number;
  updated_at: number;
};

export type BannerMediaInput = {
  bytes: Uint8Array;
  contentType: string;
  fileName: string;
};

export type BannerDisplayInput = {
  priority: number;
  startsAt: number | null;
  endsAt: number | null;
};

export type BannerVariantInput =
  | {
      locale: string;
      useDefaultContent: true;
    }
  | {
      locale: string;
      useDefaultContent: false;
      destinationUrl: string;
      media?: BannerMediaInput;
    };

export type BannerVariantUpdateInput = BannerVariantInput;

export type ManagedBannerVariant = {
  locale: string;
  useDefaultContent: boolean;
  mediaType: "image" | "video";
  mediaUrl: string;
  previewUrl: string;
  destinationUrl: string;
  fileName: string;
  byteSize: number;
  updatedAt: number;
};

export type ManagedBanner = {
  id: string;
  scope: BannerScope;
  circle: { id: string; name: string };
  work: { id: string; name: string } | null;
  name: string | null;
  paused: boolean;
  excludedWorkIds: string[];
  variants: ManagedBannerVariant[];
  missingLocales: string[];
  priority: number;
  startsAt: number | null;
  endsAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type ManagedCircle = {
  id: string;
  name: string;
  permissions: BannerPermission[];
  languages: Array<{ locale: string; isDefault: boolean }>;
};

export type MediaGuidance = { mode: "pixels" | "ratio"; width: number; height: number; updatedAt: number };

export type ManagedWork = {
  mediaGuidance: MediaGuidance | null;
  id: string;
  name: string;
  circle: { id: string; name: string };
  permissions: BannerPermission[];
  publicUrls: Array<{ locale: string; url: string; isDefault: boolean; li1Link: RecordedLi1Link | null }>;
};

export type RecordedLi1Link = import("@service-arito/brand/contracts").IssuedServiceLink;

export const BANNER_COLUMNS = `id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at, excluded_work_ids_json,
  created_by_user_id, created_at, updated_at`;

export const VARIANT_COLUMNS = `banner_id, locale, use_default_content, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at`;

export function publicMediaUrl(
  runtime: Pick<BannerRuntime, "publicOrigin" | "publicMediaOrigin">,
  row: Pick<BannerVariantRow, "banner_id" | "locale" | "updated_at" | "media_key">,
): string {
  const mediaOrigin = runtime.publicMediaOrigin?.trim().replace(/\/+$/u, "");
  if (mediaOrigin) {
    const encodedKey = row.media_key.split("/").map((segment) => encodeURIComponent(segment)).join("/");
    return `${mediaOrigin}/${encodedKey}?v=${row.updated_at}`;
  }
  return `${runtime.publicOrigin}/public/v2/media/${encodeURIComponent(row.banner_id)}/${encodeURIComponent(row.locale)}?v=${row.updated_at}`;
}

function managedPreviewUrl(
  runtime: Pick<BannerRuntime, "previewPathPrefix">,
  row: Pick<BannerVariantRow, "banner_id" | "locale" | "updated_at">,
): string {
  return `${runtime.previewPathPrefix}/banners/${encodeURIComponent(row.banner_id)}/media/${encodeURIComponent(row.locale)}?v=${row.updated_at}`;
}

export function publicWorkUrl(
  runtime: Pick<BannerRuntime, "publicOrigin">,
  workId: string,
  locale: string,
): string {
  return workUrl(publicWorksBase(runtime), workId, normalizeLocale(locale));
}

export function publicWorksBase(runtime: Pick<BannerRuntime, "publicOrigin">): string {
  return new URL(`${runtime.publicOrigin}/public/v1/works/`).href;
}

export function workUrl(base: string, workId: string, canonicalLocale: string): string {
  return `${base}${encodeURIComponent(workId)}/banners.json?locale=${encodeURIComponent(canonicalLocale)}`;
}

export function normalizeLocale(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 63) {
    throw new BannerApiError(422, "INVALID_LOCALE", "言語コードを確認してください。");
  }
  try {
    const locales = Intl.getCanonicalLocales(trimmed);
    if (locales.length !== 1 || !locales[0]) throw new RangeError("Invalid locale");
    return locales[0];
  } catch {
    throw new BannerApiError(422, "INVALID_LOCALE", "BCP 47形式の言語コードを入力してください。");
  }
}

export function normalizeDestinationUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new BannerApiError(422, "DESTINATION_URL_REQUIRED", "遷移先URLを入力してください。");
  const candidate = /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BannerApiError(422, "INVALID_DESTINATION_URL", "遷移先URLを確認してください。");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || !parsed.hostname) {
    throw new BannerApiError(422, "INVALID_DESTINATION_URL", "httpまたはhttpsのURLを入力してください。");
  }
  if (blockedDestinationHost(parsed)) {
    throw new BannerApiError(422, "INVALID_DESTINATION_URL", "公開されたURLを入力してください。");
  }
  if (parsed.toString().length > 2_048) {
    throw new BannerApiError(422, "DESTINATION_URL_TOO_LONG", "遷移先URLが長すぎます。");
  }
  return parsed.toString();
}

export function normalizeBannerName(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > BANNER_NAME_MAX_LENGTH || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new BannerApiError(422, "INVALID_BANNER_NAME", `管理名は1行、${BANNER_NAME_MAX_LENGTH}文字以内で入力してください。`);
  }
  return trimmed;
}

export function normalizeDisplay(input: BannerDisplayInput): BannerDisplayInput {
  if (!Number.isInteger(input.priority) || input.priority < 0 || input.priority > 9_999) {
    throw new BannerApiError(422, "INVALID_PRIORITY", "優先度は0から9999の整数で入力してください。");
  }
  for (const value of [input.startsAt, input.endsAt]) {
    if (value !== null && (!Number.isInteger(value) || !Number.isFinite(new Date(value).getTime()))) {
      throw new BannerApiError(422, "INVALID_DISPLAY_TIME", "表示期間の日時を確認してください。");
    }
  }
  if (input.startsAt !== null && input.endsAt !== null && input.startsAt >= input.endsAt) {
    throw new BannerApiError(422, "INVALID_DISPLAY_PERIOD", "表示終了日時は開始日時より後にしてください。");
  }
  return input;
}

function mediaTypeFor(contentType: string): "image" | "video" {
  if (IMAGE_CONTENT_TYPES.has(contentType)) return "image";
  if (VIDEO_CONTENT_TYPES.has(contentType)) return "video";
  throw new BannerApiError(422, "UNSUPPORTED_MEDIA_TYPE", "JPEG、PNG、WebP、GIF、AVIF、MP4、WebMを使用できます。");
}

const AVIF_BRANDS = new Set(["avif", "avis"]);
const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "mif2", "msf1"]);
const MP4_BRANDS = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9",
  "mp41", "mp42", "mp71", "avc1", "M4V ", "M4VH", "M4VP", "dash", "msnv",
]);

function hasBytes(bytes: Uint8Array, offset: number, expected: number[]): boolean {
  if (bytes.byteLength < offset + expected.length) return false;
  return expected.every((value, index) => bytes[offset + index] === value);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function isoBmffContentType(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 16 || asciiAt(bytes, 4, 4) !== "ftyp") return null;
  const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (boxSize < 16 || boxSize > bytes.byteLength || (boxSize - 16) % 4 !== 0) return null;
  const brands = [asciiAt(bytes, 8, 4)];
  for (let offset = 16; offset < boxSize; offset += 4) brands.push(asciiAt(bytes, offset, 4));
  if (brands.some((brand) => AVIF_BRANDS.has(brand))) return "image/avif";
  if (brands.some((brand) => HEIF_BRANDS.has(brand))) return null;
  if (brands.some((brand) => MP4_BRANDS.has(brand))) return "video/mp4";
  return null;
}

function readEbmlVint(bytes: Uint8Array, offset: number, keepMarker: boolean): { value: number; length: number } | null {
  const first = bytes[offset];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23;
  if (length > 8 || offset + length > bytes.byteLength) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  for (let index = 1; index < length; index += 1) value = value * 256 + (bytes[offset + index] ?? 0);
  return { value, length };
}

function isWebm(bytes: Uint8Array): boolean {
  if (!hasBytes(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) return false;
  const headerSize = readEbmlVint(bytes, 4, false);
  if (!headerSize) return false;
  let offset = 4 + headerSize.length;
  const end = offset + headerSize.value;
  if (end > bytes.byteLength) return false;
  while (offset < end) {
    const id = readEbmlVint(bytes, offset, true);
    if (!id) return false;
    const size = readEbmlVint(bytes, offset + id.length, false);
    if (!size) return false;
    const dataOffset = offset + id.length + size.length;
    if (dataOffset + size.value > end) return false;
    if (id.value === 0x4282) {
      if (size.value > 16) return false;
      return asciiAt(bytes, dataOffset, size.value).replace(/\0+$/u, "") === "webm";
    }
    offset = dataOffset + size.value;
  }
  return false;
}

function detectMediaContentType(bytes: Uint8Array): string | null {
  if (hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (hasBytes(bytes, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (bytes.byteLength >= 6 && ["GIF87a", "GIF89a"].includes(asciiAt(bytes, 0, 6))) return "image/gif";
  if (bytes.byteLength >= 12 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") return "image/webp";
  if (isWebm(bytes)) return "video/webm";
  return isoBmffContentType(bytes);
}

function normalizeFileName(raw: string): string {
  const name = raw.split(/[\\/]/u).filter(Boolean).at(-1)?.replace(/[\u0000-\u001f\u007f]/gu, "").trim();
  if (!name || name === "." || name.includes("..") || name.length > 255) {
    throw new BannerApiError(422, "INVALID_FILE_NAME", "ファイル名を確認してください。");
  }
  return name;
}

export function validateMedia(
  runtime: BannerRuntime,
  media: BannerMediaInput,
): { mediaType: "image" | "video"; contentType: string; fileName: string } {
  if (media.bytes.byteLength === 0) throw new BannerApiError(422, "EMPTY_MEDIA", "画像または動画を選択してください。");
  const maxBytes = runtime.maxMediaBytes;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("MAX_MEDIA_BYTES must be a positive integer.");
  if (media.bytes.byteLength > maxBytes) {
    throw new BannerApiError(413, "MEDIA_TOO_LARGE", `画像または動画は${Math.floor(maxBytes / 1024 / 1024)}MB以下にしてください。`);
  }
  const fileName = normalizeFileName(media.fileName);
  const declared = media.contentType.toLowerCase();
  const mediaType = mediaTypeFor(declared);
  const detected = detectMediaContentType(media.bytes);
  if (!detected) {
    throw new BannerApiError(422, "UNSUPPORTED_MEDIA_TYPE", "ファイルの内容からJPEG、PNG、WebP、GIF、AVIF、MP4、WebMのいずれかと判定できませんでした。");
  }
  if (detected !== declared) {
    throw new BannerApiError(422, "MEDIA_TYPE_MISMATCH", "ファイルの内容と形式が一致しません。", {
      declaredContentType: declared,
      detectedContentType: detected,
    });
  }
  return { mediaType, contentType: detected, fileName };
}

export function circleForPermission(
  authorization: BannerAuthorizationContext,
  circleId: string,
  permission: BannerPermission,
): BannerAuthorizedCircle {
  const circle = authorization.circles.find((item) => item.id === circleId);
  if (!circle) throw new BannerApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (!circle.permissions.includes(permission)) {
    throw new BannerApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return circle;
}

export function circleScopeForPermission(
  authorization: BannerAuthorizationContext,
  circleId: string,
  permission: BannerPermission,
): BannerAuthorizedCircle {
  const circle = circleForPermission(authorization, circleId, permission);
  if (circle.workScoped === true) {
    throw new BannerApiError(
      403,
      "WORK_SCOPE_RESTRICTED",
      "作品制限付きの連携ではサークル共通のリソースにアクセスできません。",
    );
  }
  return circle;
}

export function circleAndWork(
  authorization: BannerAuthorizationContext,
  workId: string,
  permission: BannerPermission,
): { circle: BannerAuthorizedCircle; work: BannerAccountWork } {
  for (const circle of authorization.circles) {
    const work = circle.works.find((item) => item.id === workId);
    if (work) return checkedWork({ circle, work }, permission);
  }
  return checkedWork(undefined, permission);
}

export type WorkTarget = { circle: BannerAuthorizedCircle; work: BannerAccountWork };

function checkedWork(target: WorkTarget | undefined, permission: BannerPermission): WorkTarget {
  if (!target) throw new BannerApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  if (!target.circle.permissions.includes(permission)) {
    throw new BannerApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return target;
}

export function bannerTarget(
  authorization: BannerAuthorizationContext,
  row: Pick<BannerRow, "scope" | "circle_id" | "work_id">,
  permission: BannerPermission,
  works?: ReadonlyMap<string, WorkTarget>,
): { circle: BannerAuthorizedCircle; work: BannerAccountWork | null } {
  if (row.scope === "circle") {
    if (row.work_id !== null) throw new Error("Circle banner must not have a work ID.");
    return { circle: circleScopeForPermission(authorization, row.circle_id, permission), work: null };
  }
  if (row.work_id === null) throw new Error("Work banner must have a work ID.");
  const target = works ? checkedWork(works.get(row.work_id), permission) : circleAndWork(authorization, row.work_id, permission);
  if (target.circle.id !== row.circle_id) throw new Error("Banner circle and work do not match.");
  return target;
}

export function managedBanner(
  runtime: BannerRuntime,
  row: BannerRow,
  variants: BannerVariantRow[],
  { circle, work }: ReturnType<typeof bannerTarget>,
): ManagedBanner {
  const languages = work ? workLanguageSettings(work) : circleLanguageSettings(circle);
  const configured = new Set(variants.map(variant => variant.locale));
  return {
    id: row.id,
    scope: row.scope,
    circle: { id: circle.id, name: circle.name },
    work: work ? { id: work.id, name: work.name } : null,
    name: row.name,
    paused: row.paused === 1,
    excludedWorkIds: JSON.parse(row.excluded_work_ids_json),
    missingLocales: languages.locales.filter(locale => !configured.has(locale)),
    variants: [...variants].sort((left, right) => left.locale.localeCompare(right.locale)).map((variant) => ({
      locale: variant.locale,
      useDefaultContent: variant.use_default_content === 1,
      mediaType: variant.media_type,
      mediaUrl: publicMediaUrl(runtime, variant),
      previewUrl: managedPreviewUrl(runtime, variant),
      destinationUrl: variant.destination_url,
      fileName: variant.file_name,
      byteSize: variant.byte_size,
      updatedAt: variant.updated_at,
    })),
    priority: row.priority,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type EffectiveLanguageSettings = {
  primaryLocale: string | null;
  locales: string[];
};

export const DEFAULT_LANGUAGE_SETTINGS: EffectiveLanguageSettings = {
  primaryLocale: "ja",
  locales: ["ja"],
};

export function workLanguageSettings(work: BannerAccountWork): EffectiveLanguageSettings {
  if (!work.languageSettings || work.languageSettings.locales.length === 0) {
    return DEFAULT_LANGUAGE_SETTINGS;
  }
  return work.languageSettings;
}

export function circleLanguageSettings(circle: BannerAuthorizedCircle): EffectiveLanguageSettings {
  const configured = circle.works.flatMap((work) =>
    work.languageSettings && work.languageSettings.locales.length > 0 ? [work.languageSettings] : [],
  );
  if (configured.length === 0) {
    return DEFAULT_LANGUAGE_SETTINGS;
  }
  const locales: string[] = [];
  for (const settings of configured) {
    for (const locale of settings.locales) {
      if (!locales.includes(locale)) locales.push(locale);
    }
  }
  const primaryLocales = new Set(configured.map((settings) => settings.primaryLocale));
  return {
    primaryLocale: primaryLocales.size === 1 ? configured[0]?.primaryLocale ?? null : null,
    locales,
  };
}

export function assertAllowedLocales(
  configured: EffectiveLanguageSettings,
  locales: string[],
): EffectiveLanguageSettings {
  const allowed = new Set(configured.locales);
  const invalid = locales.filter((locale) => !allowed.has(locale));
  if (invalid.length > 0) {
    throw new BannerApiError(422, "LOCALE_NOT_CONFIGURED", "ReleaseKitの作品に設定されていない言語が含まれています。", {
      locales: invalid,
    });
  }
  return configured;
}

export function ensureUniqueVariants<T extends { locale: string }>(variants: T[]): T[] {
  if (variants.length === 0) {
    throw new BannerApiError(422, "BANNER_VARIANTS_REQUIRED", "少なくとも1つの言語の表示内容を設定してください。");
  }
  const normalized = variants.map((variant) => ({ ...variant, locale: normalizeLocale(variant.locale) }));
  if (new Set(normalized.map((variant) => variant.locale)).size !== normalized.length) {
    throw new BannerApiError(422, "DUPLICATE_BANNER_LOCALE", "同じ言語の表示内容を重複して設定できません。");
  }
  return normalized;
}

export function defaultLocaleForLinkedVariants<T extends { locale: string; useDefaultContent: boolean }>(
  variants: T[],
  languages: EffectiveLanguageSettings,
): string | null {
  const linked = variants.filter((variant) => variant.useDefaultContent);
  if (linked.length === 0) return null;
  const defaultLocale = languages.primaryLocale;
  if (!defaultLocale) {
    throw new BannerApiError(
      422,
      "CIRCLE_PRIMARY_LOCALE_MISMATCH",
      "サークル共通バナーを基準言語へ連動するには、対象作品の基準言語を揃えてください。",
    );
  }
  if (linked.some((variant) => variant.locale === defaultLocale)) {
    throw new BannerApiError(
      422,
      "DEFAULT_VARIANT_CANNOT_LINK",
      "基準言語の表示内容を基準言語へ連動することはできません。",
      { locale: defaultLocale },
    );
  }
  if (!variants.some((variant) => variant.locale === defaultLocale)) {
    throw new BannerApiError(
      422,
      "DEFAULT_LANGUAGE_VARIANT_REQUIRED",
      "基準言語と連動するには、基準言語の表示内容が必要です。",
      { locale: defaultLocale },
    );
  }
  return defaultLocale;
}

export type BannerCreateInput = {
  excludedWorkIds?: string[];
  variants: BannerVariantInput[];
  name?: string | null;
  paused?: boolean;
  sourceBannerId?: string;
} & BannerDisplayInput;

export async function bannerRow(runtime: BannerRuntime, bannerId: string): Promise<BannerRow> {
  const row = await runtime.db.prepare(
    `SELECT ${BANNER_COLUMNS} FROM banners WHERE id = ?`,
  ).bind(bannerId).first<BannerRow>();
  if (!row) throw new BannerApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  return row;
}

export type PublicMediaOwner = { circleId: string; workId: string | null };

export type NotModified = { status: 304; object: R2Object; contentType: string };

export type PublicMedia =
  | { status: 404; nextChangeAt: number | null }
  | Extract<ManagedMedia, { status: 416 }>
  | ((Exclude<ManagedMedia, { status: 416 }> | NotModified) & { endsAt: number | null; owner: PublicMediaOwner });

export type ManagedMedia =
  | {
      status: 200;
      object: R2ObjectBody;
      contentType: string;
    }
  | {
      status: 206;
      object: R2ObjectBody;
      contentType: string;
      range: { offset: number; length: number };
    }
  | {
      status: 416;
      object: R2Object;
      contentType: string;
    };
