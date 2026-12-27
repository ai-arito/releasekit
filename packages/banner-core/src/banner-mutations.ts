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
  BannerAuthorizationContext,
  BannerAuthorizedCircle,
  BannerCacheFlushOptions,
  BannerRuntime,
} from "./runtime";
import {
  type BannerScope,
  type BannerRow,
  type BannerVariantRow,
  type BannerVariantInput,
  type BannerVariantUpdateInput,
  type ManagedBanner,
  BANNER_COLUMNS,
  VARIANT_COLUMNS,
  normalizeDestinationUrl,
  normalizeBannerName,
  normalizeDisplay,
  validateMedia,
  circleScopeForPermission,
  circleAndWork,
  bannerTarget,
  managedBanner,
  workLanguageSettings,
  circleLanguageSettings,
  assertAllowedLocales,
  ensureUniqueVariants,
  defaultLocaleForLinkedVariants,
  type BannerCreateInput,
  bannerRow,
} from "./banner-shared";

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

function variantPlan({ circle, work }: ReturnType<typeof bannerTarget>, input: BannerVariantInput[]) {
  const variants = ensureUniqueVariants(input);
  const languages = assertAllowedLocales(
    work ? workLanguageSettings(work) : circleLanguageSettings(circle),
    variants.map(variant => variant.locale),
  );
  return {
    defaultLocale: defaultLocaleForLinkedVariants(variants, languages),
    primary: variants.filter(variant => !variant.useDefaultContent),
    linked: variants.filter(variant => variant.useDefaultContent),
  };
}

function requireMedia(row: BannerVariantRow | undefined, locale: string): BannerVariantRow {
  if (!row) {
    throw new BannerApiError(422, "MEDIA_REQUIRED", `${locale}の画像または動画を選択してください。`, { locale });
  }
  return row;
}

async function assertStorageAvailable(runtime: BannerRuntime, circleId: string, bytes: number, released: Set<string>) {
  await assertCircleStorageAvailable(runtime, circleId, bytes, released);
  await assertGlobalStorageAvailable(runtime, bytes);
}

function checkVersion(runtime: BannerRuntime, row: BannerRow) {
  return runtime.db.prepare(
    "INSERT INTO banner_mutation_checks (valid) SELECT EXISTS(SELECT 1 FROM banners WHERE id = ? AND updated_at = ?)",
  ).bind(row.id, row.updated_at);
}

async function prepareVariants(
  runtime: BannerRuntime,
  row: BannerRow,
  plan: ReturnType<typeof variantPlan>,
  existing: BannerVariantRow[],
  copies: Map<string, BannerVariantRow> | null,
  uploadedKeys: string[],
) {
  const previous = new Map(existing.map(variant => [variant.locale, variant]));
  const path = row.scope === "circle" ? `circles/${row.circle_id}` : `works/${row.work_id}`;
  const planned = plan.primary.map(({ locale, destinationUrl, media }) => {
    const url = normalizeDestinationUrl(destinationUrl);
    if (!media) return { locale, url, source: requireMedia((copies ?? previous).get(locale), locale) };
    const { contentType, mediaType, fileName } = validateMedia(runtime, media);
    const details = {
      content_type: contentType,
      media_type: mediaType,
      file_name: fileName,
      byte_size: media.bytes.byteLength,
    };
    return { locale, url, details, bytes: media.bytes };
  });
  let uploadedBytes = 0;
  const settled = await Promise.allSettled(planned.map(async (item): Promise<BannerVariantRow> => {
    const { locale, url, source } = item;
    if (source && !copies) {
      const candidate: BannerVariantRow = { ...source, use_default_content: 0, destination_url: url };
      if (!hasSameVariantContent(source, candidate)) candidate.updated_at = row.updated_at;
      return candidate;
    }
    const key = `banners/${path}/${row.id}/${locale}/${crypto.randomUUID()}`;
    let bytes: Uint8Array | ArrayBuffer;
    if (source) {
      const object = await runtime.media.get(source.media_key);
      if (!object) {
        throw new BannerApiError(409, "SOURCE_MEDIA_NOT_FOUND", "複製元の画像または動画が見つかりません。ファイルを選び直してください。", { locale });
      }
      bytes = await object.arrayBuffer();
    } else {
      bytes = item.bytes;
    }
    const details = item.source ?? item.details;
    await runtime.media.put(key, bytes, { httpMetadata: { contentType: details.content_type } });
    uploadedKeys.push(key);
    uploadedBytes += details.byte_size;
    return {
      banner_id: row.id,
      locale,
      use_default_content: 0,
      destination_url: url,
      media_key: key,
      media_type: details.media_type,
      content_type: details.content_type,
      file_name: details.file_name,
      byte_size: details.byte_size,
      created_at: previous.get(locale)?.created_at ?? row.updated_at,
      updated_at: row.updated_at,
    };
  }));
  const variants = settled.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  const primary = variants.find(variant => variant.locale === plan.defaultLocale);
  for (const { locale } of plan.linked) {
    if (!primary) throw new Error("Linked banner variant requires a default variant.");
    const old = previous.get(locale);
    const linked: BannerVariantRow = {
      ...primary, locale, use_default_content: 1,
      created_at: old?.created_at ?? row.updated_at,
      updated_at: row.updated_at,
    };
    if (old && hasSameVariantContent(old, linked)) linked.updated_at = old.updated_at;
    variants.push(linked);
  }
  return { variants, uploadedBytes };
}

