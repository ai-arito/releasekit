import { extractObjectBasename, parseSourceMapV3, type ParsedSourceMap } from "./sourcemap";
import { type ClipEnv } from "./types";
import {
  DSN_KEY_DIGEST_CONTEXT,
  SOURCEMAP_MAX_BYTES,
  TOKEN_DIGEST_CONTEXT,
  TOKEN_PREFIX,
  dsnKeyEncContext,
  tokenEncContext,
  type IngestEnv,
  type ProjectKeyRow,
  type ProjectScope,
  type ProjectSettingsRow,
  type StoreEnv,
} from "./sentry-store-shared";
import { decryptContextualText, encryptContextualText, hmacSha256, now, randomToken, sha256Hex } from "./crypto";
import { ApiError } from "./http";
import {
  ENGINES,
  SPIKE_THRESHOLD_DEFAULT,
  SPIKE_THRESHOLD_MAX,
  SPIKE_THRESHOLD_MIN,
  type DsnSetupInfo,
  type ProjectSetup,
  type ProjectStats,
} from "./clip-sentry";
import { persistDebugFile } from "./debug-file-store";

const SOURCEMAP_LRU_MAX_ENTRIES = 4;
const SOURCEMAP_LRU_MAX_BYTES = 16 * 1024 * 1024; // 16 MiB

const sourceMapLru = new Map<string, { map: ParsedSourceMap; bytes: number }>();
let sourceMapLruBytes = 0;

function getCachedSourceMap(cacheKey: string): ParsedSourceMap | null {
  const entry = sourceMapLru.get(cacheKey);
  if (!entry) return null;
  sourceMapLru.delete(cacheKey);
  sourceMapLru.set(cacheKey, entry);
  return entry.map;
}

function setCachedSourceMap(cacheKey: string, map: ParsedSourceMap, bytes: number): void {
  if (bytes <= 0 || bytes > SOURCEMAP_LRU_MAX_BYTES) return;
  const existing = sourceMapLru.get(cacheKey);
  if (existing) {
    sourceMapLruBytes -= existing.bytes;
    sourceMapLru.delete(cacheKey);
  }
  while (
    sourceMapLru.size >= SOURCEMAP_LRU_MAX_ENTRIES
    || sourceMapLruBytes + bytes > SOURCEMAP_LRU_MAX_BYTES
  ) {
    const oldestKey = sourceMapLru.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = sourceMapLru.get(oldestKey);
    sourceMapLru.delete(oldestKey);
    if (oldest) sourceMapLruBytes -= oldest.bytes;
  }
  sourceMapLru.set(cacheKey, { map, bytes });
  sourceMapLruBytes += bytes;
}

