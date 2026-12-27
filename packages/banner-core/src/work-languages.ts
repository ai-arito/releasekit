import { circleMediaCacheTag, queuePurge, workBannerCacheTag } from "./banner-cache";
import { now } from "./crypto";
import { BannerApiError } from "./http";
import type { BannerRuntime } from "./runtime";
import { languageRpc, withLanguageBudget, type LanguageBudget } from "./work-language-transport";
import {
  parseApplyRequest,
  parseValidateRequest,
  sameOperation,
  WireError,
  type ApplyFrame,
  type ApplyReceipt,
  type SettingsFrame,
} from "./work-language-wire";

type WorkLanguageRow = {
  work_id: string;
  circle_id: string;
  primary_locale: string;
  locales_json: string;
  updated_at: number;
};

export type WorkLanguagePublicSettings = {
  circle_id: string;
  locales_json: string;
};

async function currentSettings(db: D1Database, workId: string): Promise<WorkLanguageRow | null> {
  return db.prepare(
    `SELECT work_id, circle_id, primary_locale, locales_json, updated_at
     FROM work_language_settings WHERE work_id = ?`,
  ).bind(workId).first<WorkLanguageRow>();
}

export async function getWorkLanguageSettings(
  db: D1Database,
  workId: string,
): Promise<WorkLanguagePublicSettings | null> {
  return db.prepare(
    "SELECT circle_id, locales_json FROM work_language_settings WHERE work_id = ?",
  ).bind(workId).first<WorkLanguagePublicSettings>();
}

