import { now } from "./crypto";
import { BannerApiError } from "./http";
import type {
  BannerAccountWork,
  BannerAuthorizationContext,
  BannerRuntime,
  ResolvedPublicWork,
} from "./runtime";
import {
  type BannerRow,
  type BannerVariantRow,
  publicMediaUrl,
  normalizeLocale,
  bannerTarget,
  DEFAULT_LANGUAGE_SETTINGS,
  bannerRow,
  type PublicMediaOwner,
  type NotModified,
  type PublicMedia,
  type ManagedMedia,
} from "./banner-shared";

type PublicSettings = { circle_id: string; locales_json: string };

async function publicBannerSnapshot(
  db: D1Database,
  workId: string,
  circleId: string,
  locale: string,
  current: number,
  preloadedSettings?: PublicSettings | null,
) {
  const scoped = (columns: string, join: string, where: string) => {
    const branch = (scope: string) => `
      SELECT ${columns} FROM banners b ${join}
      WHERE b.circle_id = ?1 AND ${scope} AND b.paused = 0
        AND NOT EXISTS (SELECT 1 FROM json_each(b.excluded_work_ids_json) WHERE value = ?2)
        AND ${where}`;
    return `${branch("b.scope = 'work' AND b.work_id = ?2")}
      UNION ALL ${branch("b.scope = 'circle' AND b.work_id IS NULL")}`;
  };
  const boundary = scoped("CASE WHEN b.starts_at > ?3 THEN b.starts_at ELSE b.ends_at END AS change_at",
    "", "(b.starts_at > ?3 OR b.ends_at > ?3)");
  const active = scoped(
    "v.banner_id, v.locale, v.destination_url, v.media_key, v.media_type, v.updated_at, b.priority AS priority, b.created_at AS created_at, b.id AS id",
    "JOIN banner_variants v ON v.banner_id = b.id",
    "v.locale = ?4 AND (b.starts_at IS NULL OR b.starts_at <= ?3) AND (b.ends_at IS NULL OR b.ends_at > ?3)",
  );
  const statements = [
    db.prepare(`SELECT MIN(change_at) AS next_change_at FROM (${boundary})`).bind(circleId, workId, current),
    db.prepare(`${active} ORDER BY priority, created_at DESC, id DESC`).bind(circleId, workId, current, locale),
  ];
  if (preloadedSettings === undefined) {
    statements.push(db.prepare("SELECT circle_id, locales_json FROM work_language_settings WHERE work_id = ?").bind(workId));
  }
  const [boundaryResult, rowsResult, settings] = await db.batch(statements);
  const configured = preloadedSettings === undefined ? settings?.results[0] as PublicSettings | undefined : preloadedSettings;
  return { boundaryResult, rowsResult, configured };
}

export async function publicBannersForWork(
  runtime: Pick<BannerRuntime, "db" | "publicOrigin" | "publicMediaOrigin">,
  work: NonNullable<ResolvedPublicWork>,
  locale: string,
  current: number,
  settings?: PublicSettings | null,
) {
  if (settings === null && locale !== "ja") return null;
  const snapshot = await publicBannerSnapshot(runtime.db, work.id, work.circleId, locale, current, settings);
  if (!snapshot.configured && locale !== "ja") return null;
  return renderPublicBanners(runtime, work.circleId, locale, work.languageSettings, snapshot);
}

function renderPublicBanners(
  runtime: Pick<BannerRuntime, "publicOrigin" | "publicMediaOrigin">,
  circleId: string,
  normalizedLocale: string,
  accountLanguageSettings: BannerAccountWork["languageSettings"] | undefined,
  { boundaryResult, rowsResult, configured }: Awaited<ReturnType<typeof publicBannerSnapshot>>,
) {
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
  ifNoneMatch?: string,
): Promise<PublicMedia> {
  const normalizedLocale = normalizeLocale(locale);
  async function lookup() {
    const row = await runtime.db.prepare(
      `SELECT media_key, content_type, byte_size, b.scope, b.circle_id, b.work_id, b.paused, b.starts_at, b.ends_at, b.excluded_work_ids_json
       FROM banner_variants v JOIN banners b ON b.id = v.banner_id
       WHERE banner_id = ? AND locale = ?`,
    ).bind(bannerId, normalizedLocale)
      .first<Pick<BannerVariantRow, "media_key" | "content_type" | "byte_size">
        & Pick<BannerRow, "scope" | "circle_id" | "work_id" | "paused" | "starts_at" | "ends_at" | "excluded_work_ids_json">>();
    const current = now();
    if (!row || row.paused !== 0 || (row.ends_at !== null && row.ends_at <= current)) {
      return { status: 404 as const, nextChangeAt: null };
    }
    if (row.starts_at !== null && row.starts_at > current) {
      return { status: 404 as const, nextChangeAt: row.starts_at };
    }
    return row;
  }
  let row = await lookup();
  if ("status" in row) return row;
  const [access, result] = await Promise.allSettled([
    canReadMedia(runtime, row, normalizedLocale),
    readMedia(runtime, row, rangeHeader, ifRangeHeader, ifNoneMatch),
  ]);
  if (access.status === "rejected" || !access.value) {
    const media = result.status === "fulfilled" && result.value;
    if (media && (media.status === 200 || media.status === 206)) {
      await media.object.body.cancel().catch(() => {});
    }
    if (access.status === "rejected") throw access.reason;
    return { status: 404, nextChangeAt: null };
  }
  if (result.status === "rejected") throw result.reason;
  let media = result.value;
  if (!media) {
    const refreshed = await lookup();
    if ("status" in refreshed) return refreshed;
    if (refreshed.media_key === row.media_key) return { status: 404, nextChangeAt: null };
    const accessChanged = refreshed.scope !== row.scope || refreshed.circle_id !== row.circle_id
      || refreshed.work_id !== row.work_id || refreshed.excluded_work_ids_json !== row.excluded_work_ids_json;
    if (accessChanged && !await canReadMedia(runtime, refreshed, normalizedLocale)) {
      return { status: 404, nextChangeAt: null };
    }
    row = refreshed;
    media = await readMedia(runtime, row, rangeHeader, ifRangeHeader, ifNoneMatch);
    if (!media) return { status: 404, nextChangeAt: null };
  }
  const owner: PublicMediaOwner = { circleId: row.circle_id, workId: row.work_id };
  return media.status === 416 ? media : { ...media, endsAt: row.ends_at, owner };
}