function randomHex(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function ingestEndpointFor(env: Pick<ClipEnv, "APP_ORIGIN">, projectId: string): string {
  return `${env.APP_ORIGIN.replace(/\/+$/u, "")}/ingest/v1/${encodeURIComponent(projectId)}`;
}

export function envelopeEndpointFor(env: Pick<ClipEnv, "APP_ORIGIN">, projectId: string): string {
  return `${env.APP_ORIGIN.replace(/\/+$/u, "")}/api/${encodeURIComponent(projectId)}/envelope/`;
}

export function storeEndpointFor(env: Pick<ClipEnv, "APP_ORIGIN">, projectId: string): string {
  return `${env.APP_ORIGIN.replace(/\/+$/u, "")}/api/${encodeURIComponent(projectId)}/store/`;
}

export function dsnUrlFor(env: Pick<ClipEnv, "APP_ORIGIN">, publicKey: string, projectId: string): string {
  const parsed = new URL(env.APP_ORIGIN);
  return `${parsed.protocol}//${publicKey}@${parsed.host}/${encodeURIComponent(projectId)}`;
}

export function dsnHintFor(env: Pick<ClipEnv, "APP_ORIGIN">, hint: string, projectId: string): string {
  return dsnUrlFor(env, `****${hint}`, projectId);
}

export function mcpEndpointFor(env: Pick<ClipEnv, "ACCOUNT_ORIGIN">): string {
  return `${env.ACCOUNT_ORIGIN.replace(/\/+$/u, "")}/mcp`;
}

async function createTokenMaterial(env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">, projectId: string) {
  const token = `${TOKEN_PREFIX}${randomToken(24)}`;
  const [encrypted, digest] = await Promise.all([
    encryptContextualText(token, env.TOKEN_ENCRYPTION_KEY, tokenEncContext(projectId)),
    hmacSha256(token, env.TOKEN_ENCRYPTION_KEY, TOKEN_DIGEST_CONTEXT),
  ]);
  return { token, encrypted, digest, hint: token.slice(-4) };
}

async function createPublicKeyMaterial(env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">, projectId: string) {
  const publicKey = randomHex(16);
  const [encrypted, digest] = await Promise.all([
    encryptContextualText(publicKey, env.TOKEN_ENCRYPTION_KEY, dsnKeyEncContext(projectId)),
    hmacSha256(publicKey, env.TOKEN_ENCRYPTION_KEY, DSN_KEY_DIGEST_CONTEXT),
  ]);
  return { publicKey, encrypted, digest, hint: publicKey.slice(-4) };
}

export async function ensureProjectSettings(
  env: StoreEnv,
  scope: ProjectScope,
): Promise<ProjectSettingsRow> {
  const readSettings = () => env.DB.prepare(
    "SELECT * FROM project_settings WHERE project_id = ?",
  ).bind(scope.projectId).first<ProjectSettingsRow>();
  const existing = await readSettings();
  if (existing) {
    if (existing.circle_id !== scope.circleId) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
    }
    return existing;
  }
  const at = now();
  const material = await createTokenMaterial(env, scope.projectId);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO project_settings (
      project_id, circle_id, enabled, spike_threshold_per_min, ingest_token_enc, ingest_token_digest,
      ingest_token_hint, token_rotated_at, created_at, updated_at, last_symbol_uploaded_at
    ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?,
      COALESCE((SELECT MAX(uploaded_at) FROM debug_files WHERE project_id = ?), 0)
    )`,
  ).bind(
    scope.projectId,
    scope.circleId,
    SPIKE_THRESHOLD_DEFAULT,
    material.encrypted,
    material.digest,
    material.hint,
    at,
    at,
    at,
    scope.projectId,
  ).run();
  const created = await readSettings();
  if (!created || created.circle_id !== scope.circleId) {
    throw new ApiError(500, "SETTINGS_INIT_FAILED", "作品設定を初期化できませんでした。");
  }
  return created;
}

async function newProjectKey(env: StoreEnv, scope: ProjectScope, at: number) {
  const id = crypto.randomUUID();
  const material = await createPublicKeyMaterial(env, scope.projectId);
  return env.DB.prepare(
    `INSERT INTO project_keys (
      id, project_id, circle_id, label, public_key_enc, public_key_digest,
      public_key_hint, environment_default, enabled, created_at, updated_at, revoked_at
    ) VALUES (?, ?, ?, 'default', ?, ?, ?, 'production', 1, ?, ?, NULL)`,
  ).bind(id, scope.projectId, scope.circleId, material.encrypted, material.digest, material.hint, at, at);
}

export async function ensureDefaultProjectKey(
  env: StoreEnv,
  scope: ProjectScope,
): Promise<ProjectKeyRow> {
  const latest = () => env.DB.prepare(
    `SELECT * FROM project_keys
     WHERE project_id = ? AND circle_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  ).bind(scope.projectId, scope.circleId).first<ProjectKeyRow>();
  const existing = await latest();
  if (existing) return existing;

  const insert = await newProjectKey(env, scope, now());
  await insert.run();
  const created = await latest();
  if (!created) {
    throw new ApiError(500, "DSN_KEY_INIT_FAILED", "Sentry DSN キーを初期化できませんでした。");
  }
  return created;
}