export async function validateWorkLanguageChange(
  runtime: BannerRuntime,
  input: SettingsFrame,
  budget?: LanguageBudget,
): Promise<void> {
  if (!budget) return withLanguageBudget((active) => validateWorkLanguageChange(runtime, input, active));
  input = await languageRpc(budget, async (window) => {
    const parsed = await parseValidateRequest(input); window.check(); return parsed;
  });
  try { await runtime.db.prepare("SELECT work_id FROM work_language_receipts LIMIT 1").first(); }
  catch { throw new BannerApiError(503, "WORK_LANGUAGE_SCHEMA_REQUIRED", "言語設定の同期を準備中です。"); }
  budget.check();
  const current = await currentSettings(runtime.db, input.workId);
  budget.check();
  if (current && current.circle_id !== input.circleId) {
    throw new BannerApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
  const allowed = new Set(input.locales);
  const used = await runtime.db.prepare(
    `SELECT DISTINCT variant.locale
     FROM banner_variants variant
     JOIN banners banner ON banner.id = variant.banner_id
     WHERE banner.scope = 'work' AND banner.work_id = ?
     ORDER BY variant.locale`,
  ).bind(input.workId).all<{ locale: string }>();
  budget.check();
  const removed = used.results.map((row) => row.locale).filter((locale) => !allowed.has(locale));
  if (removed.length > 0) {
    throw new BannerApiError(409, "LANGUAGE_IN_USE", "バナーで使用中の言語は削除できません。", { locales: removed });
  }
  if (!current || current.primary_locale === input.primaryLocale) return;

  const circleLinked = await runtime.db.prepare(
    `SELECT banner.id
     FROM banners banner
     JOIN banner_variants variant ON variant.banner_id = banner.id
     WHERE banner.scope = 'circle' AND banner.circle_id = ? AND variant.use_default_content = 1
     LIMIT 1`,
  ).bind(input.circleId).first<{ id: string }>();
  budget.check();
  if (circleLinked) {
    throw new BannerApiError(
      409,
      "CIRCLE_BANNER_DEFAULT_IN_USE",
      "サークル共通バナーが基準言語と連動しているため、基準言語を変更できません。",
    );
  }

  const missing = await runtime.db.prepare(
    `SELECT DISTINCT banner.id
     FROM banners banner
     JOIN banner_variants linked ON linked.banner_id = banner.id AND linked.use_default_content = 1
     LEFT JOIN banner_variants source
       ON source.banner_id = banner.id AND source.locale = ? AND source.use_default_content = 0
     WHERE banner.scope = 'work' AND banner.work_id = ? AND source.banner_id IS NULL`,
  ).bind(input.primaryLocale, input.workId).all<{ id: string }>();
  budget.check();
  if (missing.results.length > 0) {
    throw new BannerApiError(
      409,
      "DEFAULT_LANGUAGE_VARIANT_REQUIRED",
      "基準言語と連動しているバナーには、新しい基準言語の表示内容が必要です。",
      { bannerIds: missing.results.map((row) => row.id), locale: input.primaryLocale },
    );
  }
}

type LanguageReceiptRow = {
  work_id: string; circle_id: string; revision: number; operation_id: string;
  primary_locale: string; locales_json: string; payload_hash: string;
  write_active: number; cache_pending: number; cache_last_attempt_at: number; applied_at: number;
};
const IDENTITY = "work_id = ? AND circle_id = ? AND revision = ? AND operation_id = ? AND payload_hash = ? AND primary_locale = ? AND locales_json = ?";
const MARKER = `EXISTS (SELECT 1 FROM work_language_receipts WHERE ${IDENTITY} AND write_active = 1)`;
function identity(input: ApplyFrame): (string | number)[] {
  return [input.workId, input.circleId, input.revision, input.operationId, input.payloadHash,
    input.primaryLocale, JSON.stringify(input.locales)];
}
function readReceipt(db: D1Database, workId: string) {
  return db.prepare("SELECT * FROM work_language_receipts WHERE work_id = ?").bind(workId);
}

function sameReceipt(row: LanguageReceiptRow | undefined | null, input: ApplyFrame): row is LanguageReceiptRow {
  return !!row && row.work_id === input.workId && row.circle_id === input.circleId
    && row.revision === input.revision && row.operation_id === input.operationId
    && row.payload_hash === input.payloadHash && row.primary_locale === input.primaryLocale
    && row.locales_json === JSON.stringify(input.locales) && row.write_active === 0;
}

async function completeLanguageCache(runtime: BannerRuntime, input: ApplyFrame, budget: LanguageBudget): Promise<boolean> {
  try {
    return await languageRpc(budget, async (window) => {
      const workTag = workBannerCacheTag(input.workId);
      const circleMediaTag = circleMediaCacheTag(input.circleId);
      const row = await readReceipt(runtime.db, input.workId).first<LanguageReceiptRow>();
      window.check();
      if (!sameReceipt(row, input)) return true;
      if (row.cache_pending === 0) return false;

      if (row.cache_last_attempt_at === 0) {
        await runtime.db.batch([
          queuePurge(runtime.db, [workTag, circleMediaTag]),
          runtime.db.prepare(
            `UPDATE work_language_receipts SET cache_last_attempt_at = ? WHERE ${IDENTITY} AND write_active = 0`,
          ).bind(now(), ...identity(input)),
        ]);
        window.check();
      }

      await runtime.flushPublicCachePurgesSync();
      window.check();

      const stillQueued = await runtime.db.prepare(
        "SELECT 1 AS pending FROM cache_purges WHERE tag IN (?, ?)",
      ).bind(workTag, circleMediaTag).first<{ pending: number }>();
      window.check();
      if (stillQueued) return true;

      const result = await runtime.db.batch<LanguageReceiptRow>([
        runtime.db.prepare(
          `UPDATE work_language_receipts SET cache_pending = 0
           WHERE ${IDENTITY} AND write_active = 0 AND NOT EXISTS (SELECT 1 FROM cache_purges WHERE tag IN (?, ?))`,
        ).bind(...identity(input), workTag, circleMediaTag),
        readReceipt(runtime.db, input.workId),
      ]);
      window.check();
      const completed = result[1]?.results[0];
      return !sameReceipt(completed, input) || completed.cache_pending !== 0;
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "work_language_cache_pending", code: error instanceof WireError ? error.code : "CACHE_PENDING" }));
    return true;
  }
}

function revisionConflict() {
  return new BannerApiError(409, "WORK_LANGUAGE_REVISION_CONFLICT", "最新の言語設定を確認できませんでした。");
}