async function canReadMedia(
  runtime: Pick<BannerRuntime, "db" | "resolvePublicWork" | "resolvePublicCircle">,
  row: Pick<BannerRow, "scope" | "circle_id" | "work_id" | "excluded_work_ids_json">,
  normalizedLocale: string,
) {
  if (row.scope === "work") {
    if (row.work_id === null) throw new Error("Work banner must have a work ID.");
    if (!runtime.resolvePublicWork) throw new Error("resolvePublicWork is required for public media.");
    const work = await runtime.resolvePublicWork(row.work_id);
    if (!work || work.circleId !== row.circle_id) return false;
  } else if (row.scope === "circle") {
    if (!runtime.resolvePublicCircle) throw new Error("resolvePublicCircle is required for public media.");
    const circle = await runtime.resolvePublicCircle(row.circle_id);
    if (!circle) return false;
    const parsedExcluded: unknown = JSON.parse(row.excluded_work_ids_json);
    const excludedWorkIds = new Set(
      Array.isArray(parsedExcluded)
        ? parsedExcluded.filter((item): item is string => typeof item === "string")
        : [],
    );
    const eligibleWorks = circle.works.filter((work) => !excludedWorkIds.has(work.id));
    if (eligibleWorks.length === 0) return false;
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
    if (!allowed) return false;
  }
  return true;
}

export async function managedMedia(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  bannerId: string,
  locale: string,
  rangeHeader: string | null,
  ifRangeHeader: string | null,
): Promise<ManagedMedia> {
  let normalizedLocale: string;
  try {
    normalizedLocale = normalizeLocale(locale);
  } catch (error) {
    bannerTarget(authorization, await bannerRow(runtime, bannerId), "banner.view");
    throw error;
  }
  type MediaRow = Pick<BannerVariantRow, "media_key" | "content_type" | "byte_size">;
  const row = await runtime.db.prepare(
    `SELECT b.scope, b.circle_id, b.work_id, v.media_key, v.content_type, v.byte_size
     FROM banners b LEFT JOIN banner_variants v ON v.banner_id = b.id AND v.locale = ?
     WHERE b.id = ?`,
  ).bind(normalizedLocale, bannerId).first<Pick<BannerRow, "scope" | "circle_id" | "work_id">
    & (MediaRow | { media_key: null })>();
  if (!row) throw new BannerApiError(404, "BANNER_NOT_FOUND", "バナーが見つかりません。");
  bannerTarget(authorization, row, "banner.view");
  const media = row.media_key !== null && await readMedia(runtime, row, rangeHeader, ifRangeHeader);
  if (!media || media.status === 304) throw new BannerApiError(404, "MEDIA_NOT_FOUND", "画像または動画が見つかりません。");
  return media;
}

async function readMedia(
  runtime: Pick<BannerRuntime, "media">,
  row: Pick<BannerVariantRow, "media_key" | "content_type" | "byte_size">,
  rangeHeader: string | null,
  ifRangeHeader: string | null,
  ifNoneMatch?: string,
): Promise<ManagedMedia | NotModified | null> {
  const validators = ifNoneMatch?.split(",").map(value => value.trim().replace(/^W\//u, "")) ?? [];
  const matches = (object: R2Object) => validators.includes("*") || validators.includes(object.httpEtag);
  const notModified = (object: R2Object): NotModified => ({ status: 304, object, contentType: row.content_type });
  let range = resolveByteRange(rangeHeader, row.byte_size);
  let metadata: R2Object | null = null;
  if (range.kind !== "full" && ifRangeHeader !== null) {
    metadata = await runtime.media.head(row.media_key);
    if (!metadata) return null;
    range = matchesIfRange(ifRangeHeader, metadata) ? resolveByteRange(rangeHeader, metadata.size) : { kind: "full" };
  }
  if (range.kind === "unsatisfiable") {
    metadata ??= await runtime.media.head(row.media_key);
    if (!metadata) return null;
    if (matches(metadata)) return notModified(metadata);
    const actualRange = resolveByteRange(rangeHeader, metadata.size);
    if (actualRange.kind === "unsatisfiable") return { status: 416, object: metadata, contentType: row.content_type };
    range = actualRange;
  }

  const options = range.kind === "partial" ? { range: { offset: range.offset, length: range.length } } : {};
  const etag = validators.find(value => /^"[^"]+"$/u.test(value));
  let object: R2ObjectBody | null;
  if (etag) {
    const conditional = await runtime.media.get(row.media_key, {
      ...options, onlyIf: { etagDoesNotMatch: etag.slice(1, -1) },
    });
    if (!conditional) return null;
    if (!("body" in conditional)) return notModified(conditional);
    object = conditional;
  } else {
    object = await runtime.media.get(row.media_key, options);
    if (!object) return null;
  }
  if (matches(object)) {
    await object.body.cancel();
    return notModified(object);
  }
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
