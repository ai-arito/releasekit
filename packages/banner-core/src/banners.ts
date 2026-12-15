import {
  BANNER_NAME_MAX_LENGTH,
  IMAGE_CONTENT_TYPES as IMAGE_CONTENT_TYPE_MAP,
  VIDEO_CONTENT_TYPES as VIDEO_CONTENT_TYPE_MAP,
} from "./banner-limits";
import {
  BANNER_POST_COMMIT_TIMEOUT_MS,
  bannerCacheTags,
  deletedBannerMutationStatement,
  queuePurge,
  type BannerCacheMutation,
} from "./banner-cache";
import { boundedOperation } from "./bounded-operation";
import { now } from "./crypto";
import { BannerApiError } from "./http";
import type {
  BannerAccountWork,
  BannerAuthorizationContext,
  BannerAuthorizedCircle,
  BannerCacheFlushOptions,
  BannerPermission,
  BannerRuntime,
} from "./runtime";

const IMAGE_CONTENT_TYPES = new Set(Object.keys(IMAGE_CONTENT_TYPE_MAP));
const VIDEO_CONTENT_TYPES = new Set(Object.keys(VIDEO_CONTENT_TYPE_MAP));

export type BannerScope = "circle" | "work";

type BannerRow = {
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

type BannerVariantRow = {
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

export type BannerVariantUpdateInput =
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

type Li1LinkRow = {
  work_id: string;
  locale: string;
  circle_id: string;
  link_id: string;
  code: string;
  fixed_url: string;
  destination_url: string;
  created_by_user_id: string;
  created_at: number;
};

function recordedLi1Link(row: Li1LinkRow): RecordedLi1Link {
  return {
    id: row.link_id,
    code: row.code,
    fixedUrl: row.fixed_url,
    destinationUrl: row.destination_url,
    source: "banner",
    workId: row.work_id,
  };
}

const BANNER_COLUMNS = `id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at, excluded_work_ids_json,
  created_by_user_id, created_at, updated_at`;

export { BANNER_NAME_MAX_LENGTH };
const VARIANT_COLUMNS = `banner_id, locale, use_default_content, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at`;

function publicMediaUrl(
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

function publicWorksBase(runtime: Pick<BannerRuntime, "publicOrigin">): string {
  return new URL(`${runtime.publicOrigin}/public/v1/works/`).href;
}

function workUrl(base: string, workId: string, canonicalLocale: string): string {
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

function validateMedia(
  runtime: BannerRuntime,
  media: BannerMediaInput,
): { mediaType: "image" | "video"; contentType: string } {
  if (media.bytes.byteLength === 0) throw new BannerApiError(422, "EMPTY_MEDIA", "画像または動画を選択してください。");
  const maxBytes = runtime.maxMediaBytes;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("MAX_MEDIA_BYTES must be a positive integer.");
  if (media.bytes.byteLength > maxBytes) {
    throw new BannerApiError(413, "MEDIA_TOO_LARGE", `画像または動画は${Math.floor(maxBytes / 1024 / 1024)}MB以下にしてください。`);
  }
  const fileName = media.fileName.trim();
  if (!fileName || fileName.length > 255) throw new BannerApiError(422, "INVALID_FILE_NAME", "ファイル名を確認してください。");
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
  return { mediaType, contentType: detected };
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

type WorkTarget = { circle: BannerAuthorizedCircle; work: BannerAccountWork };

function checkedWork(target: WorkTarget | undefined, permission: BannerPermission): WorkTarget {
  if (!target) throw new BannerApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  if (!target.circle.permissions.includes(permission)) {
    throw new BannerApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return target;
}

function bannerTarget(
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

function managedBanner(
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

const DEFAULT_LANGUAGE_SETTINGS: EffectiveLanguageSettings = {
  primaryLocale: "ja",
  locales: ["ja"],
};

function workLanguageSettings(work: BannerAccountWork): EffectiveLanguageSettings {
  if (!work.languageSettings || work.languageSettings.locales.length === 0) {
    return DEFAULT_LANGUAGE_SETTINGS;
  }
  return work.languageSettings;
}

function circleLanguageSettings(circle: BannerAuthorizedCircle): EffectiveLanguageSettings {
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

export async function listCircles(
  _runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
): Promise<ManagedCircle[]> {
  return authorization.circles
    .filter((circle) => circle.permissions.includes("banner.view"))
    .map((circle) => {
      const settings = circleLanguageSettings(circle);
      return {
        id: circle.id,
        name: circle.name,
        permissions: circle.permissions,
        languages: settings.locales.map((locale) => ({
          locale,
          isDefault: locale === settings.primaryLocale,
        })),
      };
    });
}

// UUID arrays stay below D1's per-value limit while using one bind parameter.
const ID_BATCH_SIZE = 10_000;

export async function listWorks(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
): Promise<ManagedWork[]> {
  type WorkMediaGuidanceRow = {
    work_id: string;
    circle_id: string;
    mode: "pixels" | "ratio";
    width: number;
    height: number;
    updated_at: number;
  };
  const guidanceByCircle = new Map<string, Map<string, WorkMediaGuidanceRow>>();
  const linksByCircle = new Map<string, Map<string, Map<string, Li1LinkRow>>>();
  const viewableCircles = authorization.circles.filter((circle) => circle.permissions.includes("banner.view"));
  const workIds = viewableCircles.flatMap((circle) => circle.works.map((work) => work.id));
  if (!workIds.length) return [];
  const base = publicWorksBase(runtime);
  const canonicalLocales = new Map<string, string>();
  for (let offset = 0; offset < workIds.length; offset += ID_BATCH_SIZE) {
    const page = JSON.stringify(workIds.slice(offset, offset + ID_BATCH_SIZE));
    const [guidanceResult, linkResult] = await runtime.db.batch([
      runtime.db.prepare(`SELECT work_id, circle_id, mode, width, height, updated_at FROM work_media_guidance WHERE work_id IN (SELECT value FROM json_each(?))`).bind(page),
      runtime.db.prepare(`SELECT * FROM public_json_li1_links WHERE work_id IN (SELECT value FROM json_each(?))`).bind(page),
    ]);
    if (!guidanceResult || !linkResult) throw new Error("D1 listWorks batch did not return every statement result.");
    for (const row of guidanceResult.results as WorkMediaGuidanceRow[]) {
      let workGuidance = guidanceByCircle.get(row.circle_id);
      if (!workGuidance) {
        workGuidance = new Map();
        guidanceByCircle.set(row.circle_id, workGuidance);
      }
      if (!workGuidance.has(row.work_id)) workGuidance.set(row.work_id, row);
    }
    for (const row of linkResult.results as Li1LinkRow[]) {
      let circleLinks = linksByCircle.get(row.circle_id);
      if (!circleLinks) {
        circleLinks = new Map();
        linksByCircle.set(row.circle_id, circleLinks);
      }
      let workLinks = circleLinks.get(row.work_id);
      if (!workLinks) {
        workLinks = new Map();
        circleLinks.set(row.work_id, workLinks);
      }
      if (!workLinks.has(row.locale)) workLinks.set(row.locale, row);
    }
  }
  return viewableCircles.flatMap((circle) => circle.works.map((work) => ({
    id: work.id,
    name: work.name,
    circle: { id: circle.id, name: circle.name },
    permissions: circle.permissions,
    mediaGuidance: (() => {
      const row = guidanceByCircle.get(circle.id)?.get(work.id);
      return row ? { mode: row.mode, width: row.width, height: row.height, updatedAt: row.updated_at } : null;
    })(),
    publicUrls: (() => {
      const effective = workLanguageSettings(work);
      return effective.locales.map((locale) => {
        const link = linksByCircle.get(circle.id)?.get(work.id)?.get(locale);
        const canonicalLocale = canonicalLocales.get(locale) ?? normalizeLocale(locale);
        canonicalLocales.set(locale, canonicalLocale);
        return {
          url: workUrl(base, work.id, canonicalLocale),
          locale,
          isDefault: locale === effective.primaryLocale,
          li1Link: link ? recordedLi1Link(link) : null,
        };
      });
    })(),
  })));
}

export async function setWorkMediaGuidance(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  input: {
    workId: string;
    guidance: Omit<MediaGuidance, "updatedAt"> | null;
    expectedUpdatedAt: number | null;
  },
): Promise<MediaGuidance | null> {
  const { circle } = circleAndWork(authorization, input.workId, "banner.update");
  await runtime.limitOperation(`circle:${circle.id}`);
  const updatedAt = Math.max(now(), (input.expectedUpdatedAt ?? 0) + 1);
  const guidance = input.guidance;
  let result: D1Result;
  if (guidance === null) {
    if (input.expectedUpdatedAt === null) {
      throw new BannerApiError(422, "GUIDANCE_VERSION_REQUIRED", "解除する推奨設定の版を指定してください。");
    }
    result = await runtime.db.prepare(
      "DELETE FROM work_media_guidance WHERE work_id = ? AND circle_id = ? AND updated_at = ?",
    ).bind(input.workId, circle.id, input.expectedUpdatedAt).run();
  } else if (input.expectedUpdatedAt === null) {
    result = await runtime.db.prepare(
      "INSERT OR IGNORE INTO work_media_guidance (work_id, circle_id, mode, width, height, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(input.workId, circle.id, guidance.mode, guidance.width, guidance.height, updatedAt).run();
  } else {
    result = await runtime.db.prepare(
      "UPDATE work_media_guidance SET mode = ?, width = ?, height = ?, updated_at = ? WHERE work_id = ? AND circle_id = ? AND updated_at = ?",
    ).bind(guidance.mode, guidance.width, guidance.height, updatedAt, input.workId, circle.id, input.expectedUpdatedAt).run();
  }
  if (result.meta.changes !== 1) {
    throw new BannerApiError(409, "GUIDANCE_CONFLICT", "推奨設定が別の操作で変更されています。最新の設定を読み込んでください。");
  }
  return guidance ? { ...guidance, updatedAt } : null;
}

export async function recordedPublicJsonLi1Link(
  runtime: Pick<BannerRuntime, "db">,
  target: { circleId: string; workId: string; locale: string },
): Promise<RecordedLi1Link | null> {
  const row = await runtime.db.prepare(
    "SELECT * FROM public_json_li1_links WHERE work_id = ? AND locale = ? AND circle_id = ?",
  ).bind(target.workId, target.locale, target.circleId).first<Li1LinkRow>();
  return row ? recordedLi1Link(row) : null;
}

export async function recordPublicJsonLi1Link(
  runtime: Pick<BannerRuntime, "db">,
  target: { circleId: string; workId: string; locale: string },
  link: RecordedLi1Link,
  userId: string,
): Promise<RecordedLi1Link> {
  await runtime.db.prepare(
    `INSERT INTO public_json_li1_links
      (work_id, locale, circle_id, link_id, code, fixed_url, destination_url, created_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(work_id, locale) DO UPDATE SET
       circle_id = excluded.circle_id, link_id = excluded.link_id, code = excluded.code,
       fixed_url = excluded.fixed_url, destination_url = excluded.destination_url,
       created_by_user_id = excluded.created_by_user_id, created_at = excluded.created_at
     WHERE public_json_li1_links.circle_id <> excluded.circle_id`,
  ).bind(target.workId, target.locale, target.circleId, link.id, link.code, link.fixedUrl, link.destinationUrl, userId, now()).run();
  const recorded = await recordedPublicJsonLi1Link(runtime, target);
  if (!recorded) throw new Error("Recorded li1 link was not found.");
  return recorded;
}

export async function publicWorkLinkTarget(
  runtime: Pick<BannerRuntime, "publicOrigin">,
  authorization: BannerAuthorizationContext,
  input: { workId: string; locale: string },
): Promise<{ circleId: string; workId: string; locale: string; destinationUrl: string }> {
  const { circle, work } = circleAndWork(authorization, input.workId, "banner.view");
  const locale = normalizeLocale(input.locale);
  if (!workLanguageSettings(work).locales.includes(locale)) {
    throw new BannerApiError(422, "PUBLIC_URL_NOT_FOUND", "この言語の公開JSON URLはありません。");
  }
  return {
    circleId: circle.id,
    workId: input.workId,
    locale,
    destinationUrl: publicWorkUrl(runtime, input.workId, locale),
  };
}

async function managedBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  rows: BannerRow[],
): Promise<ManagedBanner[]> {
  if (rows.length === 0) return [];
  const works = new Map<string, WorkTarget>();
  if (rows.some((row) => row.scope === "work")) {
    for (const circle of authorization.circles) {
      for (const work of circle.works) {
        if (!works.has(work.id)) works.set(work.id, { circle, work });
      }
    }
  }
  const targets = rows.map((row) => bannerTarget(authorization, row, "banner.view", works));
  const variants = new Map<string, BannerVariantRow[]>();
  for (let offset = 0; offset < rows.length; offset += ID_BATCH_SIZE) {
    const ids = rows.slice(offset, offset + ID_BATCH_SIZE).map((row) => row.id);
    const page = await runtime.db.prepare(
      `SELECT ${VARIANT_COLUMNS} FROM banner_variants
       WHERE banner_id IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(ids)).all<BannerVariantRow>();
    for (const variant of page.results) {
      const group = variants.get(variant.banner_id);
      if (group) group.push(variant);
      else variants.set(variant.banner_id, [variant]);
    }
  }
  return rows.map((row, index) => managedBanner(runtime, row, variants.get(row.id) ?? [], targets[index]!));
}

export async function listBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  workId?: string,
): Promise<ManagedBanner[]> {
  if (workId) return listWorkBanners(runtime, authorization, workId);
  const viewableCircles = authorization.circles.filter((circle) => circle.permissions.includes("banner.view"));
  const circleIds = viewableCircles.map((circle) => circle.id);
  if (circleIds.length === 0) return [];
  const circleScopeAllowedIds = new Set(
    viewableCircles.filter((circle) => circle.workScoped !== true).map((circle) => circle.id),
  );
  const allowedWorkKeys = new Set(
    viewableCircles.flatMap((circle) => circle.works.map((work) => `${circle.id}:${work.id}`)),
  );
  const placeholders = circleIds.map(() => "?").join(", ");
  const rows = await runtime.db.prepare(
    `SELECT ${BANNER_COLUMNS}
     FROM banners WHERE circle_id IN (${placeholders})
     ORDER BY priority, created_at DESC, id DESC`,
  ).bind(...circleIds).all<BannerRow>();
  return managedBanners(runtime, authorization, rows.results.filter(
    (row) => (row.scope === "circle" && circleScopeAllowedIds.has(row.circle_id))
      || (row.scope === "work" && row.work_id !== null && allowedWorkKeys.has(`${row.circle_id}:${row.work_id}`)),
  ));
}

export async function listWorkBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  workId: string,
): Promise<ManagedBanner[]> {
  circleAndWork(authorization, workId, "banner.view");
  const rows = await runtime.db.prepare(
    `SELECT ${BANNER_COLUMNS}
     FROM banners WHERE scope = 'work' AND work_id = ?
     ORDER BY priority, created_at DESC, id DESC`,
  ).bind(workId).all<BannerRow>();
  return managedBanners(runtime, authorization, rows.results);
}

export async function listCircleBanners(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  circleId: string,
): Promise<ManagedBanner[]> {
  circleScopeForPermission(authorization, circleId, "banner.view");
  const rows = await runtime.db.prepare(
    `SELECT ${BANNER_COLUMNS}
     FROM banners WHERE scope = 'circle' AND circle_id = ?
     ORDER BY priority, created_at DESC, id DESC`,
  ).bind(circleId).all<BannerRow>();
  return managedBanners(runtime, authorization, rows.results);
}

function assertAllowedLocales(
  configured: EffectiveLanguageSettings,
  locales: string[],
): EffectiveLanguageSettings {
  const allowed = new Set(configured.locales);
  const invalid = locales.filter((locale) => !allowed.has(locale));
  if (invalid.length > 0) {
    throw new BannerApiError(422, "LOCALE_NOT_CONFIGURED", "account.aritoの作品に設定されていない言語が含まれています。", {
      locales: invalid,
    });
  }
  return configured;
}

function ensureUniqueVariants<T extends { locale: string }>(variants: T[]): T[] {
  if (variants.length === 0) {
    throw new BannerApiError(422, "BANNER_VARIANTS_REQUIRED", "少なくとも1つの言語の表示内容を設定してください。");
  }
  const normalized = variants.map((variant) => ({ ...variant, locale: normalizeLocale(variant.locale) }));
  if (new Set(normalized.map((variant) => variant.locale)).size !== normalized.length) {
    throw new BannerApiError(422, "DUPLICATE_BANNER_LOCALE", "同じ言語の表示内容を重複して設定できません。");
  }
  return normalized;
}

function defaultLocaleForLinkedVariants<T extends { locale: string; useDefaultContent: boolean }>(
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
  if (linked.length > 0 && !variants.some((variant) => variant.locale === defaultLocale)) {
    throw new BannerApiError(
      422,
      "DEFAULT_LANGUAGE_VARIANT_REQUIRED",
      "基準言語と連動するには、基準言語の表示内容が必要です。",
      { locale: defaultLocale },
    );
  }
  return defaultLocale;
}

function hasSameVariantContent(left: BannerVariantRow, right: BannerVariantRow): boolean {
  return left.use_default_content === right.use_default_content
    && left.destination_url === right.destination_url
    && left.media_key === right.media_key
    && left.media_type === right.media_type
    && left.content_type === right.content_type
    && left.file_name === right.file_name
    && left.byte_size === right.byte_size;
}

function maxCircleMediaBytes(runtime: BannerRuntime): number {
  const maxBytes = runtime.maxCircleMediaBytes;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("MAX_CIRCLE_MEDIA_BYTES must be a positive integer.");
  return maxBytes;
}

async function assertCircleStorageAvailable(
  runtime: BannerRuntime,
  circleId: string,
  uploadBytes: number,
  releasedMediaKeys: ReadonlySet<string>,
): Promise<void> {
  if (uploadBytes === 0) return;
  const stored = await runtime.db.prepare(
    `SELECT DISTINCT v.media_key, v.byte_size
     FROM banner_variants v JOIN banners b ON b.id = v.banner_id
     WHERE b.circle_id = ?`,
  ).bind(circleId).all<Pick<BannerVariantRow, "media_key" | "byte_size">>();
  const usedBytes = stored.results
    .filter((row) => !releasedMediaKeys.has(row.media_key))
    .reduce((total, row) => total + row.byte_size, 0);
  const limitBytes = maxCircleMediaBytes(runtime);
  if (usedBytes + uploadBytes > limitBytes) {
    throw new BannerApiError(
      413,
      "CIRCLE_STORAGE_LIMIT_EXCEEDED",
      `サークルの保存容量の上限（${Math.floor(limitBytes / 1024 / 1024)}MB）を超えるため保存できません。不要なバナーを削除してください。`,
      { limitBytes, usedBytes, uploadBytes },
    );
  }
}

function maxGlobalMediaBytes(runtime: BannerRuntime): number {
  const maxBytes = runtime.maxGlobalMediaBytes;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error("MAX_GLOBAL_MEDIA_BYTES must be a positive integer.");
  return maxBytes;
}

async function assertGlobalStorageAvailable(
  runtime: BannerRuntime,
  uploadBytes: number,
): Promise<void> {
  if (uploadBytes === 0) return;
  const row = await runtime.db.prepare("SELECT total_bytes FROM r2_media_usage WHERE id = 1")
    .first<{ total_bytes: number }>();
  const usedBytes = row?.total_bytes ?? 0;
  const limitBytes = maxGlobalMediaBytes(runtime);
  if (usedBytes + uploadBytes > limitBytes) {
    throw new BannerApiError(
      413,
      "GLOBAL_STORAGE_LIMIT_EXCEEDED",
      "サービス全体の保存容量の上限に達したため保存できません。しばらくしてから再度お試しください。",
      { limitBytes, usedBytes, uploadBytes },
    );
  }
}

function globalStorageCheckStatement(runtime: BannerRuntime, uploadBytes: number): D1PreparedStatement {
  return runtime.db.prepare(
    `INSERT INTO banner_mutation_checks (valid)
     SELECT CASE WHEN COALESCE((SELECT total_bytes FROM r2_media_usage WHERE id = 1), 0) + ? <= ? THEN 1 ELSE 0 END`,
  ).bind(uploadBytes, maxGlobalMediaBytes(runtime));
}

function incrementGlobalMediaUsageStatement(runtime: BannerRuntime, uploadBytes: number): D1PreparedStatement {
  return runtime.db.prepare(
    `UPDATE r2_media_usage SET total_bytes = total_bytes + ? WHERE id = 1`,
  ).bind(uploadBytes);
}

function circleStorageCheckStatement(runtime: BannerRuntime, circleId: string): D1PreparedStatement {
  return runtime.db.prepare(
    `INSERT INTO banner_mutation_checks (valid)
     SELECT CASE WHEN COALESCE((
       SELECT SUM(byte_size) FROM (
         SELECT DISTINCT variant.media_key, variant.byte_size
         FROM banner_variants variant JOIN banners banner ON banner.id = variant.banner_id
         WHERE banner.circle_id = ?
       )
     ), 0) <= ? THEN 1 ELSE 0 END`,
  ).bind(circleId, maxCircleMediaBytes(runtime));
}

function excludedWorks(scope: BannerScope, circle: BannerAuthorizedCircle, ids: readonly string[]): string[] {
  if (scope !== "circle" && ids.length > 0) {
    throw new BannerApiError(422, "INVALID_EXCLUDED_WORKS", "作品別バナーに除外作品は指定できません。");
  }
  if (ids.length > 1000 || ids.some((id) => !circle.works.some((work) => work.id === id))) {
    throw new BannerApiError(422, "INVALID_EXCLUDED_WORKS", "除外する作品はこのサークルの作品から選んでください。");
  }
  return [...new Set(ids)].sort();
}

export type BannerCreateInput = {
  excludedWorkIds?: string[];
  variants: BannerVariantInput[];
  name?: string | null;
  paused?: boolean;
  sourceBannerId?: string;
} & BannerDisplayInput;

async function duplicationSource(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  target: { scope: BannerScope; circleId: string; workId: string | null },
  sourceBannerId: string,
): Promise<BannerVariantRow[]> {
  const source = await bannerRow(runtime, sourceBannerId);
  bannerTarget(authorization, source, "banner.view");
  if (source.scope !== target.scope || source.circle_id !== target.circleId || source.work_id !== target.workId) {
    throw new BannerApiError(422, "SOURCE_SCOPE_MISMATCH", "複製元と同じ作品（サークル共通はサークル共通）にだけ複製できます。");
  }
  return bannerVariantRows(runtime, source.id);
}

async function createBanner(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  target: { scope: "circle"; circleId: string } | { scope: "work"; workId: string },
  input: BannerCreateInput,
  options?: BannerCacheFlushOptions,
): Promise<ManagedBanner> {
  const targetContext = target.scope === "circle"
    ? { circle: circleScopeForPermission(authorization, target.circleId, "banner.create"), work: null }
    : circleAndWork(authorization, target.workId, "banner.create");
  await runtime.limitOperation(`circle:${targetContext.circle.id}`);
  const display = normalizeDisplay(input);
  const name = normalizeBannerName(input.name ?? null);
  const excludedWorkIds = excludedWorks(target.scope, targetContext.circle, input.excludedWorkIds ?? []);
  const variants = ensureUniqueVariants(input.variants);
  const languages = assertAllowedLocales(
    targetContext.work
      ? workLanguageSettings(targetContext.work)
      : circleLanguageSettings(targetContext.circle),
    variants.map((variant) => variant.locale),
  );
  const defaultLocale = defaultLocaleForLinkedVariants(variants, languages);
  const sourceVariants = input.sourceBannerId === undefined
    ? null
    : await duplicationSource(runtime, authorization, {
      scope: target.scope,
      circleId: targetContext.circle.id,
      workId: targetContext.work?.id ?? null,
    }, input.sourceBannerId);
  const copiedFrom = new Map<string, BannerVariantRow>();
  for (const variant of variants) {
    if (variant.useDefaultContent || variant.media) continue;
    const source = sourceVariants?.find((item) => item.locale === variant.locale);
    if (!source) {
      throw new BannerApiError(422, "MEDIA_REQUIRED", `${variant.locale}の画像または動画を選択してください。`, {
        locale: variant.locale,
      });
    }
    copiedFrom.set(variant.locale, source);
  }
  const plannedUploadBytes = variants.reduce((total, variant) => {
    if (variant.useDefaultContent) return total;
    return total + (variant.media ? variant.media.bytes.byteLength : copiedFrom.get(variant.locale)?.byte_size ?? 0);
  }, 0);
  await assertCircleStorageAvailable(
    runtime,
    targetContext.circle.id,
    plannedUploadBytes,
    new Set(),
  );
  await assertGlobalStorageAvailable(runtime, plannedUploadBytes);
  const id = crypto.randomUUID();
  const current = now();
  const targetPath = target.scope === "circle"
    ? `circles/${targetContext.circle.id}`
    : `works/${target.workId}`;
  const uploadedKeys: string[] = [];
  const variantRows: BannerVariantRow[] = [];
  const purgeTags = bannerCacheTags({
    id,
    circleId: targetContext.circle.id,
    workId: targetContext.work?.id ?? null,
  });
  try {
    const primaryVariants = variants.filter((variant) => !variant.useDefaultContent);
    const planned = primaryVariants.map((variant) => {
      const destinationUrl = normalizeDestinationUrl(variant.destinationUrl);
      const mediaKey = `banners/${targetPath}/${id}/${variant.locale}/${crypto.randomUUID()}`;
      if (variant.media) {
        const validated = validateMedia(runtime, variant.media);
        return { variant, destinationUrl, mediaKey, validated, source: null };
      }
      const source = copiedFrom.get(variant.locale);
      if (!source) throw new Error("Copied banner variant requires a source variant.");
      return { variant, destinationUrl, mediaKey, validated: null, source };
    });
    const settledRows = await Promise.allSettled(planned.map(async (item): Promise<BannerVariantRow> => {
      if (item.variant.media && item.validated) {
        await runtime.media.put(item.mediaKey, item.variant.media.bytes, {
          httpMetadata: { contentType: item.validated.contentType },
        });
        uploadedKeys.push(item.mediaKey);
        return {
          banner_id: id,
          locale: item.variant.locale,
          use_default_content: 0,
          destination_url: item.destinationUrl,
          media_key: item.mediaKey,
          media_type: item.validated.mediaType,
          content_type: item.validated.contentType,
          file_name: item.variant.media.fileName.trim(),
          byte_size: item.variant.media.bytes.byteLength,
          created_at: current,
          updated_at: current,
        };
      }
      const source = item.source!;
      const object = await runtime.media.get(source.media_key);
      if (!object) {
        throw new BannerApiError(409, "SOURCE_MEDIA_NOT_FOUND", "複製元の画像または動画が見つかりません。ファイルを選び直してください。", {
          locale: item.variant.locale,
        });
      }
      await runtime.media.put(item.mediaKey, await object.arrayBuffer(), {
        httpMetadata: { contentType: source.content_type },
      });
      uploadedKeys.push(item.mediaKey);
      return {
        banner_id: id,
        locale: item.variant.locale,
        use_default_content: 0,
        destination_url: item.destinationUrl,
        media_key: item.mediaKey,
        media_type: source.media_type,
        content_type: source.content_type,
        file_name: source.file_name,
        byte_size: source.byte_size,
        created_at: current,
        updated_at: current,
      };
    }));
    const firstRejected = settledRows.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (firstRejected) throw firstRejected.reason;
    const uploadedRows = settledRows.map((result) => (result as PromiseFulfilledResult<BannerVariantRow>).value);
    variantRows.push(...uploadedRows);
    const defaultVariant = defaultLocale
      ? variantRows.find((variant) => variant.locale === defaultLocale)
      : undefined;
    for (const variant of variants) {
      if (!variant.useDefaultContent) continue;
      if (!defaultVariant) throw new Error("Linked banner variant requires a default variant.");
      variantRows.push({
        ...defaultVariant,
        locale: variant.locale,
        use_default_content: 1,
        created_at: current,
        updated_at: current,
      });
    }
    const uploadedBytes = uploadedRows.reduce((total, row) => total + row.byte_size, 0);
    await runtime.db.batch([
      runtime.db.prepare(
        `INSERT INTO banners
          (id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at,
           created_by_user_id, created_at, updated_at, excluded_work_ids_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        target.scope,
        targetContext.circle.id,
        targetContext.work?.id ?? null,
        name,
        input.paused ? 1 : 0,
        display.priority,
        display.startsAt,
        display.endsAt,
        authorization.account.id,
        current,
        current,
        JSON.stringify(excludedWorkIds),
      ),
      ...variantRows.map((variant) => runtime.db.prepare(
        `INSERT INTO banner_variants
          (banner_id, locale, use_default_content, destination_url, media_key, media_type,
           content_type, file_name, byte_size, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        variant.banner_id,
        variant.locale,
        variant.use_default_content,
        variant.destination_url,
        variant.media_key,
        variant.media_type,
        variant.content_type,
        variant.file_name,
        variant.byte_size,
        variant.created_at,
        variant.updated_at,
      )),
      circleStorageCheckStatement(runtime, targetContext.circle.id),
      ...(uploadedBytes > 0
        ? [globalStorageCheckStatement(runtime, uploadedBytes), incrementGlobalMediaUsageStatement(runtime, uploadedBytes)]
        : []),
      runtime.db.prepare("DELETE FROM banner_mutation_checks"),
      queuePurge(runtime.db, purgeTags),
    ]);
  } catch (error) {
    if (uploadedKeys.length > 0) await runtime.media.delete(uploadedKeys);
    if (String(error).includes("BANNER_CONFLICT")) throw bannerConflict();
    throw error;
  }
  runtime.flushPublicCachePurges(options);
  const row: BannerRow = {
    id,
    scope: target.scope,
    circle_id: targetContext.circle.id,
    work_id: targetContext.work?.id ?? null,
    name,
    paused: input.paused ? 1 : 0,
    excluded_work_ids_json: JSON.stringify(excludedWorkIds),
    priority: display.priority,
    starts_at: display.startsAt,
    ends_at: display.endsAt,
    created_by_user_id: authorization.account.id,
    created_at: current,
    updated_at: current,
  };
  return managedBanner(runtime, row, variantRows, bannerTarget(authorization, row, "banner.view"));
}

export function createWorkBanner(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  input: { workId: string } & BannerCreateInput,
  options?: BannerCacheFlushOptions,
): Promise<ManagedBanner> {
  return createBanner(runtime, authorization, { scope: "work", workId: input.workId }, input, options);
}

export function createCircleBanner(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  input: { circleId: string } & BannerCreateInput,
  options?: BannerCacheFlushOptions,
): Promise<ManagedBanner> {
  return createBanner(runtime, authorization, { scope: "circle", circleId: input.circleId }, input, options);
}

function bannerConflict(latestUpdatedAt?: number): BannerApiError {
  return new BannerApiError(
    409,
    "BANNER_CONFLICT",
    "別の操作で更新されています。最新の内容を読み込んでください。",
    latestUpdatedAt === undefined ? undefined : { updatedAt: latestUpdatedAt },
  );
}

function assertExpectedVersion(row: BannerRow, expectedUpdatedAt: number): void {
  if (row.updated_at !== expectedUpdatedAt) throw bannerConflict(row.updated_at);
}

async function bannerRow(runtime: BannerRuntime, bannerId: string): Promise<BannerRow> {
  const row = await runtime.db.prepare(
    `SELECT ${BANNER_COLUMNS} FROM banners WHERE id = ?`,
  ).bind(bannerId).first<BannerRow>();
  if (!row) throw new BannerApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  return row;
}

async function bannerVariantRows(runtime: BannerRuntime, bannerId: string): Promise<BannerVariantRow[]> {
  const rows = await runtime.db.prepare(
    `SELECT ${VARIANT_COLUMNS} FROM banner_variants WHERE banner_id = ? ORDER BY locale`,
  ).bind(bannerId).all<BannerVariantRow>();
  return rows.results;
}

export async function updateBanner(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  input: {
    bannerId: string;
    expectedUpdatedAt: number;
    variants?: BannerVariantUpdateInput[];
    excludedWorkIds?: string[];
    name?: string | null;
    paused?: boolean;
    priority?: number;
    startsAt?: number | null;
    endsAt?: number | null;
  },
  options?: BannerCacheFlushOptions,
): Promise<ManagedBanner> {
  const existing = await bannerRow(runtime, input.bannerId);
  const targetContext = bannerTarget(authorization, existing, "banner.update");
  await runtime.limitOperation(`circle:${existing.circle_id}`);
  assertExpectedVersion(existing, input.expectedUpdatedAt);
  if (
    input.variants === undefined
    && input.excludedWorkIds === undefined
    && input.name === undefined
    && input.paused === undefined
    && input.priority === undefined
    && input.startsAt === undefined
    && input.endsAt === undefined
  ) {
    throw new BannerApiError(422, "UPDATE_REQUIRED", "変更する内容を指定してください。");
  }
  const display = normalizeDisplay({
    priority: input.priority ?? existing.priority,
    startsAt: input.startsAt === undefined ? existing.starts_at : input.startsAt,
    endsAt: input.endsAt === undefined ? existing.ends_at : input.endsAt,
  });
  const name = input.name === undefined ? existing.name : normalizeBannerName(input.name);
  const paused: 0 | 1 = input.paused === undefined ? existing.paused : input.paused ? 1 : 0;
  const excludedWorkIds = input.excludedWorkIds === undefined
    ? existing.excluded_work_ids_json
    : JSON.stringify(excludedWorks(existing.scope, targetContext.circle, input.excludedWorkIds));
  const updatedAt = Math.max(now(), existing.updated_at + 1);
  const existingVariants = await bannerVariantRows(runtime, existing.id);
  let nextVariants = existingVariants;
  const uploadedKeys: string[] = [];
  let uploadedBytes = 0;
  if (input.variants !== undefined) {
    const variants = ensureUniqueVariants(input.variants);
    const languages = assertAllowedLocales(
      targetContext.work
        ? workLanguageSettings(targetContext.work)
        : circleLanguageSettings(targetContext.circle),
      variants.map((variant) => variant.locale),
    );
    const defaultLocale = defaultLocaleForLinkedVariants(variants, languages);
    const existingByLocale = new Map(existingVariants.map((variant) => [variant.locale, variant]));
    const retainedMediaKeys = new Set(variants.flatMap((variant) => {
      if (variant.useDefaultContent || variant.media) return [];
      const previous = existingByLocale.get(variant.locale);
      return previous ? [previous.media_key] : [];
    }));
    const plannedUploadBytes = variants.reduce((total, variant) => (
      total + (!variant.useDefaultContent && variant.media ? variant.media.bytes.byteLength : 0)
    ), 0);
    await assertCircleStorageAvailable(
      runtime,
      existing.circle_id,
      plannedUploadBytes,
      new Set(existingVariants.map((variant) => variant.media_key).filter((key) => !retainedMediaKeys.has(key))),
    );
    await assertGlobalStorageAvailable(runtime, plannedUploadBytes);
    const targetPath = existing.scope === "circle"
      ? `circles/${existing.circle_id}`
      : `works/${existing.work_id}`;
    const prepared: BannerVariantRow[] = [];
    try {
      const primaryVariants = variants.filter((variant) => !variant.useDefaultContent);
      const planned = primaryVariants.map((variant) => {
        const previous = existingByLocale.get(variant.locale);
        const destinationUrl = normalizeDestinationUrl(variant.destinationUrl);
        if (!previous && !variant.media) {
          throw new BannerApiError(422, "MEDIA_REQUIRED", `${variant.locale}の画像または動画を選択してください。`, {
            locale: variant.locale,
          });
        }
        const validated = variant.media ? validateMedia(runtime, variant.media) : null;
        return { variant, previous, destinationUrl, validated };
      });
      const settledPrimary = await Promise.allSettled(planned.map(async (item): Promise<BannerVariantRow> => {
        if (item.variant.media && item.validated) {
          const mediaKey = `banners/${targetPath}/${existing.id}/${item.variant.locale}/${crypto.randomUUID()}`;
          await runtime.media.put(mediaKey, item.variant.media.bytes, {
            httpMetadata: { contentType: item.validated.contentType },
          });
          uploadedKeys.push(mediaKey);
          uploadedBytes += item.variant.media.bytes.byteLength;
          return {
            banner_id: existing.id,
            locale: item.variant.locale,
            use_default_content: 0,
            destination_url: item.destinationUrl,
            media_key: mediaKey,
            media_type: item.validated.mediaType,
            content_type: item.validated.contentType,
            file_name: item.variant.media.fileName.trim(),
            byte_size: item.variant.media.bytes.byteLength,
            created_at: item.previous?.created_at ?? updatedAt,
            updated_at: updatedAt,
          };
        }
        const previous = item.previous!;
        const candidate: BannerVariantRow = {
          ...previous,
          use_default_content: 0,
          destination_url: item.destinationUrl,
          updated_at: updatedAt,
        };
        if (hasSameVariantContent(previous, candidate)) candidate.updated_at = previous.updated_at;
        return candidate;
      }));
      const firstRejected = settledPrimary.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (firstRejected) throw firstRejected.reason;
      const resolvedPrimary = settledPrimary.map((result) => (result as PromiseFulfilledResult<BannerVariantRow>).value);
      prepared.push(...resolvedPrimary);
      const defaultVariant = defaultLocale
        ? prepared.find((variant) => variant.locale === defaultLocale)
        : undefined;
      for (const variant of variants) {
        if (!variant.useDefaultContent) continue;
        if (!defaultVariant) throw new Error("Linked banner variant requires a default variant.");
        const previous = existingByLocale.get(variant.locale);
        const candidate: BannerVariantRow = {
          ...defaultVariant,
          locale: variant.locale,
          use_default_content: 1,
          created_at: previous?.created_at ?? updatedAt,
          updated_at: updatedAt,
        };
        if (previous && hasSameVariantContent(previous, candidate)) {
          candidate.updated_at = previous.updated_at;
        }
        prepared.push(candidate);
      }
      nextVariants = prepared;
    } catch (error) {
      if (uploadedKeys.length > 0) await runtime.media.delete(uploadedKeys);
      throw error;
    }
  }
  const statements = [runtime.db.prepare(
    "INSERT INTO banner_mutation_checks (valid) SELECT EXISTS(SELECT 1 FROM banners WHERE id = ? AND updated_at = ?)",
  ).bind(existing.id, input.expectedUpdatedAt), runtime.db.prepare(
    `UPDATE banners
     SET name = ?, paused = ?, priority = ?, starts_at = ?, ends_at = ?, updated_at = ?, excluded_work_ids_json = ?
     WHERE id = ?`,
  ).bind(name, paused, display.priority, display.startsAt, display.endsAt, updatedAt, excludedWorkIds, existing.id)];
  if (input.variants !== undefined) {
    statements.push(runtime.db.prepare("DELETE FROM banner_variants WHERE banner_id = ?").bind(existing.id));
    statements.push(...nextVariants.map((variant) => runtime.db.prepare(
      `INSERT INTO banner_variants
        (banner_id, locale, use_default_content, destination_url, media_key, media_type,
         content_type, file_name, byte_size, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      variant.banner_id,
      variant.locale,
      variant.use_default_content,
      variant.destination_url,
      variant.media_key,
      variant.media_type,
      variant.content_type,
      variant.file_name,
      variant.byte_size,
      variant.created_at,
      variant.updated_at,
    )));
  }
  if (input.variants !== undefined) {
    const retained = new Set(nextVariants.map((variant) => variant.media_key));
    const byteSizeByKey = new Map(existingVariants.map((variant) => [variant.media_key, variant.byte_size]));
    for (const [key, byteSize] of byteSizeByKey) {
      if (!retained.has(key)) {
        statements.push(runtime.db.prepare(
          `INSERT INTO media_deletions (media_key, byte_size) VALUES (?, ?)
           ON CONFLICT(media_key) DO UPDATE SET byte_size = MAX(media_deletions.byte_size, excluded.byte_size)`,
        ).bind(key, byteSize));
      }
    }
  }
  if (uploadedKeys.length > 0) {
    statements.push(circleStorageCheckStatement(runtime, existing.circle_id));
    if (uploadedBytes > 0) {
      statements.push(globalStorageCheckStatement(runtime, uploadedBytes));
      statements.push(incrementGlobalMediaUsageStatement(runtime, uploadedBytes));
    }
  }
  statements.push(runtime.db.prepare("DELETE FROM banner_mutation_checks"));
  statements.push(queuePurge(runtime.db, bannerCacheTags({
    id: existing.id,
    circleId: existing.circle_id,
    workId: existing.work_id,
  })));
  try {
    await runtime.db.batch(statements);
  } catch (error) {
    if (uploadedKeys.length > 0) await runtime.media.delete(uploadedKeys);
    if (String(error).includes("BANNER_CONFLICT")) throw bannerConflict();
    throw error;
  }
  runtime.flushPublicCachePurges(options);
  const updated: BannerRow = {
    ...existing,
    name,
    paused,
    priority: display.priority,
    starts_at: display.startsAt,
    ends_at: display.endsAt,
    updated_at: updatedAt,
    excluded_work_ids_json: excludedWorkIds,
  };
  return managedBanner(runtime, updated, nextVariants, bannerTarget(authorization, updated, "banner.view"));
}

export async function deleteBanner(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  input: { bannerId: string; expectedUpdatedAt: number },
  options?: BannerCacheFlushOptions,
): Promise<{ deleted: true; id: string; scope: BannerScope; circleId: string; workId: string | null }> {
  const existing = await runtime.db.prepare(`SELECT ${BANNER_COLUMNS} FROM banners WHERE id = ?`)
    .bind(input.bannerId).first<BannerRow>();
  if (!existing) {
    const deleted = await runtime.db.prepare(
      "SELECT * FROM banner_cache_mutations WHERE banner_id = ? AND deleted = 1",
    ).bind(input.bannerId).first<BannerCacheMutation>();
    if (!deleted) throw new BannerApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
    bannerTarget(authorization, deleted, "banner.delete");
    await runtime.limitOperation(`circle:${deleted.circle_id}`);
    if (deleted.expected_updated_at !== input.expectedUpdatedAt) throw bannerConflict(deleted.expected_updated_at);
    if (deleted.pending === 1) {
      await runtime.db.batch([
        queuePurge(runtime.db, bannerCacheTags({
          id: deleted.banner_id,
          circleId: deleted.circle_id,
          workId: deleted.work_id,
        })),
        runtime.db.prepare(
          "UPDATE banner_cache_mutations SET pending = 0 WHERE banner_id = ? AND mutation_version = ? AND deleted = 1",
        ).bind(deleted.banner_id, deleted.mutation_version),
      ]);
      runtime.flushPublicCachePurges(options);
    }
    return {
      deleted: true,
      id: deleted.banner_id,
      scope: deleted.scope,
      circleId: deleted.circle_id,
      workId: deleted.work_id,
    };
  }
  bannerTarget(authorization, existing, "banner.delete");
  await runtime.limitOperation(`circle:${existing.circle_id}`);
  assertExpectedVersion(existing, input.expectedUpdatedAt);
  const cacheMutation = {
    banner_id: existing.id,
    scope: existing.scope,
    circle_id: existing.circle_id,
    work_id: existing.work_id,
    mutation_version: Math.max(now(), existing.updated_at + 1),
    expected_updated_at: input.expectedUpdatedAt,
  };
  try {
    await runtime.db.batch([
      runtime.db.prepare("INSERT INTO banner_mutation_checks (valid) SELECT EXISTS(SELECT 1 FROM banners WHERE id = ? AND updated_at = ?)").bind(existing.id, input.expectedUpdatedAt),
      runtime.db.prepare(
        `INSERT INTO media_deletions (media_key, byte_size)
         SELECT DISTINCT media_key, byte_size FROM banner_variants WHERE banner_id = ?
         ON CONFLICT(media_key) DO UPDATE SET byte_size = MAX(media_deletions.byte_size, excluded.byte_size)`,
      ).bind(existing.id),
      runtime.db.prepare("DELETE FROM banners WHERE id = ?").bind(existing.id),
      runtime.db.prepare("DELETE FROM banner_mutation_checks"),
      deletedBannerMutationStatement(runtime.db, cacheMutation),
      queuePurge(runtime.db, bannerCacheTags({
        id: existing.id,
        circleId: existing.circle_id,
        workId: existing.work_id,
      })),
    ]);
  } catch (error) {
    if (String(error).includes("BANNER_CONFLICT")) throw bannerConflict();
    throw error;
  }
  runtime.flushPublicCachePurges(options);
  return {
    deleted: true,
    id: existing.id,
    scope: existing.scope,
    circleId: existing.circle_id,
    workId: existing.work_id,
  };
}

export async function publicBanners(
  runtime: Pick<BannerRuntime, "db" | "publicOrigin" | "publicMediaOrigin">,
  workId: string,
  circleId: string,
  locale: string,
  current = now(),
  accountLanguageSettings?: { primaryLocale: string; locales: string[] } | null,
  preloadedSettings?: { circle_id: string; locales_json: string } | null,
): Promise<{
  banners: Array<{
    mediaType: "image" | "video";
    mediaUrl: string;
    destinationUrl: string;
  }>;
  nextChangeAt: number | null;
}> {
  const normalizedLocale = normalizeLocale(locale);
  const configured = preloadedSettings !== undefined
    ? preloadedSettings
    : await runtime.db.prepare(
      `SELECT circle_id, locales_json FROM work_language_settings WHERE work_id = ?`,
    ).bind(workId).first<{ circle_id: string; locales_json: string }>();
  let allowedLocales: readonly string[];
  if (configured) {
    if (configured.circle_id !== circleId) return { banners: [], nextChangeAt: null };
    const locales: unknown = JSON.parse(configured.locales_json);
    allowedLocales = Array.isArray(locales) && locales.length > 0
      ? locales.filter((value): value is string => typeof value === "string")
      : DEFAULT_LANGUAGE_SETTINGS.locales;
  } else if (accountLanguageSettings && accountLanguageSettings.locales.length > 0) {
    allowedLocales = accountLanguageSettings.locales;
  } else {
    allowedLocales = DEFAULT_LANGUAGE_SETTINGS.locales;
  }
  if (!allowedLocales.includes(normalizedLocale)) return { banners: [], nextChangeAt: null };
  const [boundaryResult, rowsResult] = await runtime.db.batch([
    runtime.db.prepare(
      `SELECT MIN(CASE WHEN starts_at > ? THEN starts_at ELSE ends_at END) AS next_change_at
       FROM banners
       WHERE circle_id = ?
         AND ((scope = 'work' AND work_id = ?) OR (scope = 'circle' AND work_id IS NULL))
         AND NOT EXISTS (SELECT 1 FROM json_each(excluded_work_ids_json) WHERE value = ?)
         AND paused = 0
         AND (starts_at > ? OR ends_at > ?)`,
    ).bind(current, circleId, workId, workId, current, current),
    runtime.db.prepare(
      `SELECT
         banner_variants.banner_id,
         banner_variants.locale,
         banner_variants.destination_url,
         banner_variants.media_key,
         banner_variants.media_type,
         banner_variants.updated_at
       FROM banners
       JOIN banner_variants ON banner_variants.banner_id = banners.id
       WHERE banners.circle_id = ?
         AND ((banners.scope = 'work' AND banners.work_id = ?)
           OR (banners.scope = 'circle' AND banners.work_id IS NULL))
         AND NOT EXISTS (SELECT 1 FROM json_each(banners.excluded_work_ids_json) WHERE value = ?)
         AND banner_variants.locale = ?
         AND banners.paused = 0
         AND (banners.starts_at IS NULL OR banners.starts_at <= ?)
         AND (banners.ends_at IS NULL OR banners.ends_at > ?)
       ORDER BY banners.priority, banners.created_at DESC, banners.id DESC`,
    ).bind(circleId, workId, workId, normalizedLocale, current, current),
  ]);
  const boundary = (boundaryResult?.results[0] as { next_change_at: number | null } | undefined) ?? null;
  const rows = (rowsResult?.results ?? []) as Array<
    Pick<BannerVariantRow, "banner_id" | "locale" | "destination_url" | "media_key" | "media_type" | "updated_at">
  >;
  return {
    banners: rows.map((row) => ({
      mediaType: row.media_type,
      mediaUrl: publicMediaUrl(runtime, row),
      destinationUrl: row.destination_url,
    })),
    nextChangeAt: boundary?.next_change_at ?? null,
  };
}

type ByteRangeResolution =
  | { kind: "full" }
  | { kind: "partial"; offset: number; length: number }
  | { kind: "unsatisfiable" };

export type PublicMediaOwner = { circleId: string; workId: string | null };

export type PublicMedia =
  | {
      status: 404;
      nextChangeAt: number | null;
    }
  | {
      status: 200;
      object: R2ObjectBody;
      contentType: string;
      endsAt: number | null;
      owner: PublicMediaOwner;
    }
  | {
      status: 206;
      object: R2ObjectBody;
      contentType: string;
      range: { offset: number; length: number };
      endsAt: number | null;
      owner: PublicMediaOwner;
    }
  | {
      status: 416;
      object: R2Object;
      contentType: string;
    };

function rangeInteger(value: string): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function resolveByteRange(value: string | null, size: number): ByteRangeResolution {
  if (value === null) return { kind: "full" };
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(value.trim());
  if (!match || (match[1] === "" && match[2] === "")) return { kind: "full" };

  const first = match[1] ?? "";
  const last = match[2] ?? "";
  if (first === "") {
    const suffixLength = rangeInteger(last);
    if (suffixLength === 0 || size === 0) return { kind: "unsatisfiable" };
    const length = Math.min(suffixLength, size);
    return { kind: "partial", offset: size - length, length };
  }

  const offset = rangeInteger(first);
  if (offset >= size) return { kind: "unsatisfiable" };
  if (last === "") return { kind: "partial", offset, length: size - offset };

  const end = rangeInteger(last);
  if (end < offset) return { kind: "unsatisfiable" };
  return { kind: "partial", offset, length: Math.min(end, size - 1) - offset + 1 };
}

function matchesIfRange(value: string, object: R2Object): boolean {
  const validator = value.trim();
  if (validator.startsWith('"')) return validator === object.httpEtag;
  if (validator.startsWith("W/")) return false;
  const date = Date.parse(validator);
  if (!Number.isFinite(date)) return false;
  return Math.floor(object.uploaded.getTime() / 1_000) <= Math.floor(date / 1_000);
}

export async function publicMedia(
  runtime: Pick<BannerRuntime, "db" | "media" | "resolvePublicWork" | "resolvePublicCircle">,
  bannerId: string,
  locale: string,
  rangeHeader: string | null,
  ifRangeHeader: string | null,
): Promise<PublicMedia> {
  const normalizedLocale = normalizeLocale(locale);
  const current = now();
  const row = await runtime.db.prepare(
    `SELECT media_key, content_type, byte_size, b.scope, b.circle_id, b.work_id, b.paused, b.starts_at, b.ends_at, b.excluded_work_ids_json
     FROM banner_variants v JOIN banners b ON b.id = v.banner_id
     WHERE banner_id = ? AND locale = ?`,
  ).bind(bannerId, normalizedLocale)
    .first<Pick<BannerVariantRow, "media_key" | "content_type" | "byte_size">
      & Pick<BannerRow, "scope" | "circle_id" | "work_id" | "paused" | "starts_at" | "ends_at" | "excluded_work_ids_json">>();
  if (!row) return { status: 404, nextChangeAt: null };
  if (row.paused === 1) return { status: 404, nextChangeAt: null };
  if (row.starts_at !== null && row.starts_at > current) return { status: 404, nextChangeAt: row.starts_at };
  if (row.ends_at !== null && row.ends_at <= current) return { status: 404, nextChangeAt: null };
  if (row.scope === "work") {
    if (row.work_id === null) throw new Error("Work banner must have a work ID.");
    if (!runtime.resolvePublicWork) throw new Error("resolvePublicWork is required for public media.");
    const work = await runtime.resolvePublicWork(row.work_id);
    if (!work || work.circleId !== row.circle_id) return { status: 404, nextChangeAt: null };
  } else if (row.scope === "circle") {
    if (!runtime.resolvePublicCircle) throw new Error("resolvePublicCircle is required for public media.");
    const circle = await runtime.resolvePublicCircle(row.circle_id);
    if (!circle) return { status: 404, nextChangeAt: null };
    const parsedExcluded: unknown = JSON.parse(row.excluded_work_ids_json);
    const excludedWorkIds = new Set(
      Array.isArray(parsedExcluded)
        ? parsedExcluded.filter((item): item is string => typeof item === "string")
        : [],
    );
    const eligibleWorks = circle.works.filter((work) => !excludedWorkIds.has(work.id));
    if (eligibleWorks.length === 0) return { status: 404, nextChangeAt: null };
    const settingsRows = await runtime.db.prepare(
      `SELECT work_id, locales_json FROM work_language_settings
       WHERE circle_id = ?1 AND work_id IN (SELECT value FROM json_each(?2))`,
    ).bind(row.circle_id, JSON.stringify(eligibleWorks.map((work) => work.id)))
      .all<{ work_id: string; locales_json: string }>();
    const settingsByWorkId = new Map(settingsRows.results.map((item) => [item.work_id, item.locales_json]));
    const allowed = eligibleWorks.some((work) => {
      const rawLocales = settingsByWorkId.get(work.id);
      if (rawLocales !== undefined) {
        const parsed: unknown = JSON.parse(rawLocales);
        const locales = Array.isArray(parsed) && parsed.length > 0
          ? parsed.filter((item): item is string => typeof item === "string")
          : DEFAULT_LANGUAGE_SETTINGS.locales;
        return locales.includes(normalizedLocale);
      }
      const locales = work.languageSettings && work.languageSettings.locales.length > 0
        ? work.languageSettings.locales
        : DEFAULT_LANGUAGE_SETTINGS.locales;
      return locales.includes(normalizedLocale);
    });
    if (!allowed) return { status: 404, nextChangeAt: null };
  }
  const owner: PublicMediaOwner = { circleId: row.circle_id, workId: row.work_id };

  let range = resolveByteRange(rangeHeader, row.byte_size);
  let metadata: R2Object | null = null;
  if (range.kind !== "full" && ifRangeHeader !== null) {
    metadata = await runtime.media.head(row.media_key);
    if (!metadata) return { status: 404, nextChangeAt: null };
    if (!matchesIfRange(ifRangeHeader, metadata)) range = { kind: "full" };
    else range = resolveByteRange(rangeHeader, metadata.size);
  }

  if (range.kind === "unsatisfiable") {
    metadata ??= await runtime.media.head(row.media_key);
    if (!metadata) return { status: 404, nextChangeAt: null };
    const actualRange = resolveByteRange(rangeHeader, metadata.size);
    if (actualRange.kind === "unsatisfiable") {
      return { status: 416, object: metadata, contentType: row.content_type };
    }
    range = actualRange;
  }

  const object = await runtime.media.get(
    row.media_key,
    range.kind === "partial" ? { range: { offset: range.offset, length: range.length } } : undefined,
  );
  if (!object) return { status: 404, nextChangeAt: null };
  if (range.kind === "partial") {
    return {
      status: 206,
      object,
      contentType: row.content_type,
      range: { offset: range.offset, length: range.length },
      endsAt: row.ends_at,
      owner,
    };
  }
  return { status: 200, object, contentType: row.content_type, endsAt: row.ends_at, owner };
}

export async function deletePendingMedia(runtime: Pick<BannerRuntime, "db" | "media">): Promise<void> {
  const cleanup = async () => {
    const pending = await runtime.db.prepare("SELECT media_key FROM media_deletions ORDER BY last_attempt_at LIMIT 100")
      .all<{ media_key: string }>();
    const keys = pending.results.map((row) => row.media_key);
    if (keys.length === 0) return;
    const serializedKeys = JSON.stringify(keys);
    await runtime.db.prepare(
      "UPDATE media_deletions SET last_attempt_at = ? WHERE media_key IN (SELECT value FROM json_each(?))",
    ).bind(now(), serializedKeys).run();
    await runtime.media.delete(keys);
    await runtime.db.batch([
      runtime.db.prepare(
        `UPDATE r2_media_usage
         SET total_bytes = MAX(0, total_bytes - COALESCE((
           SELECT SUM(byte_size) FROM media_deletions WHERE media_key IN (SELECT value FROM json_each(?))
         ), 0))
         WHERE id = 1`,
      ).bind(serializedKeys),
      runtime.db.prepare(
        "DELETE FROM media_deletions WHERE media_key IN (SELECT value FROM json_each(?))",
      ).bind(serializedKeys),
    ]);
  };
  try {
    await boundedOperation(cleanup(), BANNER_POST_COMMIT_TIMEOUT_MS,
      () => new Error("Media cleanup deadline reached."));
  } catch (error) {
    console.error(JSON.stringify({ event: "media_cleanup_pending", error: String(error) }));
  }
}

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

export async function managedMedia(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  bannerId: string,
  locale: string,
  rangeHeader: string | null,
  ifRangeHeader: string | null,
): Promise<ManagedMedia> {
  const banner = await bannerRow(runtime, bannerId);
  bannerTarget(authorization, banner, "banner.view");
  const row = await runtime.db.prepare(
    "SELECT media_key, content_type, byte_size FROM banner_variants WHERE banner_id = ? AND locale = ?",
  ).bind(banner.id, normalizeLocale(locale))
    .first<Pick<BannerVariantRow, "media_key" | "content_type" | "byte_size">>();
  if (!row) throw new BannerApiError(404, "MEDIA_NOT_FOUND", "画像または動画が見つかりません。");

  let range = resolveByteRange(rangeHeader, row.byte_size);
  let metadata: R2Object | null = null;
  if (range.kind !== "full" && ifRangeHeader !== null) {
    metadata = await runtime.media.head(row.media_key);
    if (!metadata) throw new BannerApiError(404, "MEDIA_NOT_FOUND", "画像または動画が見つかりません。");
    range = matchesIfRange(ifRangeHeader, metadata) ? resolveByteRange(rangeHeader, metadata.size) : { kind: "full" };
  }
  if (range.kind === "unsatisfiable") {
    metadata ??= await runtime.media.head(row.media_key);
    if (!metadata) throw new BannerApiError(404, "MEDIA_NOT_FOUND", "画像または動画が見つかりません。");
    const actualRange = resolveByteRange(rangeHeader, metadata.size);
    if (actualRange.kind === "unsatisfiable") return { status: 416, object: metadata, contentType: row.content_type };
    range = actualRange;
  }

  const object = await runtime.media.get(
    row.media_key,
    range.kind === "partial" ? { range: { offset: range.offset, length: range.length } } : undefined,
  );
  if (!object) throw new BannerApiError(404, "MEDIA_NOT_FOUND", "画像または動画が見つかりません。");
  if (range.kind === "partial") {
    return {
      status: 206,
      object,
      contentType: row.content_type,
      range: { offset: range.offset, length: range.length },
    };
  }
  return { status: 200, object, contentType: row.content_type };
}