function languageCheck(db: D1Database, input: SettingsFrame, receiptKey?: (string | number)[]) {
  return db.prepare(`INSERT INTO banner_mutation_checks (valid)
     SELECT CASE WHEN
       NOT EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = ? AND circle_id <> ?)
       AND NOT EXISTS (SELECT 1 FROM banners WHERE scope = 'work' AND work_id = ? AND circle_id <> ?)
       AND NOT EXISTS (
         SELECT 1 FROM banner_variants variant JOIN banners banner ON banner.id = variant.banner_id
         WHERE banner.scope = 'work' AND banner.work_id = ?
           AND variant.locale NOT IN (SELECT value FROM json_each(?))
       )
       AND (NOT EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = ? AND primary_locale <> ?)
         OR (NOT EXISTS (
           SELECT 1 FROM banners banner JOIN banner_variants variant ON variant.banner_id = banner.id
           WHERE banner.scope = 'circle' AND banner.circle_id = ? AND variant.use_default_content = 1
         ) AND NOT EXISTS (
           SELECT 1 FROM banners banner JOIN banner_variants linked ON linked.banner_id = banner.id
           WHERE banner.scope = 'work' AND banner.work_id = ? AND linked.use_default_content = 1
             AND NOT EXISTS (
               SELECT 1 FROM banner_variants source WHERE source.banner_id = banner.id
                 AND source.locale = ? AND source.use_default_content = 0
             )
         ))) THEN 1 ELSE 0 END ${receiptKey ? `WHERE ${MARKER}` : ""}`).bind(input.workId, input.circleId, input.workId, input.circleId, input.workId, JSON.stringify(input.locales), input.workId, input.primaryLocale, input.circleId, input.workId, input.primaryLocale, ...(receiptKey ?? []));
}

// Migration 0015 requires a matching active receipt. Keep the delivered revision
// and its cache state intact while the batch installs a provisional locale set.
function provisionalSettings(db: D1Database, input: SettingsFrame, primary: string, locales: string, stamp: number) {
  const parked = crypto.randomUUID();
  return [
    db.prepare("UPDATE work_language_receipts SET work_id = ? WHERE work_id = ? AND circle_id = ?")
      .bind(parked, input.workId, input.circleId),
    db.prepare(`INSERT INTO work_language_receipts
      (work_id,circle_id,revision,operation_id,primary_locale,locales_json,payload_hash,write_active,applied_at)
      VALUES (?,?,0,NULL,?,?,?,1,?)`).bind(input.workId, input.circleId, primary, locales, input.payloadHash, stamp),
    db.prepare(`INSERT INTO work_language_settings (work_id,circle_id,primary_locale,locales_json,updated_at)
      VALUES (?,?,?,?,?) ON CONFLICT(work_id) DO UPDATE SET
      primary_locale=excluded.primary_locale, locales_json=excluded.locales_json, updated_at=excluded.updated_at`)
      .bind(input.workId, input.circleId, primary, locales, stamp),
    db.prepare("DELETE FROM work_language_receipts WHERE work_id = ? AND write_active = 1").bind(input.workId),
    db.prepare("UPDATE work_language_receipts SET work_id = ? WHERE work_id = ?").bind(input.workId, parked),
  ];
}

export async function fenceWorkLanguages(runtime: BannerRuntime, input: SettingsFrame,
  before: Pick<SettingsFrame, "primaryLocale" | "locales"> | null) {
  const db = runtime.db;
  const current = await currentSettings(db, input.workId);
  const allowed = new Set<string>(input.locales);
  const locales: string[] = current ? JSON.parse(current.locales_json) : input.locales;
  const narrowed = JSON.stringify(locales.filter(locale => allowed.has(locale)));
  const stamp = Math.max(now(), (current?.updated_at ?? 0) + 1);
  const unchanged = (expected: number | null) => db.prepare(`INSERT INTO banner_mutation_checks (valid)
    SELECT (SELECT updated_at FROM work_language_settings WHERE work_id = ?) IS ?`).bind(input.workId, expected);
  const clear = db.prepare("DELETE FROM banner_mutation_checks");
  try {
    if (current && narrowed === current.locales_json) {
      await db.batch([unchanged(current.updated_at), languageCheck(db, input), clear]);
      return async () => {};
    }
    await db.batch([
      unchanged(current?.updated_at ?? null),
      languageCheck(db, input),
      ...provisionalSettings(db, input, current?.primary_locale ?? input.primaryLocale, narrowed, stamp),
      clear,
    ]);
  } catch (error) {
    if (String(error).includes("BANNER_CONFLICT")) throw new BannerApiError(409, "BANNER_CONFLICT", "別の操作で更新されています。最新の内容を読み込んでください。");
    throw error;
  }
  return async () => {
    const previous = before
      ? { primary_locale: before.primaryLocale, locales_json: JSON.stringify(before.locales) }
      : current;
    const restore = previous ? provisionalSettings(db, input, previous.primary_locale, previous.locales_json, stamp + 1)
      : [db.prepare("DELETE FROM work_language_settings WHERE work_id = ? AND circle_id = ?").bind(input.workId, input.circleId)];
    await db.batch([unchanged(stamp), ...restore, clear]);
  };
}