function toProjectSetup(
  env: Pick<ClipEnv, "APP_ORIGIN" | "ACCOUNT_ORIGIN">,
  row: ProjectSettingsRow,
  keyRow: ProjectKeyRow,
): ProjectSetup {
  return {
    projectId: row.project_id,
    circleId: row.circle_id,
    enabled: row.enabled === 1,
    retainRawMinidump: (row.retain_raw_minidump ?? 0) === 1,
    usePublicSymbols: (row.use_public_symbols ?? 1) === 1,
    aiExplainEnabled: (row.ai_explain_enabled ?? 1) === 1,
    spikeThresholdPerMin: Number(row.spike_threshold_per_min ?? SPIKE_THRESHOLD_DEFAULT),
    ingestEndpoint: ingestEndpointFor(env, row.project_id),
    envelopeEndpoint: envelopeEndpointFor(env, row.project_id),
    storeEndpoint: storeEndpointFor(env, row.project_id),
    dsnHint: dsnHintFor(env, keyRow.public_key_hint, row.project_id),
    dsnRotatedAt: keyRow.updated_at,
    tokenHint: row.ingest_token_hint,
    tokenRotatedAt: row.token_rotated_at,
    mcpEndpoint: mcpEndpointFor(env),
    supportedEngines: [...ENGINES],
  };
}

function projectCredentials(env: StoreEnv, scope: ProjectScope) {
  return Promise.all([ensureProjectSettings(env, scope), ensureDefaultProjectKey(env, scope)]);
}

export async function getProjectSetup(env: StoreEnv, scope: ProjectScope): Promise<ProjectSetup> {
  const [row, keyRow] = await projectCredentials(env, scope);
  return toProjectSetup(env, row, keyRow);
}

export async function getProjectDsnSetup(env: StoreEnv, scope: ProjectScope): Promise<DsnSetupInfo> {
  const [settings, keyRow] = await projectCredentials(env, scope);
  const publicKey = await decryptContextualText(
    keyRow.public_key_enc,
    env.TOKEN_ENCRYPTION_KEY,
    dsnKeyEncContext(scope.projectId),
  );
  return {
    projectId: scope.projectId,
    circleId: scope.circleId,
    enabled: settings.enabled === 1,
    dsn: dsnUrlFor(env, publicKey, scope.projectId),
    publicKeyHint: keyRow.public_key_hint,
    envelopeEndpoint: envelopeEndpointFor(env, scope.projectId),
    storeEndpoint: storeEndpointFor(env, scope.projectId),
    legacyIngestEndpoint: ingestEndpointFor(env, scope.projectId),
    environmentDefault: keyRow.environment_default || "production",
    rotatedAt: keyRow.updated_at,
  };
}