async function saveBanner(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  row: BannerRow,
  statements: D1PreparedStatement[],
  existing: BannerVariantRow[],
  plan: ReturnType<typeof variantPlan> | null,
  copies: Map<string, BannerVariantRow> | null,
  options?: BannerCacheFlushOptions,
) {
  const uploadedKeys: string[] = [];
  let variants = existing;
  const tags = () => bannerCacheTags({ id: row.id, circleId: row.circle_id, workId: row.work_id });
  const createTags = copies ? tags() : null;
  try {
    if (plan) {
      const prepared = await prepareVariants(runtime, row, plan, existing, copies, uploadedKeys);
      variants = prepared.variants;
      for (const variant of variants) {
        statements.push(runtime.db.prepare(
          `INSERT INTO banner_variants (${VARIANT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          variant.banner_id, variant.locale, variant.use_default_content, variant.destination_url,
          variant.media_key, variant.media_type, variant.content_type, variant.file_name,
          variant.byte_size, variant.created_at, variant.updated_at,
        ));
      }
      if (row.scope === "work" && row.work_id !== null) {
        statements.push(runtime.db.prepare(`INSERT INTO banner_mutation_checks (valid)
          SELECT NOT EXISTS (SELECT 1 FROM work_language_settings wls WHERE wls.work_id = ?
            AND EXISTS (SELECT 1 FROM json_each(?) v
              WHERE v.value NOT IN (SELECT value FROM json_each(wls.locales_json))))`)
          .bind(row.work_id, JSON.stringify(variants.map(variant => variant.locale))));
      }
      const retained = new Set(variants.map(variant => variant.media_key));
      const sizes = new Map(existing.map(variant => [variant.media_key, variant.byte_size]));
      for (const [key, size] of sizes) {
        if (!retained.has(key)) statements.push(runtime.db.prepare(
          `INSERT INTO media_deletions (media_key, byte_size) VALUES (?, ?)
           ON CONFLICT(media_key) DO UPDATE SET byte_size = MAX(media_deletions.byte_size, excluded.byte_size)`,
        ).bind(key, size));
      }
      if (copies || uploadedKeys.length) statements.push(circleStorageCheckStatement(runtime, row.circle_id));
      if (prepared.uploadedBytes > 0) {
        statements.push(globalStorageCheckStatement(runtime, prepared.uploadedBytes));
        statements.push(incrementGlobalMediaUsageStatement(runtime, prepared.uploadedBytes));
      }
    }
    statements.push(runtime.db.prepare("DELETE FROM banner_mutation_checks"));
    statements.push(queuePurge(runtime.db, createTags ?? tags()));
    await runtime.db.batch(statements);
  } catch (error) {
    if (uploadedKeys.length > 0) await runtime.media.delete(uploadedKeys);
    if (String(error).includes("BANNER_CONFLICT")) throw bannerConflict();
    throw error;
  }
  runtime.flushPublicCachePurges(options);
  return managedBanner(runtime, row, variants, bannerTarget(authorization, row, "banner.view"));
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
  const plan = variantPlan(targetContext, input.variants);
  const sourceVariants = input.sourceBannerId === undefined
    ? null
    : await duplicationSource(runtime, authorization, {
      scope: target.scope,
      circleId: targetContext.circle.id,
      workId: targetContext.work?.id ?? null,
    }, input.sourceBannerId);
  const copiedFrom = new Map(sourceVariants?.map(variant => [variant.locale, variant]));
  let plannedUploadBytes = 0;
  for (const variant of plan.primary) {
    if (variant.media) plannedUploadBytes += variant.media.bytes.byteLength;
    else plannedUploadBytes += requireMedia(copiedFrom.get(variant.locale), variant.locale).byte_size;
  }
  await assertStorageAvailable(runtime, targetContext.circle.id, plannedUploadBytes, new Set());
  const id = crypto.randomUUID();
  const current = now();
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
  const change = runtime.db.prepare(
    `INSERT INTO banners
      (id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at,
       created_by_user_id, created_at, updated_at, excluded_work_ids_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id, row.scope, row.circle_id, row.work_id, row.name, row.paused,
    row.priority, row.starts_at, row.ends_at, row.created_by_user_id,
    row.created_at, row.updated_at, row.excluded_work_ids_json,
  );
  return saveBanner(runtime, authorization, row, [change], [], plan, copiedFrom, options);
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
  const plan = input.variants === undefined ? null : variantPlan(targetContext, input.variants);
  if (plan) {
    const retainedLocales = new Set(plan.primary.filter(variant => !variant.media).map(variant => variant.locale));
    const retained = new Set(existingVariants.filter(row => retainedLocales.has(row.locale)).map(row => row.media_key));
    const released = new Set(existingVariants.map(row => row.media_key).filter(key => !retained.has(key)));
    const bytes = plan.primary.reduce((sum, variant) => sum + (variant.media?.bytes.byteLength ?? 0), 0);
    await assertStorageAvailable(runtime, existing.circle_id, bytes, released);
  }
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
  const statements = [
    checkVersion(runtime, existing),
    runtime.db.prepare(
      `UPDATE banners
       SET name = ?, paused = ?, priority = ?, starts_at = ?, ends_at = ?, updated_at = ?, excluded_work_ids_json = ?
       WHERE id = ?`,
    ).bind(name, paused, display.priority, display.startsAt, display.endsAt, updatedAt, excludedWorkIds, existing.id),
  ];
  if (plan) statements.push(runtime.db.prepare("DELETE FROM banner_variants WHERE banner_id = ?").bind(existing.id));
  return saveBanner(runtime, authorization, updated, statements, existingVariants, plan, null, options);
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
      checkVersion(runtime, existing),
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