// Outlast Account's 10 s operation deadline before reopening fenced locales.
const FENCE_REPAIR_MIN_AGE_MS = 15_000;

export async function applyWorkLanguageChange(
  runtime: BannerRuntime,
  input: ApplyFrame,
  budget?: LanguageBudget,
): Promise<ApplyReceipt> {
  if (!budget) return withLanguageBudget((active) => applyWorkLanguageChange(runtime, input, active));
  input = await languageRpc(budget, async (window) => {
    const parsed = await parseApplyRequest(input); window.check(); return parsed;
  });
  const current = await languageRpc(budget, async (window) => {
    const parsed = await runtime.currentAccountWorkLanguages(
      { circleId: input.circleId, workId: input.workId },
      window,
    );
    window.check();
    return parsed;
  });
  if (current.configured && current.revision > input.revision) return { ...input, result: "superseded", cachePending: false };
  if (!current.configured || current.operationId === null || !sameOperation(current, input)) {
    throw revisionConflict();
  }
  budget.check();
  const timestamp = now();
  const workTag = workBannerCacheTag(input.workId);
  const circleMediaTag = circleMediaCacheTag(input.circleId);
  const receiptKey = identity(input);
  const statements = [runtime.db.prepare(`INSERT INTO work_language_receipts
    (work_id,circle_id,revision,operation_id,primary_locale,locales_json,payload_hash,write_active,applied_at,cache_pending,cache_last_attempt_at)
    VALUES (?,?,?,?,?,?,?,1,?,1,?)
    ON CONFLICT(work_id) DO UPDATE SET revision=excluded.revision,operation_id=excluded.operation_id,
      primary_locale=excluded.primary_locale,locales_json=excluded.locales_json,payload_hash=excluded.payload_hash,
      write_active=1,applied_at=excluded.applied_at,cache_pending=1,cache_last_attempt_at=excluded.cache_last_attempt_at
    WHERE excluded.circle_id = work_language_receipts.circle_id AND (
      excluded.revision > work_language_receipts.revision OR (
        excluded.revision = work_language_receipts.revision
        AND excluded.operation_id = work_language_receipts.operation_id
        AND excluded.payload_hash = work_language_receipts.payload_hash
        AND (
          NOT EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = excluded.work_id)
          OR EXISTS (SELECT 1 FROM work_language_settings
            WHERE work_id = excluded.work_id AND updated_at <= ?
              AND (locales_json <> excluded.locales_json OR primary_locale <> excluded.primary_locale))
        )
      )
    )`)
    .bind(input.workId, input.circleId, input.revision, input.operationId, input.primaryLocale,
      JSON.stringify(input.locales), input.payloadHash, timestamp, timestamp, timestamp - FENCE_REPAIR_MIN_AGE_MS),
    languageCheck(runtime.db, input, receiptKey),
    runtime.db.prepare(`UPDATE banner_variants AS linked
     SET (destination_url, media_key, media_type, content_type, file_name, byte_size) = (
       SELECT source.destination_url, source.media_key, source.media_type, source.content_type,
              source.file_name, source.byte_size
       FROM banner_variants source
       WHERE source.banner_id = linked.banner_id AND source.locale = ? AND source.use_default_content = 0
     ), updated_at = MAX(?, updated_at + 1)
     WHERE linked.use_default_content = 1
       AND linked.banner_id IN (SELECT id FROM banners WHERE scope = 'work' AND work_id = ? AND circle_id = ?)
       AND EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = ? AND primary_locale <> ?) AND ${MARKER}`).bind(input.primaryLocale, timestamp, input.workId, input.circleId, input.workId, input.primaryLocale, ...receiptKey),
    runtime.db.prepare(`UPDATE banners SET updated_at = MAX(?, updated_at + 1)
     WHERE scope = 'work' AND work_id = ? AND circle_id = ?
       AND EXISTS (SELECT 1 FROM banner_variants WHERE banner_id = banners.id AND use_default_content = 1)
       AND EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = ? AND primary_locale <> ?) AND ${MARKER}`).bind(timestamp, input.workId, input.circleId, input.workId, input.primaryLocale, ...receiptKey),
    runtime.db.prepare(`INSERT INTO cache_purges (tag, requested_at)
      SELECT 'banner-' || lower(replace(banner.id, '-', '')), ?
      FROM banners banner WHERE banner.scope = 'work' AND banner.work_id = ? AND banner.circle_id = ?
        AND EXISTS (SELECT 1 FROM banner_variants WHERE banner_id = banner.id AND use_default_content = 1)
        AND EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = ? AND primary_locale <> ?)
        AND ${MARKER}
      ON CONFLICT(tag) DO UPDATE SET requested_at = excluded.requested_at`)
      .bind(timestamp, input.workId, input.circleId, input.workId, input.primaryLocale, ...receiptKey),
    runtime.db.prepare(`INSERT INTO cache_purges (tag, requested_at)
      SELECT value, ? FROM json_each(?) WHERE ${MARKER}
      ON CONFLICT(tag) DO UPDATE SET requested_at = excluded.requested_at`)
      .bind(timestamp, JSON.stringify([workTag, circleMediaTag]), ...receiptKey),
    runtime.db.prepare(`INSERT INTO work_language_settings
       (work_id, circle_id, primary_locale, locales_json, updated_at)
     SELECT ?, ?, ?, ?, ? WHERE ${MARKER}
     ON CONFLICT(work_id) DO UPDATE SET
       circle_id = excluded.circle_id, primary_locale = excluded.primary_locale,
       locales_json = excluded.locales_json,
       updated_at = MAX(excluded.updated_at, work_language_settings.updated_at + 1)`).bind(input.workId, input.circleId, input.primaryLocale, JSON.stringify(input.locales), timestamp, ...receiptKey),
    runtime.db.prepare(`DELETE FROM banner_mutation_checks WHERE ${MARKER}`).bind(...receiptKey),
    runtime.db.prepare(`UPDATE work_language_receipts SET write_active = 0 WHERE ${IDENTITY} AND write_active = 1`).bind(...receiptKey),
    readReceipt(runtime.db, input.workId),
  ];
  let results: D1Result<LanguageReceiptRow>[];
  try { results = await runtime.db.batch<LanguageReceiptRow>(statements); }
  catch (error) {
    const message = String(error);
    if (message.includes("BANNER_CONFLICT")) throw new BannerApiError(409, "BANNER_CONFLICT", "別の操作で更新されています。最新の内容を読み込んでください。");
    if (message.includes("WORK_CIRCLE_MISMATCH")) throw new BannerApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
    if (message.includes("WORK_LANGUAGE_RECEIPT_IDENTITY")) throw revisionConflict();
    throw error;
  }
  runtime.invalidatePublicWorkCache?.({ workId: input.workId });
  runtime.invalidatePublicWorkCache?.({ circleId: input.circleId });
  const final = results[statements.length - 1]?.results[0];
  budget.check();
  if (final && final.circle_id === input.circleId && final.revision > input.revision) return { ...input, result: "superseded", cachePending: false };
  if (!sameReceipt(final, input)) throw revisionConflict();
  const result = results[0]?.meta.changes === 1 ? "applied" : "duplicate";
  const cachePending = await completeLanguageCache(runtime, input, budget);
  budget.check();
  return { ...input, result, cachePending };
}