export async function rotateProjectDsnKey(env: StoreEnv, scope: ProjectScope): Promise<DsnSetupInfo> {
  await ensureProjectSettings(env, scope);
  const at = now();
  const insert = await newProjectKey(env, scope, at);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE project_keys SET revoked_at = ?, updated_at = ?
       WHERE project_id = ? AND circle_id = ? AND revoked_at IS NULL`,
    ).bind(at, at, scope.projectId, scope.circleId),
    insert,
  ]);
  return getProjectDsnSetup(env, scope);
}

export async function getProjectPluginConfig(env: StoreEnv, scope: ProjectScope) {
  const [row, keyRow] = await projectCredentials(env, scope);
  const [token, publicKey] = await Promise.all([
    decryptContextualText(row.ingest_token_enc, env.TOKEN_ENCRYPTION_KEY, tokenEncContext(scope.projectId)),
    decryptContextualText(keyRow.public_key_enc, env.TOKEN_ENCRYPTION_KEY, dsnKeyEncContext(scope.projectId)),
  ]);
  return {
    projectId: row.project_id,
    ingestToken: token,
    publicKey,
    dsn: dsnUrlFor(env, publicKey, row.project_id),
    endpoint: ingestEndpointFor(env, row.project_id),
    envelopeEndpoint: envelopeEndpointFor(env, row.project_id),
    storeEndpoint: storeEndpointFor(env, row.project_id),
  };
}

export async function updateProjectSettings(
  env: StoreEnv,
  scope: ProjectScope,
  input: {
    enabled?: boolean;
    retainRawMinidump?: boolean;
    usePublicSymbols?: boolean;
    aiExplainEnabled?: boolean;
    spikeThresholdPerMin?: number;
  },
): Promise<ProjectSetup> {
  const existing = await ensureProjectSettings(env, scope);
  const at = now();
  const nextEnabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled;
  const nextRetain = input.retainRawMinidump !== undefined
    ? (input.retainRawMinidump ? 1 : 0)
    : (existing.retain_raw_minidump ?? 0);
  const nextPublicSymbols = input.usePublicSymbols !== undefined
    ? (input.usePublicSymbols ? 1 : 0)
    : (existing.use_public_symbols ?? 1);
  const nextAiExplainEnabled = input.aiExplainEnabled !== undefined
    ? (input.aiExplainEnabled ? 1 : 0)
    : (existing.ai_explain_enabled ?? 1);
  let nextSpikeThreshold = Number(existing.spike_threshold_per_min ?? SPIKE_THRESHOLD_DEFAULT);
  if (input.spikeThresholdPerMin !== undefined) {
    const val = Math.trunc(input.spikeThresholdPerMin);
    if (!Number.isInteger(val) || val < SPIKE_THRESHOLD_MIN || val > SPIKE_THRESHOLD_MAX) {
      throw new ApiError(422, "VALIDATION_ERROR", `スパイク保護閾値は ${SPIKE_THRESHOLD_MIN}〜${SPIKE_THRESHOLD_MAX} の整数で指定してください。`);
    }
    nextSpikeThreshold = val;
  }
  await env.DB.prepare(
    `UPDATE project_settings
     SET enabled = ?, retain_raw_minidump = ?, use_public_symbols = ?, ai_explain_enabled = ?, spike_threshold_per_min = ?, updated_at = ?
     WHERE project_id = ? AND circle_id = ?`,
  ).bind(
    nextEnabled,
    nextRetain,
    nextPublicSymbols,
    nextAiExplainEnabled,
    nextSpikeThreshold,
    at,
    scope.projectId,
    scope.circleId,
  ).run();
  return getProjectSetup(env, scope);
}

export async function rotateIngestToken(env: StoreEnv, scope: ProjectScope): Promise<ProjectSetup> {
  const existing = await ensureProjectSettings(env, scope);
  const at = Math.max(now(), Number(existing.token_rotated_at ?? 0) + 1);
  const material = await createTokenMaterial(env, scope.projectId);
  await env.DB.prepare(
    `UPDATE project_settings
     SET ingest_token_enc = ?, ingest_token_digest = ?, ingest_token_hint = ?, token_rotated_at = ?, updated_at = ?
     WHERE project_id = ? AND circle_id = ?`,
  ).bind(
    material.encrypted,
    material.digest,
    material.hint,
    at,
    at,
    scope.projectId,
    scope.circleId,
  ).run();
  return getProjectSetup(env, scope);
}

export async function listProjectStats(
  db: D1Database,
  works: readonly ProjectScope[],
): Promise<Map<string, ProjectStats>> {
  const map = new Map<string, ProjectStats>();
  if (works.length === 0) return map;
  const projectIds = works.map((w) => w.projectId);
  const [settingsRows, issueRows] = await db.batch([
    db.prepare(
      `SELECT project_id, circle_id, enabled FROM project_settings
       WHERE project_id IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(projectIds)),
    db.prepare(
      `SELECT
         project_id,
         SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_issues,
         COALESCE(SUM(occurrence_count), 0) AS total_occurrences,
         MAX(last_seen_at) AS last_seen_at
       FROM error_issues
       WHERE project_id IN (SELECT value FROM json_each(?))
       GROUP BY project_id`,
    ).bind(JSON.stringify(projectIds)),
  ]);

  function byProject<Row extends { project_id: string }>(result: D1Result<unknown> | undefined) {
    return new Map(((result?.results ?? []) as Row[]).map(row => [row.project_id, row]));
  }
  const settingsByProject = byProject<Pick<ProjectSettingsRow, "project_id" | "circle_id" | "enabled">>(settingsRows);
  const issuesByProject = byProject<{
    project_id: string;
    open_issues: number;
    total_occurrences: number;
    last_seen_at: number | null;
  }>(issueRows);

  for (const work of works) {
    const setting = settingsByProject.get(work.projectId);
    const stats = issuesByProject.get(work.projectId);
    map.set(work.projectId, {
      projectId: work.projectId,
      circleId: work.circleId,
      enabled: setting ? setting.enabled === 1 : true,
      openIssues: Number(stats?.open_issues ?? 0),
      totalOccurrences: Number(stats?.total_occurrences ?? 0),
      lastSeenAt: stats?.last_seen_at ?? null,
    });
  }
  return map;
}

export async function lookupToken(env: IngestEnv, projectId: string, token: string) {
  const digest = await hmacSha256(token, env.TOKEN_ENCRYPTION_KEY, TOKEN_DIGEST_CONTEXT);
  const settings = await env.DB.prepare(
    "SELECT project_id, circle_id, enabled FROM project_settings WHERE project_id = ? AND ingest_token_digest = ?",
  ).bind(projectId, digest).first<{ project_id: string; circle_id: string; enabled: number }>();
  if (settings && settings.enabled !== 1) {
    throw new ApiError(409, "INGEST_DISABLED", "この作品のエラー受付は現在停止しています。");
  }
  return settings ? { circleId: settings.circle_id, projectId: settings.project_id } : null;
}

export type IngestSettings = {
  retain_raw_minidump: number | null;
  ai_explain_enabled: number | null;
  spike_threshold_per_min: number | null;
  last_symbol_uploaded_at: number | null;
};

export const authenticatedSettings = new WeakMap<ProjectScope, IngestSettings>();

export async function authenticateSentryKey(
  env: IngestEnv,
  projectId: string,
  key: string,
): Promise<ProjectScope & { environmentDefault: string }> {
  const cleanKey = key.trim();
  if (!cleanKey) {
    throw new ApiError(401, "INVALID_DSN_KEY", "Sentry DSN キーが必要です。");
  }

  const dsnDigest = await hmacSha256(cleanKey, env.TOKEN_ENCRYPTION_KEY, DSN_KEY_DIGEST_CONTEXT);
  const keyRow = await env.DB.prepare(
    `SELECT k.project_id, k.circle_id, k.environment_default, k.enabled AS key_enabled, s.enabled AS project_enabled,
            s.retain_raw_minidump, s.ai_explain_enabled, s.spike_threshold_per_min, s.last_symbol_uploaded_at
     FROM project_keys k
     LEFT JOIN project_settings s ON s.project_id = k.project_id
     WHERE k.project_id = ? AND k.public_key_digest = ? AND k.revoked_at IS NULL`,
  ).bind(projectId, dsnDigest).first<IngestSettings & {
    project_id: string;
    circle_id: string;
    environment_default: string;
    key_enabled: number;
    project_enabled: number | null;
  }>();

  if (keyRow) {
    if (keyRow.key_enabled !== 1) {
      throw new ApiError(403, "KEY_DISABLED", "この DSN キーは無効化されています。");
    }
    if (keyRow.project_enabled !== null && keyRow.project_enabled !== 1) {
      throw new ApiError(409, "INGEST_DISABLED", "この作品のエラー受付は現在停止しています。");
    }
    const scope = {
      circleId: keyRow.circle_id,
      projectId: keyRow.project_id,
      environmentDefault: keyRow.environment_default || "production",
    };
    authenticatedSettings.set(scope, keyRow);
    return scope;
  }

  if (cleanKey.startsWith(TOKEN_PREFIX)) {
    const scope = await lookupToken(env, projectId, cleanKey);
    if (scope) return { ...scope, environmentDefault: "production" };
  }

  throw new ApiError(401, "INVALID_DSN_KEY", "DSN キーが無効か、再発行により失効しています。");
}