export async function queueLegacyWorkLanguagePurges(db: D1Database): Promise<void> {
  const legacy = await db.prepare(
    `SELECT work_id, circle_id, revision FROM work_language_receipts
     WHERE cache_pending = 1 AND write_active = 0 AND cache_last_attempt_at = 0
     ORDER BY work_id LIMIT 50`,
  ).all<{ work_id: string; circle_id: string; revision: number }>();
  if (legacy.results.length === 0) return;
  const timestamp = now();
  const tags = legacy.results.flatMap((row) => [
    workBannerCacheTag(row.work_id),
    circleMediaCacheTag(row.circle_id),
  ]);
  await db.batch([
    queuePurge(db, tags, timestamp),
    ...legacy.results.map((row) => db.prepare(
      "UPDATE work_language_receipts SET cache_last_attempt_at = ? WHERE work_id = ? AND revision = ? AND cache_last_attempt_at = 0",
    ).bind(timestamp, row.work_id, row.revision)),
  ]);
}

export async function reconcileWorkLanguageCacheReceipts(db: D1Database): Promise<void> {
  await db.prepare(
    `UPDATE work_language_receipts
     SET cache_pending = 0
     WHERE cache_pending = 1
       AND write_active = 0
       AND cache_last_attempt_at > 0
       AND NOT EXISTS (
         SELECT 1 FROM cache_purges
         WHERE tag IN (
           'banner-work-' || lower(replace(work_language_receipts.work_id, '-', '')),
           'banner-media-circle-' || lower(replace(work_language_receipts.circle_id, '-', ''))
         )
       )`,
  ).run();
}