export async function uploadSourceMap(
  env: StoreEnv,
  scope: ProjectScope,
  input: { rawText: string; release: string; objectName: string; debugId?: string },
): Promise<{ id: string; debugId: string; objectName: string; release: string; sizeBytes: number; sha256: string }> {
  const bytes = new TextEncoder().encode(input.rawText);
  if (bytes.byteLength === 0) {
    throw new ApiError(422, "EMPTY_SOURCEMAP", "Source Map の内容が空です。");
  }
  if (bytes.byteLength > SOURCEMAP_MAX_BYTES) {
    throw new ApiError(413, "SOURCEMAP_TOO_LARGE", "Source Map は 20MiB 以下にしてください。");
  }
  let parsed;
  try {
    parsed = parseSourceMapV3(input.rawText);
  } catch (err) {
    throw new ApiError(422, "INVALID_SOURCEMAP", err instanceof Error ? err.message : "Source Map v3 形式ではありません。");
  }

  const sha256 = await sha256Hex(input.rawText);
  const rawDebugId = input.debugId?.trim() || parsed.debugId?.trim() || sha256.slice(0, 32);
  if (
    !/^[A-Za-z0-9._-]{1,128}$/u.test(rawDebugId)
    || rawDebugId.includes("..")
    || rawDebugId.startsWith(".")
  ) {
    throw new ApiError(422, "INVALID_DEBUG_ID", "debugId は英数字・ドット・ハイフン・アンダースコア（先頭ドット・.. 不可、128文字以内）で指定してください。");
  }
  const debugId = rawDebugId;
  const objectName = extractObjectBasename(input.objectName || "")
    .replace(/[\u0000-\u001f\u007f]+/gu, "")
    .trim()
    .slice(0, 200);
  const release = input.release
    .replace(/[\u0000-\u001f\u007f]+/gu, "")
    .trim()
    .slice(0, 100);

  const stored = await persistDebugFile(env, scope, {
    kind: "map", fileType: "sourcemap", codeId: null, arch: "js",
    bytes, debugId, objectName, release, sha256,
  });
  return { id: stored.id, debugId: stored.debugId, objectName, release, sizeBytes: bytes.byteLength, sha256 };
}

const sourceMapMisses = new Map<string, number>();

export async function resolveProjectSourceMap(
  env: IngestEnv,
  projectId: string,
  release: string,
  uploadedAt: number | null,
  lookup: { filename: string; basename: string; debugId?: string },
) {
  if (!env.CLIP_SYMBOLS || uploadedAt === 0 || (!lookup.debugId && !lookup.basename)) return null;
  const key = JSON.stringify([projectId, uploadedAt, release, lookup.basename, lookup.debugId]);
  const expires = sourceMapMisses.get(key);
  if (expires && expires > Date.now()) {
    sourceMapMisses.delete(key);
    sourceMapMisses.set(key, expires);
    return null;
  }
  const row = await env.DB.prepare(
    `SELECT r2_key, sha256, size_bytes FROM (
       SELECT r2_key, sha256, size_bytes, 0 AS priority, uploaded_at
       FROM debug_files WHERE project_id = ?1 AND debug_id = ?2 AND file_type = 'sourcemap'
       UNION ALL
       SELECT r2_key, sha256, size_bytes, CASE WHEN ?3 <> '' AND release = ?3 THEN 1 ELSE 2 END, uploaded_at
       FROM debug_files WHERE project_id = ?1 AND file_type = 'sourcemap' AND ?4 <> '' AND object_name IN (?4, ?5)
     ) ORDER BY priority, uploaded_at DESC LIMIT 1`,
  ).bind(projectId, lookup.debugId || null, release, lookup.basename, `${lookup.basename}.map`)
    .first<{ r2_key: string; sha256: string; size_bytes: number }>();
  if (!row) {
    if (uploadedAt !== null && key.length <= 1024) {
      sourceMapMisses.set(key, Date.now() + 30_000);
      if (sourceMapMisses.size > 256) sourceMapMisses.delete(sourceMapMisses.keys().next().value!);
    }
    return null;
  }
  const cacheKey = `${row.r2_key}:${row.sha256}`;
  const cached = getCachedSourceMap(cacheKey);
  if (cached) return cached;

  const obj = await env.CLIP_SYMBOLS.get(row.r2_key);
  if (!obj) return null;
  try {
    const rawText = await obj.text();
    const parsedMap = parseSourceMapV3(rawText);
    const approxBytes = Math.max(Number(row.size_bytes ?? 0), rawText.length * 2);
    setCachedSourceMap(cacheKey, parsedMap, approxBytes);
    return parsedMap;
  } catch {
    return null;
  }
}
