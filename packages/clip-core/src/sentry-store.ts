import { fingerprintOwnerCondition } from "./issue-fingerprint";
import { z } from "zod";
import {
  CRASH_CATEGORIES,
  ENGINES,
  MAX_EVENTS_PER_ISSUE,
  SPIKE_THRESHOLD_DEFAULT,
  SPIKE_THRESHOLD_MAX,
  SPIKE_THRESHOLD_MIN,
  UNTRUSTED_CLIENT_DATA_NOTE,
  UNTRUSTED_FEEDBACK_DATA_NOTE,
  buildCulprit,
  buildFingerprintInputV3,
  buildIssueTitle,
  buildPlainIssuePresentation,
  classifyCrashCategory,
  formatFeedbackForAi,
  formatIssueForAi,
  formatIssuesReportForAi,
  markdownCodeFence,
  parseStackFrames,
  sanitizeBreadcrumbs,
  sanitizeEngineContext,
  scrubPiiText,
  type AiIssueContext,
  type AttachmentPreviewResult,
  type Breadcrumb,
  type BreakdownEntry,
  type CrashCategory,
  type DsnSetupInfo,
  type EngineContext,
  type EngineId,
  type ErrorEventRecord,
  type EventAttachmentMeta,
  type EventLevel,
  type FeedbackLinkedIssue,
  type FeedbackListResponse,
  type FeedbackReportDetail,
  type FeedbackReportSummary,
  type FullEventPayload,
  type HourlyTrendPoint,
  type IngestEventInput,
  type IssueDetail,
  type IssueSort,
  type IssueStatus,
  type IssueSummary,
  type IssueSummarySource,
  type ProjectSetup,
  type ProjectStats,
  type ReleaseHealthSummary,
  type StackFrame,
  type SymbolicationStatus,
} from "./clip-sentry";
import { enrichIssueWithWorkersAi } from "./ai-explain";
import {
  DEFAULT_DAILY_FEEDBACK_LIMIT,
  DEFAULT_DAILY_METRICS_LIMIT,
  DEFAULT_DAILY_QUEUE_LIMIT,
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_DAILY_STORED_EVENT_LIMIT,
  DEFAULT_MAX_EVENTS_BYTES,
  DEFAULT_MAX_RAW_BYTES,
  DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT,
  DEFAULT_PROJECT_DAILY_QUEUE_LIMIT,
  acquireIsolateLease,
  enqueueR2DeletionStatements,
  isD1StorageThrottled,
  parsePositiveIntEnv,
  releaseExactBudget,
  releaseR2Bytes,
  reserveExactBudget,
  reserveR2Bytes,
  type BudgetR2Bucket,
} from "./budget-governor";
import {
  decryptContextualText,
  encryptContextualText,
  hmacSha256,
  now,
  randomToken,
  sha256Hex,
} from "./crypto";
import { ApiError } from "./http";
import {
  buildMergeIssueFacetStatements,
  buildUpsertIssueFacetStatements,
  type IssueFacetRow,
  extractEventFacets,
  issueFacetsStatement,
  mapIssueFacets,
} from "./issue-facets";
import { persistDebugFile } from "./debug-file-store";
import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_TOTAL_MAX_BYTES,
  EVENT_ITEM_MAX_BYTES,
  MAX_EVENT_METADATA_JSON_BYTES,
  MAX_EVENTS_PER_ENVELOPE,
  MINIDUMP_MAX_BYTES,
  UNREAL_REPORT_MAX_BYTES,
  extractCustomContexts,
  isMinidumpBytes,
  normalizeSentryEventPayload,
  normalizeSentryExternalId,
  normalizeSentryFeedbackPayload,
  parseSentryEnvelope,
  parseSentrySessionItem,
  parseSentrySessionsAggregateItem,
  parseUnrealCrashReport,
  sanitizeAttachmentFilename,
  sanitizeMimeContentType,
  scrubAttachmentPayload,
  serializeBoundedJsonRecord,
  type NormalizedSentryEvent,
  type NormalizedSentryFeedback,
  type ParsedSentryEnvelope,
  type SessionReleaseDelta,
} from "./sentry-envelope";
import { extractObjectBasename, parseSourceMapV3, symbolicateJsFrames, type ParsedSourceMap } from "./sourcemap";
import { symbolicateEventWithContainer } from "./symbolicator";
import type { ClipEnv, IngestQueueMessage } from "./types";

export type ProjectScope = Readonly<{ circleId: string; projectId: string }>;

const TOKEN_PREFIX = "clip_tok_";
const TOKEN_DIGEST_CONTEXT = "clip-v2:ingest-token-digest";
const DSN_KEY_DIGEST_CONTEXT = "clip-v3:dsn-key-digest";
const REPORTER_HASH_CONTEXT = "clip-v2:reporter";
const SESSION_DEDUP_HASH_CONTEXT = "clip-v3:session-dedup";
const SESSION_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const tokenEncContext = (projectId: string) => `clip-v2:ingest-token:${projectId}`;
const dsnKeyEncContext = (projectId: string) => `clip-v3:dsn-public-key:${projectId}`;

export const SOURCEMAP_MAX_BYTES = 20 * 1024 * 1024;
const INLINE_JSON_MAX_BYTES = 131_072; // 128 KiB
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

type EventDeletionRow = {
  r2_event_key: string | null;
  r2_minidump_key: string | null;
  r2_event_bytes?: number | null;
  r2_minidump_bytes?: number | null;
  attachments_json: string | null;
};

export function collectEventR2DeletionEntries(
  rows: readonly EventDeletionRow[],
): Array<{ bucket: BudgetR2Bucket; r2Key: string; sizeBytes?: number }> {
  const entries: Array<{ bucket: BudgetR2Bucket; r2Key: string; sizeBytes?: number }> = [];
  for (const row of rows) {
    if (row.r2_event_key) {
      entries.push({
        bucket: "events",
        r2Key: row.r2_event_key,
        sizeBytes: Math.max(0, Number(row.r2_event_bytes ?? 0)),
      });
    }
    if (row.r2_minidump_key) {
      entries.push({
        bucket: "ingest_raw",
        r2Key: row.r2_minidump_key,
        sizeBytes: Math.max(0, Number(row.r2_minidump_bytes ?? 0)),
      });
    }
    const attachments = parseJsonSafe<EventAttachmentMeta[]>(row.attachments_json, []);
    for (const att of attachments) {
      if (att.r2Key) {
        entries.push({
          bucket: "events",
          r2Key: att.r2Key,
          sizeBytes: typeof att.sizeBytes === "number" ? att.sizeBytes : 0,
        });
      }
    }
  }
  return entries;
}

type StoreEnv = Pick<
  ClipEnv,
  | "DB"
  | "TOKEN_ENCRYPTION_KEY"
  | "APP_ORIGIN"
  | "ACCOUNT_ORIGIN"
  | "AI"
  | "AI_EXPLAIN_ENABLED"
  | "AI_EXPLAIN_MODEL"
  | "AI_EXPLAIN_DAILY_LIMIT"
  | "AI_EXPLAIN_DAILY_NEURON_LIMIT"
  | "CLIP_DAILY_QUEUE_LIMIT"
  | "CLIP_PROJECT_DAILY_QUEUE_LIMIT"
  | "CLIP_DAILY_R2_PUT_LIMIT"
  | "CLIP_DAILY_STORED_EVENT_LIMIT"
  | "CLIP_DAILY_CONTAINER_GIB_S_LIMIT"
  | "CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT"
  | "CLIP_MAX_SYMBOLS_BYTES"
  | "CLIP_PROJECT_SYMBOLS_MAX_BYTES"
  | "CLIP_MAX_EVENTS_BYTES"
  | "CLIP_MAX_RAW_BYTES"
  | "CLIP_DAILY_FEEDBACK_LIMIT"
  | "CLIP_PROJECT_DAILY_FEEDBACK_LIMIT"
  | "CLIP_INGEST_RAW"
  | "CLIP_EVENTS"
  | "CLIP_SYMBOLS"
  | "CLIP_INGEST_QUEUE"
  | "CLIP_METRICS"
  | "SYMBOLICATOR"
  | "SYMBOLICATOR_URL"
>;

type IngestEnv = Omit<StoreEnv, "ACCOUNT_ORIGIN">;

type WaitUntilFn = (promise: Promise<unknown>) => void;

type ProjectSettingsRow = {
  project_id: string;
  circle_id: string;
  enabled: number;
  retain_raw_minidump?: number | null;
  use_public_symbols?: number | null;
  ai_explain_enabled?: number | null;
  spike_threshold_per_min?: number | null;
  ingest_token_enc: string;
  ingest_token_digest: string;
  ingest_token_hint: string;
  token_rotated_at: number;
  created_at: number;
  updated_at: number;
};

type ProjectKeyRow = {
  id: string;
  project_id: string;
  circle_id: string;
  label: string;
  public_key_enc: string;
  public_key_digest: string;
  public_key_hint: string;
  environment_default: string;
  enabled: number;
  created_at: number;
  updated_at: number;
  revoked_at: number | null;
};

type ReleaseRow = {
  id: string;
  project_id: string;
  circle_id: string;
  version: string;
  environment: string;
  logset_entry_id?: string | null;
  logset_url?: string | null;
  logset_title?: string | null;
  sessions_total: number;
  sessions_crashed: number;
  sessions_errored: number;
  sessions_abnormal: number;
  first_seen_at: number;
  last_seen_at: number;
};

type IssueRow = {
  id: string;
  circle_id: string;
  project_id: string;
  engine: EngineId;
  status: IssueStatus;
  error_name: string;
  message: string;
  title: string;
  plain_title: string | null;
  plain_summary: string | null;
  ai_explained_at: number | null;
  ai_summary_source: IssueSummarySource | null;
  culprit: string;
  sample_frames_json: string;
  sample_context_json: string;
  occurrence_count: number;
  event_count: number;
  affected_users_count: number;
  first_version: string;
  latest_version: string;
  first_seen_at: number;
  last_seen_at: number;
  resolved_at: number | null;
  note: string;
  grouping_version: number | null;
  crash_category: CrashCategory | null;
  level: EventLevel | null;
  handled: number | null;
  environment: string | null;
  resolved_in_release: string | null;
  regressed_at: number | null;
  symbolication_status: SymbolicationStatus | null;
  missing_debug_ids_json: string | null;
};

const ISSUE_SELECT_COLUMNS = `id, circle_id, project_id, engine, status, error_name, message, title,
  plain_title, plain_summary, ai_explained_at, ai_summary_source,
  culprit, sample_frames_json, sample_context_json, occurrence_count, event_count, affected_users_count,
  first_version, latest_version, first_seen_at, last_seen_at, resolved_at, note,
  grouping_version, crash_category, level, handled, environment,
  resolved_in_release, regressed_at, symbolication_status, missing_debug_ids_json`;

type EventRow = {
  id: string;
  issue_id: string;
  engine: EngineId;
  engine_version: string;
  error_name: string;
  message: string;
  stack: string;
  frames_json: string;
  game_version: string;
  platform: string;
  user_agent: string;
  engine_context_json: string;
  breadcrumbs_json: string;
  occurrences: number;
  occurred_at: number;
  received_at: number;
  environment: string | null;
  os_name: string | null;
  os_version: string | null;
  gpu_name: string | null;
  crash_category: CrashCategory | null;
  level: EventLevel | null;
  handled: number | null;
  has_minidump: number | null;
  has_attachments: number | null;
  symbolication_status: SymbolicationStatus | null;
  r2_event_key: string | null;
  r2_minidump_key: string | null;
  attachments_json: string | null;
  tags_json?: string | null;
  custom_contexts_json?: string | null;
};

const EVENT_SELECT_COLUMNS = `id, issue_id, engine, engine_version, error_name, message, stack, frames_json,
  game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
  occurrences, occurred_at, received_at,
  environment, os_name, os_version, gpu_name, crash_category, level, handled,
  has_minidump, has_attachments, symbolication_status, r2_event_key, r2_minidump_key, attachments_json,
  tags_json, custom_contexts_json`;

type FeedbackRow = {
  id: string;
  circle_id: string;
  project_id: string;
  external_id: string;
  associated_event_id: string | null;
  message: string;
  contact_name: string;
  contact_email: string;
  game_version: string;
  environment: string;
  engine: EngineId;
  contexts_json: string;
  tags_json: string;
  status: IssueStatus;
  note: string;
  occurred_at: number;
  received_at: number;
  created_at: number;
  updated_at: number;
};

const FEEDBACK_SELECT_COLUMNS = `id, circle_id, project_id, external_id, associated_event_id,
  message, contact_name, contact_email, game_version, environment, engine,
  contexts_json, tags_json, status, note, occurred_at, received_at, created_at, updated_at`;

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapIssue(row: IssueRow): IssueSummary {
  const sampleContext = parseJsonSafe<EngineContext>(row.sample_context_json, {});
  const storedPlainTitle = row.plain_title?.trim() || "";
  const storedPlainSummary = row.plain_summary?.trim() || "";
  const fallbackPlain = (!storedPlainTitle || !storedPlainSummary)
    ? buildPlainIssuePresentation({
        engine: row.engine,
        errorName: row.error_name,
        message: row.message,
        context: sampleContext,
        frames: parseJsonSafe<StackFrame[]>(row.sample_frames_json, []),
      })
    : null;

  return {
    id: row.id,
    circleId: row.circle_id,
    projectId: row.project_id,
    engine: row.engine,
    status: row.status,
    errorName: row.error_name,
    message: row.message,
    title: row.title,
    plainTitle: storedPlainTitle || fallbackPlain!.plainTitle,
    plainSummary: storedPlainSummary || fallbackPlain!.plainSummary,
    aiExplainedAt: row.ai_explained_at ?? null,
    aiSummarySource: row.ai_summary_source === "ai" && storedPlainTitle && storedPlainSummary ? "ai" : "rule",
    culprit: row.culprit,
    occurrenceCount: row.occurrence_count,
    eventCount: row.event_count,
    affectedUsersCount: row.affected_users_count,
    firstVersion: row.first_version,
    latestVersion: row.latest_version,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    resolvedAt: row.resolved_at,
    note: row.note,
    sampleContext,
    groupingVersion: row.grouping_version ?? 2,
    crashCategory: row.crash_category ?? "managed_error",
    level: row.level ?? "error",
    handled: row.handled === 1,
    environment: row.environment || "production",
    resolvedInRelease: row.resolved_in_release ?? null,
    regressedAt: row.regressed_at ?? null,
    symbolicationStatus: row.symbolication_status ?? "not_needed",
    missingDebugIds: parseJsonSafe<string[]>(row.missing_debug_ids_json, []),
  };
}

function mapEvent(row: EventRow, fullEvent?: FullEventPayload | null): ErrorEventRecord {
  const attachments = parseJsonSafe<EventAttachmentMeta[]>(row.attachments_json, []);
  const rowTags = parseJsonSafe<Record<string, string>>(row.tags_json, {});
  const rowCustomContexts = parseJsonSafe<Record<string, unknown>>(row.custom_contexts_json, {});
  const tags = Object.keys(rowTags).length > 0 ? rowTags : (fullEvent?.tags ?? {});
  const customContexts = Object.keys(rowCustomContexts).length > 0
    ? rowCustomContexts
    : (fullEvent?.contexts ? extractCustomContexts(fullEvent.contexts) : {});
  return {
    id: row.id,
    issueId: row.issue_id,
    engine: row.engine,
    engineVersion: row.engine_version,
    errorName: row.error_name,
    message: row.message,
    stack: row.stack,
    frames: parseJsonSafe<StackFrame[]>(row.frames_json, []),
    gameVersion: row.game_version,
    platform: row.platform,
    userAgent: row.user_agent,
    context: parseJsonSafe<EngineContext>(row.engine_context_json, {}),
    breadcrumbs: parseJsonSafe<Breadcrumb[]>(row.breadcrumbs_json, []),
    occurrences: row.occurrences,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    environment: row.environment || "production",
    osName: row.os_name || "",
    osVersion: row.os_version || "",
    gpuName: row.gpu_name || "",
    crashCategory: row.crash_category ?? "managed_error",
    level: row.level ?? "error",
    handled: row.handled === 1,
    hasMinidump: row.has_minidump === 1,
    hasAttachments: row.has_attachments === 1 || attachments.length > 0,
    symbolicationStatus: row.symbolication_status ?? "not_needed",
    attachments,
    tags,
    customContexts,
    ...(fullEvent !== undefined ? { fullEvent } : {}),
  };
}

function mapFeedback(row: FeedbackRow): FeedbackReportSummary {
  return {
    id: row.id,
    circleId: row.circle_id,
    projectId: row.project_id,
    externalId: row.external_id,
    associatedEventId: row.associated_event_id ?? null,
    message: row.message,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    gameVersion: row.game_version,
    environment: row.environment || "production",
    engine: (ENGINES as readonly string[]).includes(row.engine) ? row.engine : "custom",
    contexts: parseJsonSafe<Record<string, unknown>>(row.contexts_json, {}),
    tags: parseJsonSafe<Record<string, string>>(row.tags_json, {}),
    status: row.status,
    note: row.note,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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

async function lookupToken(env: IngestEnv, projectId: string, token: string) {
  const digest = await hmacSha256(token, env.TOKEN_ENCRYPTION_KEY, TOKEN_DIGEST_CONTEXT);
  const settings = await env.DB.prepare(
    "SELECT project_id, circle_id, enabled FROM project_settings WHERE project_id = ? AND ingest_token_digest = ?",
  ).bind(projectId, digest).first<{ project_id: string; circle_id: string; enabled: number }>();
  if (settings && settings.enabled !== 1) {
    throw new ApiError(409, "INGEST_DISABLED", "この作品のエラー受付は現在停止しています。");
  }
  return settings ? { circleId: settings.circle_id, projectId: settings.project_id } : null;
}

type IngestSettings = {
  retain_raw_minidump: number | null;
  ai_explain_enabled: number | null;
  spike_threshold_per_min: number | null;
  last_symbol_uploaded_at: number | null;
};

const authenticatedSettings = new WeakMap<ProjectScope, IngestSettings>();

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


export async function recordReleaseSessionDelta(
  env: IngestEnv,
  scope: ProjectScope,
  delta: SessionReleaseDelta,
  at = now(),
  options: { skipMetrics?: boolean; scale?: number; waitUntil?: WaitUntilFn } = {},
): Promise<void> {
  const version = delta.version.trim().slice(0, 100);
  if (!version) return;
  const environment = (delta.environment || "production").trim().slice(0, 64) || "production";
  const scale = Math.max(1, Math.trunc(options.scale ?? 1));
  let totalDelta = delta.totalDelta * scale;
  let crashedDelta = delta.crashedDelta * scale;
  let erroredDelta = delta.erroredDelta * scale;
  let abnormalDelta = delta.abnormalDelta * scale;

  if (totalDelta === 0 && crashedDelta === 0 && erroredDelta === 0 && abnormalDelta === 0) {
    return;
  }

  if (delta.sid && delta.sid.trim()) {
    const sidRaw = `${scope.projectId}:${delta.sid.trim()}`;
    const sidHashFull = env.TOKEN_ENCRYPTION_KEY
      ? await hmacSha256(sidRaw, env.TOKEN_ENCRYPTION_KEY, SESSION_DEDUP_HASH_CONTEXT)
      : await sha256Hex(sidRaw);
    const sidHash = sidHashFull.slice(0, 32);
    const checks: Array<"init" | "crashed" | "abnormal" | "errored"> = [];
    if (totalDelta > 0) checks.push("init");
    if (crashedDelta > 0) checks.push("crashed");
    if (abnormalDelta > 0) checks.push("abnormal");
    if (erroredDelta > 0) checks.push("errored");

    if (checks.length > 0) {
      const expiresAt = at + SESSION_DEDUP_TTL_MS;
      try {
        const results = await env.DB.batch(
          checks.map((statusKey) =>
            env.DB.prepare(
              `INSERT INTO session_dedup (project_id, sid_hash, status, expires_at)
               VALUES (?1, ?2, ?3, ?4)
               ON CONFLICT(project_id, sid_hash, status) DO UPDATE SET
                 expires_at = excluded.expires_at
               WHERE session_dedup.expires_at <= ?5
               RETURNING status`,
            ).bind(scope.projectId, sidHash, statusKey, expiresAt, at),
          ),
        );
        for (let idx = 0; idx < checks.length; idx += 1) {
          const accepted = (results[idx]?.results?.length ?? 0) > 0;
          if (accepted) continue;
          const statusKey = checks[idx]!;
          if (statusKey === "init") totalDelta = 0;
          else if (statusKey === "crashed") crashedDelta = 0;
          else if (statusKey === "abnormal") abnormalDelta = 0;
          else if (statusKey === "errored") erroredDelta = 0;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("no such table: session_dedup")) {
          throw err;
        }
      }
      if (totalDelta === 0 && crashedDelta === 0 && erroredDelta === 0 && abnormalDelta === 0) {
        return;
      }
    }
  }

  await env.DB.prepare(
    `INSERT INTO releases (
      id, project_id, circle_id, version, environment,
      sessions_total, sessions_crashed, sessions_errored, sessions_abnormal,
      first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, version, environment) DO UPDATE SET
      sessions_total = sessions_total + excluded.sessions_total,
      sessions_crashed = sessions_crashed + excluded.sessions_crashed,
      sessions_errored = sessions_errored + excluded.sessions_errored,
      sessions_abnormal = sessions_abnormal + excluded.sessions_abnormal,
      last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
  ).bind(
    crypto.randomUUID(),
    scope.projectId,
    scope.circleId,
    version,
    environment,
    totalDelta,
    crashedDelta,
    erroredDelta,
    abnormalDelta,
    at,
    at,
  ).run();

  if (!options.skipMetrics && env.CLIP_METRICS) {
    const metric = recordMetric(env, scope, ["session", environment, version], [totalDelta, crashedDelta, erroredDelta, abnormalDelta]);
    if (options.waitUntil) options.waitUntil(metric);
    else await metric;
  }
}

async function recordMetric(env: IngestEnv, scope: ProjectScope, blobs: string[], doubles: number[]) {
  try {
    const allowed = await acquireIsolateLease(env.DB, {
      metric: "metrics_writes",
      limit: DEFAULT_DAILY_METRICS_LIMIT,
      blockSize: 500,
    });
    if (allowed) env.CLIP_METRICS?.writeDataPoint({ indexes: [scope.projectId], blobs, doubles });
  } catch {
  }
}

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function buildZeroFilledHourlyTrend(
  nowMs: number,
  rows: readonly { bucket_hour: number; occurrences: number; sampled_dropped: number }[],
  hours = 24,
): HourlyTrendPoint[] {
  const currentBucket = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const byHour = new Map<number, { occurrences: number; sampledDropped: number }>();
  for (const row of rows) {
    byHour.set(Number(row.bucket_hour), {
      occurrences: Number(row.occurrences ?? 0),
      sampledDropped: Number(row.sampled_dropped ?? 0),
    });
  }
  const out: HourlyTrendPoint[] = [];
  for (let i = hours - 1; i >= 0; i -= 1) {
    const bucketHour = currentBucket - i * HOUR_MS;
    const hit = byHour.get(bucketHour);
    out.push({
      bucketHour,
      occurrences: hit?.occurrences ?? 0,
      sampledDropped: hit?.sampledDropped ?? 0,
    });
  }
  return out;
}

export async function readProjectHourlyTrend(
  db: D1Database,
  projectId: string,
  hours = 24,
): Promise<HourlyTrendPoint[]> {
  const nowMs = now();
  const rows = await projectTrendStatement(db, projectId, nowMs, hours).all<TrendRow>();
  return buildZeroFilledHourlyTrend(nowMs, rows.results, hours);
}

type TrendRow = { bucket_hour: number; occurrences: number; sampled_dropped: number };

function projectTrendStatement(db: D1Database, projectId: string, nowMs: number, hours: number) {
  const sinceHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS - (hours - 1) * HOUR_MS;
  return db.prepare(
    `SELECT bucket_hour,
            SUM(occurrence_count) AS occurrences,
            SUM(sampled_dropped_count) AS sampled_dropped
     FROM issue_hourly_buckets
     WHERE project_id = ? AND bucket_hour >= ?
     GROUP BY bucket_hour
     ORDER BY bucket_hour ASC`,
  ).bind(projectId, sinceHour);
}

export function validateLogsetUrl(rawUrl: string, logsetPublicOrigin: string): string {
  const allowedOrigin = new URL(logsetPublicOrigin).origin;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new ApiError(422, "INVALID_LOGSET_URL", `logsetUrl は ${allowedOrigin}/ で始まる有効な URL を指定してください。`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError(422, "INVALID_LOGSET_URL", "logsetUrl は有効な URL 形式で指定してください。");
  }
  if (
    parsed.protocol !== "https:"
    || parsed.origin !== allowedOrigin
    || parsed.username !== ""
    || parsed.password !== ""
  ) {
    throw new ApiError(422, "INVALID_LOGSET_URL", `logsetUrl は ${allowedOrigin}/ 配下の URL のみ指定できます。`);
  }
  return parsed.toString();
}

export async function listReleaseHealth(
  db: D1Database,
  scope: ProjectScope,
  options: { environment?: string; limit?: number; hourlyTrend?: HourlyTrendPoint[] } = {},
): Promise<ReleaseHealthSummary[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const where = ["project_id = ?", "circle_id = ?"];
  const params: (string | number)[] = [scope.projectId, scope.circleId];
  if (options.environment?.trim()) {
    where.push("environment = ?");
    params.push(options.environment.trim());
  }
  const nowMs = now();
  const [rowsRes, issueCountsRes, trend] = await db.batch([
    db.prepare(
      `SELECT id, project_id, circle_id, version, environment,
              logset_entry_id, logset_url, logset_title,
              sessions_total, sessions_crashed, sessions_errored, sessions_abnormal,
              first_seen_at, last_seen_at
       FROM releases
       WHERE ${where.join(" AND ")}
       ORDER BY last_seen_at DESC
       LIMIT ?`,
    ).bind(...params, limit),
    db.prepare(
      `SELECT latest_version AS version,
              COALESCE(NULLIF(environment, ''), 'production') AS environment,
              SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_issues,
              SUM(CASE WHEN status = 'open' AND regressed_at IS NOT NULL THEN 1 ELSE 0 END) AS regressed_issues
       FROM error_issues
       WHERE project_id = ? AND circle_id = ? AND latest_version <> ''
       GROUP BY latest_version, COALESCE(NULLIF(environment, ''), 'production')`,
    ).bind(scope.projectId, scope.circleId),
    ...(options.hourlyTrend ? [] : [projectTrendStatement(db, scope.projectId, nowMs, 24)]),
  ]) as [
    D1Result<ReleaseRow>,
    D1Result<{ version: string; environment: string; open_issues: number; regressed_issues: number }>,
    D1Result<TrendRow>?,
  ];
  const hourlyTrend = options.hourlyTrend ?? buildZeroFilledHourlyTrend(nowMs, trend?.results ?? [], 24);

  const countsByKey = new Map(issueCountsRes.results.map(row => [`${row.version}\u0000${row.environment}`, row]));
  return rowsRes.results.map(row =>
    releaseSummary(row, countsByKey.get(`${row.version}\u0000${row.environment || "production"}`), hourlyTrend)
  );
}

function releaseSummary(
  row: ReleaseRow,
  issueCounts: { open_issues: number | null; regressed_issues: number | null } | null | undefined,
  hourlyTrend: ReleaseHealthSummary["hourlyTrend"],
): ReleaseHealthSummary {
  const total = Math.max(0, Number(row.sessions_total ?? 0));
  const crashed = Math.max(0, Number(row.sessions_crashed ?? 0));
  const errored = Math.max(0, Number(row.sessions_errored ?? 0));
  const abnormal = Math.max(0, Number(row.sessions_abnormal ?? 0));
  const crashFreeRate = total > 0
    ? Math.round(Math.max(0, Math.min(100, ((total - crashed) / total) * 100)) * 100) / 100
    : 100;

  return {
    id: row.id,
    version: row.version,
    environment: row.environment,
    sessionsTotal: total,
    sessionsCrashed: crashed,
    sessionsErrored: errored,
    sessionsAbnormal: abnormal,
    crashFreeRate,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    logsetEntryId: row.logset_entry_id ?? null,
    logsetUrl: row.logset_url ?? null,
    logsetTitle: row.logset_title ?? null,
    openIssues: Number(issueCounts?.open_issues ?? 0),
    regressedIssues: Number(issueCounts?.regressed_issues ?? 0),
    hourlyTrend,
  };
}

export async function linkReleaseChangelog(
  db: D1Database,
  logsetPublicOrigin: string,
  scope: ProjectScope,
  input: {
    version: string;
    environment?: string;
    logsetEntryId?: string | null;
    logsetUrl: string;
    logsetTitle?: string | null;
  },
): Promise<ReleaseHealthSummary> {
  const version = input.version.replace(/[\r\n\u0000]+/gu, "").trim().slice(0, 100);
  if (!version) {
    throw new ApiError(422, "VALIDATION_ERROR", "バージョンを指定してください。");
  }
  const environment = (input.environment ?? "production").replace(/[\r\n\u0000]+/gu, "").trim().slice(0, 64) || "production";
  const logsetUrl = validateLogsetUrl(input.logsetUrl, logsetPublicOrigin);
  const logsetEntryId = input.logsetEntryId?.trim() || null;
  if (logsetEntryId && !UUID_RE.test(logsetEntryId)) {
    throw new ApiError(422, "VALIDATION_ERROR", "logsetEntryId は UUID 形式で指定してください。");
  }
  const logsetTitle = input.logsetTitle !== undefined && input.logsetTitle !== null
    ? scrubPiiText(input.logsetTitle).replace(/[\r\n\u0000]+/gu, " ").trim().slice(0, 200) || null
    : null;

  const at = now();
  await db.prepare(
    `INSERT INTO releases (
      id, project_id, circle_id, version, environment,
      logset_entry_id, logset_url, logset_title,
      sessions_total, sessions_crashed, sessions_errored, sessions_abnormal,
      first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?)
    ON CONFLICT(project_id, version, environment) DO UPDATE SET
      logset_entry_id = COALESCE(excluded.logset_entry_id, releases.logset_entry_id),
      logset_url = excluded.logset_url,
      logset_title = COALESCE(excluded.logset_title, releases.logset_title)`,
  ).bind(
    crypto.randomUUID(),
    scope.projectId,
    scope.circleId,
    version,
    environment,
    logsetEntryId,
    logsetUrl,
    logsetTitle,
    at,
    at,
  ).run();

  const [row, issueCounts, hourlyTrend] = await Promise.all([
    db.prepare(
      `SELECT id, project_id, circle_id, version, environment, logset_entry_id, logset_url, logset_title,
              sessions_total, sessions_crashed, sessions_errored, sessions_abnormal, first_seen_at, last_seen_at
       FROM releases
       WHERE project_id = ? AND circle_id = ? AND version = ? AND environment = ?`,
    ).bind(scope.projectId, scope.circleId, version, environment).first<ReleaseRow>(),
    db.prepare(
      `SELECT
         SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_issues,
         SUM(CASE WHEN regressed_at IS NOT NULL AND status = 'open' THEN 1 ELSE 0 END) AS regressed_issues
       FROM error_issues
       WHERE project_id = ? AND circle_id = ? AND latest_version = ? AND COALESCE(NULLIF(environment, ''), 'production') = ?`,
    ).bind(scope.projectId, scope.circleId, version, environment).first<{
      open_issues: number | null;
      regressed_issues: number | null;
    }>(),
    readProjectHourlyTrend(db, scope.projectId, 24),
  ]);

  if (!row) {
    throw new ApiError(500, "RELEASE_LINK_FAILED", "リリース情報の更新を確認できませんでした。");
  }
  return releaseSummary(row, issueCounts, hourlyTrend);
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

async function resolveProjectSourceMap(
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


export type IngestResult = Readonly<{
  issueId: string;
  eventId: string;
  externalId: string;
  acceptance: "stored" | "updated" | "duplicate" | "sampled_out";
}>;

async function storeNormalizedEvent(
  env: IngestEnv,
  scope: ProjectScope,
  event: NormalizedSentryEvent,
  options: {
    receivedAt?: number;
    minidumpBytes?: Uint8Array | null;
    attachments?: Array<{ filename: string; contentType: string; bytes: Uint8Array; sanitized: boolean }>;
    waitUntil?: WaitUntilFn;
  } = {},
): Promise<IngestResult> {
  const receivedAt = options.receivedAt ?? now();
  const occurredAt = event.occurredAt || receivedAt;
  const eventFacets = extractEventFacets(event);
  const upsertFacets = (issueId: string, occurrences = event.occurrences) =>
    buildUpsertIssueFacetStatements(env.DB, {
      projectId: scope.projectId, issueId, facets: eventFacets, occurrences, occurredAt,
    });

  const settingsRow = authenticatedSettings.get(scope) ?? await env.DB.prepare(
    "SELECT retain_raw_minidump, ai_explain_enabled, spike_threshold_per_min, last_symbol_uploaded_at FROM project_settings WHERE project_id = ?",
  ).bind(scope.projectId).first<IngestSettings>();
  const uploadedAt = settingsRow?.last_symbol_uploaded_at ?? null;
  let frames: StackFrame[] = [...event.frames];
  let stack = event.stack;
  let symbolicationStatus: SymbolicationStatus = event.symbolicationStatus;
  if (env.CLIP_SYMBOLS && uploadedAt !== 0 && frames.some((f) => /\.(?:m?js|cjs)$/iu.test(f.file.split("?", 1)[0] ?? ""))) {
    const sym = await symbolicateJsFrames(
      frames,
      (lookup) => resolveProjectSourceMap(env, scope.projectId, event.gameVersion, uploadedAt, lookup),
      event.debugIdByFilename,
    );
    if (sym.symbolizedCount > 0) {
      frames = sym.frames;
      stack = `${event.errorName}: ${event.message}\n${frames.map((f) => `    at ${f.fn || "<anonymous>"} (${f.file}${f.line !== null ? `:${f.line}${f.col !== null ? `:${f.col}` : ""}` : ""})`).join("\n")}`.slice(0, 16000);
      symbolicationStatus = "symbolized";
    }
  }

  const culprit = buildCulprit(event.engine, frames, event.context);
  const title = buildIssueTitle(event.errorName, event.message);
  const sample = { engine: event.engine, errorName: event.errorName, message: event.message, context: event.context, frames };
  const plain = buildPlainIssuePresentation(sample);

  const eventId = crypto.randomUUID();
  const hasIncomingMinidump = event.hasMinidump || Boolean(options.minidumpBytes && options.minidumpBytes.byteLength > 0);
  // Isolate pending minidumps with an event-unique placeholder fingerprint so they never
  // temporarily match or mutate existing open/resolved/ignored issues prior to symbolication.
  const fingerprint = hasIncomingMinidump && symbolicationStatus === "pending"
    ? await sha256Hex(`pending-minidump:${eventId}`)
    : await sha256Hex(buildFingerprintInputV3({
        ...sample,
        crashCategory: event.crashCategory,
        customFingerprint: event.customFingerprint,
      }));

  const reporterRaw = event.reporterId ?? `anon:${event.externalId}`;
  const reporterHash = await hmacSha256(
    `${scope.projectId}:${reporterRaw}`,
    env.TOKEN_ENCRYPTION_KEY,
    REPORTER_HASH_CONTEXT,
  );

  const windowMinute = Math.floor(receivedAt / MINUTE_MS);
  const bucketHour = Math.floor(occurredAt / HOUR_MS) * HOUR_MS;
  const findIssue = env.DB.prepare(
    `SELECT id, status, resolved_at, resolved_in_release, latest_version,
            symbolication_status, updated_at, occurrence_count, ai_summary_source
     FROM error_issues i WHERE ${fingerprintOwnerCondition}`,
  ).bind(scope.projectId, fingerprint);
  type IssueLookup = {
    id: string;
    status: IssueStatus;
    resolved_at: number | null;
    resolved_in_release: string | null;
    latest_version: string;
    symbolication_status: SymbolicationStatus | null;
    updated_at: number;
    occurrence_count: number;
    ai_summary_source: string | null;
  };
  function regression(issue: IssueLookup) {
    const isResolved = issue.status === "resolved";
    const afterResolve = issue.resolved_at === null || receivedAt >= issue.resolved_at;
    const differentRelease = !issue.resolved_in_release
      || !event.gameVersion
      || issue.resolved_in_release !== event.gameVersion;
    const regressed = isResolved && afterResolve && differentRelease;
    const nextStatus: IssueStatus = regressed ? "open" : issue.status;
    return { nextStatus, regressed };
  }
  type ExistingEvent = {
    id: string;
    issue_id: string;
    external_revision: number;
    occurrences: number;
  };
  const [events, issues, spikes] = await env.DB.batch<ExistingEvent | IssueLookup | { hit_count: number }>([
    env.DB.prepare(
      `SELECT id, issue_id, external_revision, occurrences
       FROM error_events WHERE project_id = ? AND external_id = ?`,
    ).bind(scope.projectId, event.externalId),
    findIssue,
    env.DB.prepare(
      `INSERT INTO issue_spike_windows (project_id, fingerprint, window_minute, hit_count)
       SELECT ?1, ?2, ?3, 1 WHERE NOT EXISTS (
         SELECT 1 FROM error_events WHERE project_id = ?1 AND external_id = ?4
       )
       ON CONFLICT(project_id, fingerprint, window_minute)
       DO UPDATE SET hit_count = hit_count + 1
       RETURNING hit_count`,
    ).bind(scope.projectId, fingerprint, windowMinute, event.externalId),
  ]);
  const existingEvent = events?.results[0];
  const existingIssueLookup = issues?.results[0];
  const spikeRow = spikes?.results[0];
  if (existingEvent && "issue_id" in existingEvent) {
    if (event.externalRevision <= existingEvent.external_revision) {
      return { issueId: existingEvent.issue_id, eventId: existingEvent.id, externalId: event.externalId, acceptance: "duplicate" };
    }
    const delta = Math.max(0, event.occurrences - existingEvent.occurrences);
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE error_events
         SET external_revision = ?, occurrences = ?, received_at = ?
         WHERE id = ? AND external_revision < ?`,
      ).bind(event.externalRevision, event.occurrences, receivedAt, existingEvent.id, event.externalRevision),
      env.DB.prepare(
        `UPDATE error_issues
         SET occurrence_count = occurrence_count + ?,
             last_seen_at = MAX(last_seen_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).bind(delta, occurredAt, receivedAt, existingEvent.issue_id),
      ...(delta > 0 ? upsertFacets(existingEvent.issue_id, delta) : []),
    ]);
    return { issueId: existingEvent.issue_id, eventId: existingEvent.id, externalId: event.externalId, acceptance: "updated" };
  }

  if (existingIssueLookup && !("status" in existingIssueLookup)) throw new Error("Invalid issue lookup");
  if (!spikeRow || !("hit_count" in spikeRow)) throw new Error("Missing spike count");
  const retainRawMinidump = (settingsRow?.retain_raw_minidump ?? 0) === 1;
  const aiExplainEnabled = (settingsRow?.ai_explain_enabled ?? 1) === 1;
  const spikeThreshold = Number(settingsRow?.spike_threshold_per_min ?? SPIKE_THRESHOLD_DEFAULT);
  const lastSymbolUploadedAt = Number(settingsRow?.last_symbol_uploaded_at ?? 0);
  const hitCount = spikeRow.hit_count;

  const countNewReporter = `affected_users_count + (NOT EXISTS (
    SELECT 1 FROM error_issue_reporters WHERE issue_id = error_issues.id AND reporter_hash = ?
  ))`;
  const insertReporter = (issueId: string) => env.DB.prepare(
    `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?)`,
  ).bind(issueId, reporterHash, occurredAt, occurredAt);
  const isSpikeSampledOut = hitCount > spikeThreshold && hitCount % 100 !== 0;
  if (isSpikeSampledOut && existingIssueLookup) {
    const { nextStatus, regressed } = regression(existingIssueLookup);

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE error_issues
         SET status = ?,
             resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE resolved_at END,
             regressed_at = CASE WHEN ? = 1 THEN ? ELSE regressed_at END,
             occurrence_count = occurrence_count + ?,
             affected_users_count = ${countNewReporter},
             latest_version = CASE WHEN ? <> '' THEN ? ELSE latest_version END,
             last_seen_at = MAX(last_seen_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).bind(
        nextStatus,
        nextStatus,
        regressed ? 1 : 0,
        regressed ? receivedAt : null,
        event.occurrences,
        reporterHash,
        event.gameVersion,
        event.gameVersion,
        occurredAt,
        receivedAt,
        existingIssueLookup.id,
      ),
      insertReporter(existingIssueLookup.id),
      env.DB.prepare(
        `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
           occurrence_count = occurrence_count + excluded.occurrence_count,
           sampled_dropped_count = sampled_dropped_count + excluded.sampled_dropped_count`,
      ).bind(scope.projectId, existingIssueLookup.id, bucketHour, event.occurrences, event.occurrences),
      ...upsertFacets(existingIssueLookup.id),
    ]);

    return {
      issueId: existingIssueLookup.id,
      eventId: "",
      externalId: event.externalId,
      acceptance: "sampled_out",
    };
  }

  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);
  const maxEventsBytes = parsePositiveIntEnv(env.CLIP_MAX_EVENTS_BYTES, DEFAULT_MAX_EVENTS_BYTES);
  const maxRawBytes = parsePositiveIntEnv(env.CLIP_MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);

  async function putObject(
    bucket: "events" | "ingest_raw", storage: R2Bucket, key: string,
    body: string | Uint8Array, contentType: string, filename?: string,
  ) {
    const allowed = await acquireIsolateLease(env.DB, { metric: "r2_puts", limit: r2PutLimit, blockSize: 100 });
    if (!allowed) return null;
    const size = typeof body === "string" ? new TextEncoder().encode(body).byteLength : body.byteLength;
    const limit = bucket === "events" ? maxEventsBytes : maxRawBytes;
    if (!await reserveR2Bytes(env.DB, bucket, size, limit)) return null;
    try {
      await storage.put(key, body, {
        httpMetadata: { contentType },
        customMetadata: { projectId: scope.projectId, eventId, ...(filename === undefined ? {} : { filename }) },
      });
      return size;
    } catch (error) {
      await releaseR2Bytes(env.DB, bucket, size).catch(() => undefined);
      throw error;
    }
  }

  let r2MinidumpKey: string | null = null;
  let r2MinidumpBytes = 0;
  if (retainRawMinidump && options.minidumpBytes?.byteLength && env.CLIP_INGEST_RAW) {
    const key = `minidumps/${scope.projectId}/${eventId}.dmp`;
    if (await putObject("ingest_raw", env.CLIP_INGEST_RAW, key, options.minidumpBytes, "application/octet-stream")) {
      r2MinidumpKey = key;
      r2MinidumpBytes = options.minidumpBytes.byteLength;
    }
  }

  const storedAttachments: EventAttachmentMeta[] = [];
  for (const { filename, contentType, bytes, sanitized } of options.attachments ?? []) {
    const r2Key = `attachments/${scope.projectId}/${eventId}/${filename}`;
    const mime = contentType || "application/octet-stream";
    if (env.CLIP_EVENTS && await putObject("events", env.CLIP_EVENTS, r2Key, bytes, mime, filename) === null) continue;
    storedAttachments.push({ filename, contentType: mime, sizeBytes: bytes.byteLength, r2Key, sanitized });
  }

  const hasMinidumpFlag = (hasIncomingMinidump || Boolean(r2MinidumpKey)) ? 1 : 0;
  const hasAttachmentsFlag = storedAttachments.length > 0 ? 1 : 0;
  const shouldStoreFullEventInR2 = storedAttachments.length > 0
    || hasMinidumpFlag === 1
    || event.threads.length > 0
    || event.debugMetaImages.length > 0
    || event.fullBreadcrumbs.length > event.breadcrumbs.length;

  let r2EventKey: string | null = null;
  let r2EventBytes = 0;
  if (env.CLIP_EVENTS && shouldStoreFullEventInR2) {
    const fullPayload: FullEventPayload = {
      threads: event.threads,
      tags: event.tags,
      contexts: event.contexts,
      debugMeta: event.debugMetaImages.length > 0 ? { images: event.debugMetaImages } : undefined,
      breadcrumbs: event.fullBreadcrumbs,
      attachments: storedAttachments,
    };
    const serializedFull = JSON.stringify(fullPayload);
    const key = `events/${scope.projectId}/${eventId}.json`;
    const size = await putObject("events", env.CLIP_EVENTS, key, serializedFull, "application/json; charset=utf-8");
    if (size !== null) {
      r2EventKey = key;
      r2EventBytes = size;
    }
  }

  const framesJson = JSON.stringify(frames);
  const contextJson = JSON.stringify(event.context);
  const breadcrumbsJson = JSON.stringify(event.breadcrumbs);
  const missingDebugIdsJson = JSON.stringify(event.missingDebugIds);
  const attachmentsJson = JSON.stringify(storedAttachments);
  const tagsJson = serializeBoundedJsonRecord(event.tags, MAX_EVENT_METADATA_JSON_BYTES);
  const customContextsJson = serializeBoundedJsonRecord(event.customContexts, MAX_EVENT_METADATA_JSON_BYTES);

  let issueRow = existingIssueLookup ?? null;

  let issueId: string;
  let createdNewIssue = false;
  let updateIssue: D1PreparedStatement | undefined;
  if (!issueRow) {
    issueId = crypto.randomUUID();
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO error_issues (
        id, circle_id, project_id, fingerprint, engine, status,
        error_name, message, title, plain_title, plain_summary, ai_explained_at, ai_summary_source, culprit,
        sample_stack, sample_frames_json, sample_context_json, sample_breadcrumbs_json,
        occurrence_count, event_count, affected_users_count,
        first_version, latest_version, first_seen_at, last_seen_at, resolved_at, note,
        grouping_version, crash_category, level, handled, environment,
        resolved_in_release, regressed_at, symbolication_status, missing_debug_ids_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, NULL, 'rule', ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, NULL, '', 3, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
    ).bind(
      issueId,
      scope.circleId,
      scope.projectId,
      fingerprint,
      event.engine,
      event.errorName,
      event.message,
      title,
      plain.plainTitle,
      plain.plainSummary,
      culprit,
      stack,
      framesJson,
      contextJson,
      breadcrumbsJson,
      event.occurrences,
      event.gameVersion,
      event.gameVersion,
      occurredAt,
      occurredAt,
      event.crashCategory,
      event.level,
      event.handled ? 1 : 0,
      event.environment,
      symbolicationStatus,
      missingDebugIdsJson,
      receivedAt,
      receivedAt,
    ).run();

    if ((inserted.meta.changes ?? 0) === 0) {
      issueRow = await findIssue.first<IssueLookup>();
      if (!issueRow) throw new ApiError(500, "ISSUE_UPSERT_FAILED", "エラーの保存に失敗しました。");
    } else {
      createdNewIssue = true;
    }
  }

  if (issueRow) {
    issueId = issueRow.id;
    const { nextStatus, regressed } = regression(issueRow);

    updateIssue = env.DB.prepare(
      `UPDATE error_issues
       SET status = ?,
           resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE resolved_at END,
           regressed_at = CASE WHEN ? = 1 THEN ? ELSE regressed_at END,
           plain_title = CASE WHEN ai_summary_source = 'ai' THEN plain_title ELSE ? END,
           plain_summary = CASE WHEN ai_summary_source = 'ai' THEN plain_summary ELSE ? END,
           ai_summary_source = CASE WHEN ai_summary_source = 'ai' THEN 'ai' ELSE 'rule' END,
           culprit = CASE WHEN ? <> '' THEN ? ELSE culprit END,
           sample_stack = CASE WHEN ? <> '' THEN ? ELSE sample_stack END,
           sample_frames_json = CASE WHEN ? <> '[]' THEN ? ELSE sample_frames_json END,
           sample_context_json = ?,
           sample_breadcrumbs_json = ?,
           occurrence_count = occurrence_count + ?,
           event_count = event_count + 1,
           affected_users_count = ${countNewReporter},
           latest_version = CASE WHEN ? <> '' THEN ? ELSE latest_version END,
           first_version = CASE WHEN first_version = '' THEN ? ELSE first_version END,
           first_seen_at = MIN(first_seen_at, ?),
           last_seen_at = MAX(last_seen_at, ?),
           crash_category = ?,
           level = ?,
           environment = ?,
           symbolication_status = CASE WHEN ? <> 'not_needed' THEN ? ELSE symbolication_status END,
           missing_debug_ids_json = CASE WHEN ? <> '[]' THEN ? ELSE missing_debug_ids_json END,
           updated_at = ?
       WHERE id = ? RETURNING event_count`,
    ).bind(
      nextStatus,
      nextStatus,
      regressed ? 1 : 0,
      receivedAt,
      plain.plainTitle,
      plain.plainSummary,
      culprit,
      culprit,
      stack,
      stack,
      framesJson,
      framesJson,
      contextJson,
      breadcrumbsJson,
      event.occurrences,
      reporterHash,
      event.gameVersion,
      event.gameVersion,
      event.gameVersion,
      occurredAt,
      occurredAt,
      event.crashCategory,
      event.level,
      event.environment,
      symbolicationStatus,
      symbolicationStatus,
      missingDebugIdsJson,
      missingDebugIdsJson,
      receivedAt,
      issueId,
    );
  }

  const [issueUpdate] = await env.DB.batch<{ event_count: number }>([
    updateIssue ?? env.DB.prepare(
      `UPDATE error_issues SET affected_users_count = ${countNewReporter} WHERE id = ?`,
    ).bind(reporterHash, issueId!),
    env.DB.prepare(
      `INSERT INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(issue_id, reporter_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at
       WHERE last_seen_at < excluded.last_seen_at`,
    ).bind(issueId!, reporterHash, occurredAt, occurredAt),
    env.DB.prepare(
      `INSERT INTO error_events (
        id, issue_id, circle_id, project_id, external_id, external_revision,
        engine, engine_version, error_name, message, stack, frames_json,
        game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
        occurrences, reporter_hash, occurred_at, received_at,
        environment, os_name, os_version, gpu_name, crash_category, level, handled,
        has_minidump, has_attachments, symbolication_status, r2_event_key, r2_minidump_key,
        r2_event_bytes, r2_minidump_bytes, attachments_json, tags_json, custom_contexts_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      eventId,
      issueId!,
      scope.circleId,
      scope.projectId,
      event.externalId,
      event.externalRevision,
      event.engine,
      event.engineVersion,
      event.errorName,
      event.message,
      stack,
      framesJson,
      event.gameVersion,
      event.platform,
      event.userAgent,
      contextJson,
      breadcrumbsJson,
      event.occurrences,
      reporterHash,
      occurredAt,
      receivedAt,
      event.environment,
      event.osName,
      event.osVersion,
      event.gpuName,
      event.crashCategory,
      event.level,
      event.handled ? 1 : 0,
      hasMinidumpFlag,
      hasAttachmentsFlag,
      symbolicationStatus,
      r2EventKey,
      r2MinidumpKey,
      r2EventBytes,
      r2MinidumpBytes,
      attachmentsJson,
      tagsJson,
      customContextsJson,
    ),
    env.DB.prepare(
      `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
         occurrence_count = occurrence_count + excluded.occurrence_count`,
    ).bind(scope.projectId, issueId!, bucketHour, event.occurrences),
    ...upsertFacets(issueId!),
  ]);

  const followUpStmts: D1PreparedStatement[] = [];
  if (!createdNewIssue && Number(issueUpdate?.results[0]?.event_count) > MAX_EVENTS_PER_ISSUE) {
    const overflowRows = (await env.DB.prepare(
      `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events
       WHERE issue_id = ?
       ORDER BY received_at DESC, id DESC
       LIMIT -1 OFFSET ?`,
    ).bind(issueId!, MAX_EVENTS_PER_ISSUE).all<EventDeletionRow & { id: string }>()).results;

    if (overflowRows.length > 0) {
      followUpStmts.push(
        ...enqueueR2DeletionStatements(env.DB, collectEventR2DeletionEntries(overflowRows), receivedAt),
      );
      for (let i = 0; i < overflowRows.length; i += 50) {
        const slice = overflowRows.slice(i, i + 50);
        const placeholders = slice.map(() => "?").join(", ");
        followUpStmts.push(
          env.DB.prepare(`DELETE FROM error_events WHERE id IN (${placeholders})`)
            .bind(...slice.map((row) => row.id)),
        );
      }
    }
  }

  for (let i = 0; i < followUpStmts.length; i += 50) {
    await env.DB.batch(followUpStmts.slice(i, i + 50));
  }

  let finalEngine = event.engine;
  let finalErrorName = event.errorName;
  let finalMessage = event.message;
  let finalCulprit = culprit;
  let finalFrames = frames;
  let finalCrashCategory = event.crashCategory;
  let finalSymbolicationStatus = symbolicationStatus;

  const skipContainerDueToCache = Boolean(
    hasMinidumpFlag !== 1
    && issueRow
    && issueRow.latest_version === event.gameVersion
    && (
      issueRow.symbolication_status === "symbolized"
      || (
        issueRow.symbolication_status === "missing_symbols"
        && lastSymbolUploadedAt <= Number(issueRow.updated_at ?? 0)
      )
    ),
  );

  let mergedIntoExisting = false;
  let mergedTargetAiDone = false;
  let mergedTargetPrevOccurrences: number | undefined;
  if (
    !skipContainerDueToCache
    && (hasMinidumpFlag === 1 || (symbolicationStatus === "pending" && event.debugMetaImages.length > 0))
    && (env.SYMBOLICATOR || env.SYMBOLICATOR_URL)
  ) {
    const symOutcome = await symbolicateEventWithContainer(env, scope, {
      issueId: issueId!,
      eventId,
      engine: event.engine,
      errorName: event.errorName,
      message: event.message,
      gameVersion: event.gameVersion,
      context: event.context,
      hasMinidump: hasMinidumpFlag === 1,
      r2MinidumpKey,
      r2EventKey,
      minidumpBytes: options.minidumpBytes,
    });
    if (symOutcome.resolvedIssueId) {
      issueId = symOutcome.resolvedIssueId;
    }
    mergedIntoExisting = symOutcome.mergedIntoExisting;
    mergedTargetAiDone = Boolean(symOutcome.mergedTargetAiDone);
    mergedTargetPrevOccurrences = symOutcome.mergedTargetPrevOccurrences;
    if (symOutcome.attempted) {
      finalSymbolicationStatus = symOutcome.symbolicationStatus;
      finalCrashCategory = symOutcome.crashCategory;
      finalEngine = symOutcome.engine;
      finalErrorName = symOutcome.errorName;
      finalMessage = symOutcome.message;
      if (symOutcome.culprit) finalCulprit = symOutcome.culprit;
      if (symOutcome.frames.length > 0) finalFrames = symOutcome.frames;
    }
  }

  if (env.CLIP_METRICS) {
    const metric = recordMetric(env, scope,
      ["event", finalEngine, finalCrashCategory, event.environment, event.gameVersion],
      [event.occurrences, 1],
    );
    if (options.waitUntil) options.waitUntil(metric);
    else await metric;
  }

  const effectiveCreatedNewIssue = createdNewIssue && !mergedIntoExisting;
  const prevOccurrenceCount = effectiveCreatedNewIssue
    ? 0
    : (mergedIntoExisting && mergedTargetPrevOccurrences !== undefined
      ? mergedTargetPrevOccurrences
      : Number(issueRow?.occurrence_count ?? 0));
  const newOccurrenceCount = prevOccurrenceCount + event.occurrences;
  const aiAlreadyExplained = mergedTargetAiDone || issueRow?.ai_summary_source === "ai";
  const shouldTriggerAi = !aiAlreadyExplained
    && (
      (effectiveCreatedNewIssue && hasMinidumpFlag === 1)
      || (!effectiveCreatedNewIssue && prevOccurrenceCount < 2 && newOccurrenceCount >= 2)
    );
  const readyForAiExplain = finalSymbolicationStatus !== "pending" && finalSymbolicationStatus !== "missing_symbols";
  if (aiExplainEnabled && shouldTriggerAi && readyForAiExplain && options.waitUntil) {
    options.waitUntil(
      enrichIssueWithWorkersAi(env, {
        issueId: issueId!,
        projectId: scope.projectId,
        engine: finalEngine,
        errorName: finalErrorName,
        message: finalMessage,
        culprit: finalCulprit,
        context: event.context,
        frames: finalFrames,
        breadcrumbs: event.breadcrumbs,
      }),
    );
  }

  return { issueId: issueId!, eventId, externalId: event.externalId, acceptance: "stored" };
}

export async function storeErrorEvent(
  env: IngestEnv,
  scope: ProjectScope,
  input: IngestEventInput,
  waitUntil?: WaitUntilFn,
): Promise<IngestResult> {
  const receivedAt = now();
  const occurredAt = input.occurredAt ?? receivedAt;
  const externalId = input.externalId ?? crypto.randomUUID().replaceAll("-", "");
  const errorName = scrubPiiText(input.error.name ?? "Error").replace(/[\r\n\u0000]/gu, " ").trim().slice(0, 200) || "Error";
  const message = scrubPiiText(input.error.message).trim().slice(0, 4000) || "Error";
  const stack = input.error.stack ? scrubPiiText(input.error.stack).slice(0, 16000) : "";
  const frames = parseStackFrames(stack, errorName, message);
  const context = sanitizeEngineContext(input.context);
  const breadcrumbs = sanitizeBreadcrumbs(input.breadcrumbs);
  const engineVersion = input.engineVersion ? scrubPiiText(input.engineVersion).slice(0, 100) : "";
  const gameVersion = input.gameVersion ? scrubPiiText(input.gameVersion).slice(0, 100) : "";
  const platform = input.environment?.platform ? scrubPiiText(input.environment.platform).slice(0, 100) : "";
  const userAgent = input.environment?.userAgent ? scrubPiiText(input.environment.userAgent).slice(0, 300) : "";
  const crashCategory = classifyCrashCategory({
    engine: input.engine,
    errorName,
    message,
    frames,
  });

  const normalized: NormalizedSentryEvent = {
    eventId: crypto.randomUUID(),
    externalId,
    externalRevision: input.externalRevision ?? 1,
    occurrences: input.occurrences ?? 1,
    engine: input.engine,
    engineVersion,
    gameVersion,
    environment: "production",
    level: "error",
    handled: false,
    errorName,
    message,
    stack,
    frames,
    threads: [],
    context,
    breadcrumbs,
    fullBreadcrumbs: breadcrumbs,
    tags: {},
    contexts: { [input.engine]: context },
    customContexts: {},
    debugMetaImages: [],
    debugIdByFilename: new Map(),
    missingDebugIds: [],
    symbolicationStatus: "not_needed",
    crashCategory,
    osName: platform,
    osVersion: "",
    gpuName: "",
    platform,
    userAgent,
    reporterId: input.reporterId,
    occurredAt,
    hasMinidump: false,
  };

  return storeNormalizedEvent(env, scope, normalized, { receivedAt, waitUntil });
}

export async function ingestPublicErrorEvent(
  env: IngestEnv,
  projectId: string,
  token: string,
  input: IngestEventInput,
  waitUntil?: WaitUntilFn,
): Promise<IngestResult> {
  if (!token.startsWith(TOKEN_PREFIX)) {
    throw new ApiError(401, "INVALID_INGEST_TOKEN", "送信専用トークンが無効です。");
  }
  const scope = await lookupToken(env, projectId, token);
  if (!scope) {
    throw new ApiError(401, "INVALID_INGEST_TOKEN", "送信専用トークンが正しくないか、再発行により無効になっています。");
  }
  return storeErrorEvent(env, scope, input, waitUntil);
}


export type SentryIngestOutcome = {
  id: string;
  queued: boolean;
  issueId?: string;
  eventId?: string;
  feedbackId?: string;
  acceptance?: "stored" | "updated" | "duplicate" | "sampled_out";
  sessionsRecorded?: number;
  feedbackRecorded?: number;
};

type FeedbackStoreResult = {
  feedbackId: string;
  externalId: string;
  acceptance: "stored" | "duplicate";
};

async function storeFeedbackReport(
  env: IngestEnv,
  scope: ProjectScope,
  feedback: NormalizedSentryFeedback,
  receivedAt: number,
): Promise<FeedbackStoreResult> {
  const findFeedback = () => env.DB.prepare(
    "SELECT id FROM feedback_reports WHERE project_id = ? AND external_id = ?",
  ).bind(scope.projectId, feedback.externalId).first<{ id: string }>();
  const duplicate = (feedbackId: string): FeedbackStoreResult => ({
    feedbackId, externalId: feedback.externalId, acceptance: "duplicate",
  });
  const existing = await findFeedback();
  if (existing) return duplicate(existing.id);

  const dailyFeedbackLimit = parsePositiveIntEnv(env.CLIP_DAILY_FEEDBACK_LIMIT, DEFAULT_DAILY_FEEDBACK_LIMIT);
  const projectFeedbackLimit = Math.min(
    dailyFeedbackLimit,
    parsePositiveIntEnv(env.CLIP_PROJECT_DAILY_FEEDBACK_LIMIT, DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT),
  );
  const projectMetric = `feedback_reports:${scope.projectId}`;
  const budget = { scope: "daily", units: 1, nowMs: receivedAt } as const;
  const release = (metric: string) => releaseExactBudget(env.DB, { ...budget, metric }).catch(() => undefined);
  const reserve = (metric: string, limit: number) => reserveExactBudget(env.DB, { ...budget, metric, limit });
  const rateLimited = () => new ApiError(
    429, "RATE_LIMITED", "フィードバックの受付上限に達しました。しばらくしてから再送してください。",
    { sentryRateLimits: "3600:feedback", retryAfter: "60" },
  );
  if (!await reserve(projectMetric, projectFeedbackLimit)) throw rateLimited();
  if (!await reserve("feedback_reports", dailyFeedbackLimit)) {
    await release(projectMetric);
    throw rateLimited();
  }

  const contextsJson = serializeBoundedJsonRecord(feedback.contexts, MAX_EVENT_METADATA_JSON_BYTES);
  const tagsJson = serializeBoundedJsonRecord(feedback.tags, MAX_EVENT_METADATA_JSON_BYTES);
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO feedback_reports (
      id, circle_id, project_id, external_id, associated_event_id,
      message, contact_name, contact_email, game_version, environment, engine,
      contexts_json, tags_json, status, note, occurred_at, received_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?, ?, ?)`,
  ).bind(
    feedback.feedbackId,
    scope.circleId,
    scope.projectId,
    feedback.externalId,
    feedback.associatedEventId,
    feedback.message,
    feedback.contactName,
    feedback.contactEmail,
    feedback.gameVersion,
    feedback.environment,
    feedback.engine,
    contextsJson,
    tagsJson,
    feedback.occurredAt,
    receivedAt,
    receivedAt,
    receivedAt,
  ).run();

  if ((inserted.meta.changes ?? 0) === 0) {
    await Promise.all([release(projectMetric), release("feedback_reports")]);
    const raced = await findFeedback();
    return duplicate(raced?.id ?? feedback.feedbackId);
  }

  return {
    feedbackId: feedback.feedbackId,
    externalId: feedback.externalId,
    acceptance: "stored",
  };
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function makeUniqueAttachmentFilename(baseName: string, used: Set<string>): string {
  if (!used.has(baseName)) {
    used.add(baseName);
    return baseName;
  }
  const dotIdx = baseName.lastIndexOf(".");
  const hasExt = dotIdx > 0 && dotIdx < baseName.length - 1;
  const stem = hasExt ? baseName.slice(0, dotIdx) : baseName;
  const ext = hasExt ? baseName.slice(dotIdx) : "";
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tag = `-${suffix}`;
    const candidate = `${stem.slice(0, Math.max(1, 120 - ext.length - tag.length))}${tag}${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `${crypto.randomUUID().slice(0, 8)}${ext}`;
  used.add(fallback);
  return fallback;
}

async function recordSessions(
  env: IngestEnv,
  scope: ProjectScope,
  sessions: SessionReleaseDelta[],
  receivedAt: number,
  options: Parameters<typeof recordReleaseSessionDelta>[4],
) {
  for (let i = 0; i < sessions.length; i += 4) {
    await Promise.all(sessions.slice(i, i + 4).map(delta =>
      recordReleaseSessionDelta(env, scope, delta, receivedAt, options),
    ));
  }
}

export async function processSentryEnvelopeBytes(
  env: IngestEnv,
  scope: ProjectScope,
  bytes: Uint8Array,
  meta: { receivedAt?: number; fallbackUserAgent?: string; waitUntil?: WaitUntilFn; parsedEnvelope?: ParsedSentryEnvelope } = {},
): Promise<SentryIngestOutcome> {
  const receivedAt = meta.receivedAt ?? now();
  const parsed = meta.parsedEnvelope ?? parseSentryEnvelope(bytes);

  const eventPayloads: Array<Record<string, unknown>> = [];
  const feedbackPayloads: Array<Record<string, unknown>> = [];
  let minidumpBytes: Uint8Array | null = null;
  let unrealReport: ReturnType<typeof parseUnrealCrashReport> = null;
  const attachments: Array<{ filename: string; contentType: string; bytes: Uint8Array; sanitized: boolean }> = [];
  const usedFilenames = new Set<string>();
  let attachmentTotalBytes = 0;
  const sessions: SessionReleaseDelta[] = [];
  let feedbackRecorded = 0;

  for (const item of parsed.items) {
    const itemType = item.header.type.toLowerCase();
    if (itemType === "event" || itemType === "feedback") {
      if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", `${itemType} アイテムが 1MiB の上限を超えています。`);
      }
      const payloads = itemType === "event" ? eventPayloads : feedbackPayloads;
      if (payloads.length >= MAX_EVENTS_PER_ENVELOPE) continue;
      const json = parseJsonSafe<unknown>(utf8Decoder.decode(item.payload), null);
      if (json && typeof json === "object" && !Array.isArray(json)) payloads.push(json as Record<string, unknown>);
    } else if (itemType === "session" || itemType === "sessions") {
      const parse = itemType === "session" ? parseSentrySessionItem : parseSentrySessionsAggregateItem;
      const delta = parse(item.payload);
      if (delta) sessions.push(delta);
    } else if (itemType === "minidump" || item.header.attachment_type === "event.minidump") {
      if (item.payload.byteLength <= MINIDUMP_MAX_BYTES && isMinidumpBytes(item.payload)) {
        minidumpBytes = item.payload;
      }
    } else if (itemType === "unreal_report" || item.header.attachment_type === "event.unreal_report") {
      if (item.payload.byteLength > UNREAL_REPORT_MAX_BYTES) {
        throw new ApiError(413, "UNREAL_REPORT_TOO_LARGE", "unreal_report アイテムが 22MiB の上限を超えています。");
      }
      unrealReport = parseUnrealCrashReport(item.payload);
      if (unrealReport?.embeddedMinidump && !minidumpBytes) {
        minidumpBytes = unrealReport.embeddedMinidump;
      }
    } else if (itemType === "attachment") {
      if (item.payload.byteLength === 0 || item.payload.byteLength > ATTACHMENT_FILE_MAX_BYTES) continue;
      if (attachmentTotalBytes + item.payload.byteLength > ATTACHMENT_TOTAL_MAX_BYTES) continue;
      const baseFilename = sanitizeAttachmentFilename(item.header.filename, attachments.length + 1);
      const filename = makeUniqueAttachmentFilename(baseFilename, usedFilenames);
      const contentType = sanitizeMimeContentType(item.header.content_type);
      const scrubbed = scrubAttachmentPayload(item.payload, filename, contentType);
      attachmentTotalBytes += scrubbed.bytes.byteLength;
      attachments.push({
        filename,
        contentType,
        bytes: scrubbed.bytes,
        sanitized: scrubbed.sanitized,
      });
    }
  }

  await recordSessions(env, scope, sessions, receivedAt, { waitUntil: meta.waitUntil });
  const sessionsRecorded = sessions.length;
  let lastResult: IngestResult | null = null;
  if (eventPayloads.length > 0) {
    for (let idx = 0; idx < eventPayloads.length; idx += 1) {
      const rawEvent = eventPayloads[idx]!;
      const attachMinidump = idx === 0 ? minidumpBytes : null;
      const attachFiles = idx === 0 ? attachments : [];
      const normalized = normalizeSentryEventPayload(rawEvent, {
        envelopeHeader: parsed.header,
        fallbackUserAgent: meta.fallbackUserAgent,
        receivedAt,
        hasMinidump: Boolean(attachMinidump),
        inheritEnvelopeEventId: idx === 0,
      });
      lastResult = await storeNormalizedEvent(env, scope, normalized, {
        receivedAt,
        minidumpBytes: attachMinidump,
        attachments: attachFiles,
        waitUntil: meta.waitUntil,
      });
    }
  } else if (unrealReport || minidumpBytes) {
    const serverEventId = crypto.randomUUID();
    const frames = unrealReport ? parseStackFrames(unrealReport.callStack, "UnrealCrash", unrealReport.errorMessage) : [];
    const hasMinidump = Boolean(minidumpBytes);
    const synthesized: NormalizedSentryEvent = {
      eventId: serverEventId,
      externalId: normalizeSentryExternalId(parsed.header.event_id, serverEventId),
      externalRevision: 1,
      occurrences: 1,
      engine: unrealReport ? "unreal" : "custom",
      engineVersion: unrealReport?.engineVersion ?? "",
      gameVersion: unrealReport?.buildVersion ?? "",
      environment: "production",
      level: "fatal",
      handled: false,
      errorName: unrealReport ? "UnrealCrash" : "NativeCrash",
      message: unrealReport?.errorMessage ?? "Minidump crash report received (pending symbolication)",
      stack: unrealReport?.callStack ?? "",
      frames,
      threads: [],
      context: unrealReport ? sanitizeEngineContext({
        ...(unrealReport.engineVersion ? { engineVersion: unrealReport.engineVersion } : {}),
        ...(unrealReport.gpuBrand ? { gpu: unrealReport.gpuBrand } : {}),
      }) : {},
      breadcrumbs: [],
      fullBreadcrumbs: [],
      tags: {},
      contexts: unrealReport ? {
        unreal: { engineVersion: unrealReport.engineVersion, buildVersion: unrealReport.buildVersion },
        gpu: unrealReport.gpuBrand ? { name: unrealReport.gpuBrand } : {},
      } : {},
      customContexts: {},
      debugMetaImages: [],
      debugIdByFilename: new Map(),
      missingDebugIds: [],
      symbolicationStatus: minidumpBytes ? "pending" : "not_needed",
      crashCategory: unrealReport ? classifyCrashCategory({
        engine: "unreal",
        errorName: "UnrealCrash",
        message: unrealReport.errorMessage,
        frames,
        hasMinidump,
      }) : "native_crash",
      osName: unrealReport?.platformName ?? "",
      osVersion: "",
      gpuName: unrealReport?.gpuBrand ?? "",
      platform: unrealReport ? unrealReport.platformName || "Windows" : "",
      userAgent: meta.fallbackUserAgent ?? "",
      occurredAt: receivedAt,
      hasMinidump,
    };
    lastResult = await storeNormalizedEvent(env, scope, synthesized, {
      receivedAt,
      minidumpBytes,
      attachments,
      waitUntil: meta.waitUntil,
    });
  }

  let lastFeedbackResult: FeedbackStoreResult | null = null;
  for (let idx = 0; idx < feedbackPayloads.length; idx += 1) {
    const rawFeedback = feedbackPayloads[idx]!;
    const normalizedFeedback = normalizeSentryFeedbackPayload(rawFeedback, {
      envelopeHeader: parsed.header,
      receivedAt,
      inheritEnvelopeEventId: idx === 0,
    });
    if (!normalizedFeedback) continue;
    lastFeedbackResult = await storeFeedbackReport(env, scope, normalizedFeedback, receivedAt);
    feedbackRecorded += 1;
  }

  const responseId = lastResult?.externalId
    ?? lastFeedbackResult?.externalId
    ?? normalizeSentryExternalId(parsed.header.event_id, crypto.randomUUID());

  return {
    id: responseId,
    queued: false,
    ...(lastResult
      ? { issueId: lastResult.issueId, eventId: lastResult.eventId, acceptance: lastResult.acceptance }
      : lastFeedbackResult
        ? { feedbackId: lastFeedbackResult.feedbackId, acceptance: lastFeedbackResult.acceptance }
        : {}),
    sessionsRecorded,
    feedbackRecorded,
  };
}

export async function processSentryStoreBytes(
  env: IngestEnv,
  scope: ProjectScope,
  bytes: Uint8Array,
  meta: { receivedAt?: number; fallbackUserAgent?: string; waitUntil?: WaitUntilFn } = {},
): Promise<SentryIngestOutcome> {
  if (bytes.byteLength > EVENT_ITEM_MAX_BYTES) {
    throw new ApiError(413, "EVENT_TOO_LARGE", "イベントペイロードが 1MiB の上限を超えています。");
  }
  const receivedAt = meta.receivedAt ?? now();
  let rawJson: Record<string, unknown>;
  try {
    const parsed = JSON.parse(utf8Decoder.decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Body must be JSON object");
    }
    rawJson = parsed as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Sentry Store ペイロードの JSON が不正です。");
  }

  const normalized = normalizeSentryEventPayload(rawJson, {
    fallbackUserAgent: meta.fallbackUserAgent,
    receivedAt,
    hasMinidump: false,
  });
  const result = await storeNormalizedEvent(env, scope, normalized, {
    receivedAt,
    waitUntil: meta.waitUntil,
  });
  return {
    id: result.externalId,
    queued: false,
    issueId: result.issueId,
    eventId: result.eventId,
    acceptance: result.acceptance,
  };
}

export async function enqueueOrProcessSentryPayload(
  env: IngestEnv,
  scope: ProjectScope,
  kind: "sentry_envelope" | "sentry_store",
  bytes: Uint8Array,
  meta: {
    contentType: string;
    userAgent?: string;
    waitUntil?: WaitUntilFn;
    parsedEnvelope?: ParsedSentryEnvelope;
  },
): Promise<SentryIngestOutcome> {
  const receivedAt = now();
  if (env.DB && await isD1StorageThrottled(env.DB, receivedAt)) {
    throw new ApiError(
      429,
      "STORAGE_THROTTLED",
      "ストレージ保護のため新規エラー受付を一時的に制限しています。",
      { sentryRateLimits: "600:default", retryAfter: "60" },
    );
  }

  const storedEventLimit = parsePositiveIntEnv(env.CLIP_DAILY_STORED_EVENT_LIMIT, DEFAULT_DAILY_STORED_EVENT_LIMIT);
  const queueLimit = parsePositiveIntEnv(env.CLIP_DAILY_QUEUE_LIMIT, DEFAULT_DAILY_QUEUE_LIMIT);
  const projectQueueLimit = Math.min(
    queueLimit,
    parsePositiveIntEnv(env.CLIP_PROJECT_DAILY_QUEUE_LIMIT, DEFAULT_PROJECT_DAILY_QUEUE_LIMIT),
  );
  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);
  const maxRawBytes = parsePositiveIntEnv(env.CLIP_MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);

  let parsedEnvelope: ParsedSentryEnvelope | null = null;
  let hasEvent = false;
  let hasFeedback = false;
  let hasSession = false;
  let hasMinidump = false;
  let hasUnrealReport = false;
  let hasAttachment = false;

  if (kind === "sentry_envelope") {
    parsedEnvelope = meta.parsedEnvelope ?? parseSentryEnvelope(bytes);
    for (const item of parsedEnvelope.items) {
      const t = item.header.type.toLowerCase();
      if (t === "event" || t === "feedback") {
        if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
          throw new ApiError(413, "EVENT_TOO_LARGE", `${t} アイテムが 1MiB の上限を超えています。`);
        }
        if (t === "event") hasEvent = true;
        else hasFeedback = true;
      } else if (t === "session" || t === "sessions") {
        hasSession = true;
      } else if (t === "minidump" || item.header.attachment_type === "event.minidump") {
        hasMinidump = true;
      } else if (t === "unreal_report" || item.header.attachment_type === "event.unreal_report") {
        if (item.payload.byteLength > UNREAL_REPORT_MAX_BYTES) {
          throw new ApiError(413, "UNREAL_REPORT_TOO_LARGE", "unreal_report アイテムが 22MiB の上限を超えています。");
        }
        hasUnrealReport = true;
      } else if (t === "attachment") {
        hasAttachment = true;
      }
    }
  } else if (bytes.byteLength > EVENT_ITEM_MAX_BYTES) {
    throw new ApiError(413, "EVENT_TOO_LARGE", "イベントペイロードが 1MiB の上限を超えています。");
  }

  const onlyMetadata = !hasEvent && !hasMinidump && !hasUnrealReport && !hasAttachment;
  const isSessionOnly = onlyMetadata && hasSession && !hasFeedback;
  const isFeedbackOnly = onlyMetadata && hasFeedback && !hasSession && bytes.byteLength <= INLINE_JSON_MAX_BYTES;

  const storedEventLease = () => acquireIsolateLease(env.DB, {
    metric: "stored_events", limit: storedEventLimit, blockSize: 500, nowMs: receivedAt,
  });
  if (isSessionOnly && parsedEnvelope) {
    let sampleScale = 1;
    let skipMetrics = false;
    if (env.DB) {
      const leaseOk = await storedEventLease();
      if (!leaseOk) {
        skipMetrics = true;
        const overflowOk = await acquireIsolateLease(env.DB, {
          metric: "session_overflow",
          limit: Math.max(10_000, Math.floor(storedEventLimit / 10)),
          blockSize: 100,
          nowMs: receivedAt,
        });
        if (!overflowOk) {
          throw new ApiError(
            429,
            "RATE_LIMITED",
            "セッション受付上限に達しました。しばらくしてから再送してください。",
            { sentryRateLimits: "3600:session", retryAfter: "60" },
          );
        }
        if (Math.random() >= 0.1) {
          const responseId = normalizeSentryExternalId(parsedEnvelope.header.event_id, crypto.randomUUID());
          return { id: responseId, queued: false, sessionsRecorded: 0 };
        }
        sampleScale = 10;
      }
    }
    const sessions: SessionReleaseDelta[] = [];
    for (const item of parsedEnvelope.items) {
      const itemType = item.header.type.toLowerCase();
      if (itemType !== "session" && itemType !== "sessions") continue;
      const parse = itemType === "session" ? parseSentrySessionItem : parseSentrySessionsAggregateItem;
      const delta = parse(item.payload);
      if (delta) sessions.push(delta);
    }
    await recordSessions(env, scope, sessions, receivedAt, { skipMetrics, scale: sampleScale, waitUntil: meta.waitUntil });
    const sessionsRecorded = sessions.length;
    const responseId = normalizeSentryExternalId(parsedEnvelope.header.event_id, crypto.randomUUID());
    return { id: responseId, queued: false, sessionsRecorded };
  }

  const inlineMeta = { parsedEnvelope: parsedEnvelope ?? undefined, receivedAt, fallbackUserAgent: meta.userAgent, waitUntil: meta.waitUntil };
  if (isFeedbackOnly) return processSentryEnvelopeBytes(env, scope, bytes, inlineMeta);

  const isHeavyPayload = hasMinidump
    || hasUnrealReport
    || hasAttachment
    || bytes.byteLength > INLINE_JSON_MAX_BYTES;

  if (isHeavyPayload && env.CLIP_INGEST_RAW && env.CLIP_INGEST_QUEUE) {
    let reservedRawBytes = 0;
    if (env.DB) {
      const lease = (metric: string, limit: number, blockSize: number) =>
        acquireIsolateLease(env.DB, { metric, limit, blockSize, nowMs: receivedAt });
      const r2PutAllowed = await lease(`queue_msgs:${scope.projectId}`, projectQueueLimit, 25)
        && await lease("queue_msgs", queueLimit, 50)
        && await lease("r2_puts", r2PutLimit, 100);
      const rawSpaceOk = r2PutAllowed && await reserveR2Bytes(env.DB, "ingest_raw", bytes.byteLength, maxRawBytes);
      if (!rawSpaceOk) {
        throw new ApiError(
          429,
          "RATE_LIMITED",
          "クラッシュダンプ・添付ファイルの受付上限に達しました。しばらくしてから再送してください。",
          { sentryRateLimits: "1800:attachment, 600:error", retryAfter: "60" },
        );
      }
      reservedRawBytes = bytes.byteLength;
    }

    const envelopeId = crypto.randomUUID();
    const responseId = parsedEnvelope
      ? normalizeSentryExternalId(parsedEnvelope.header.event_id, envelopeId)
      : envelopeId.replaceAll("-", "");
    const rawKey = `raw/${scope.projectId}/${envelopeId}.bin`;
    let rawPutDone = false;
    try {
      await env.CLIP_INGEST_RAW.put(rawKey, bytes, {
        httpMetadata: { contentType: sanitizeMimeContentType(meta.contentType) },
        customMetadata: { projectId: scope.projectId, kind },
      });
      rawPutDone = true;
      const message: IngestQueueMessage = {
        kind,
        projectId: scope.projectId,
        circleId: scope.circleId,
        rawKey,
        eventId: envelopeId,
        receivedAt,
        contentType: meta.contentType,
        userAgent: meta.userAgent,
      };
      await env.CLIP_INGEST_QUEUE.send(message);
    } catch (err) {
      if (rawPutDone) {
        await env.CLIP_INGEST_RAW.delete(rawKey).catch(() => undefined);
      }
      if (reservedRawBytes > 0 && env.DB) {
        await releaseR2Bytes(env.DB, "ingest_raw", reservedRawBytes).catch(() => undefined);
      }
      throw err;
    }
    return { id: responseId, queued: true };
  }

  if (env.DB) {
    const storedAllowed = await storedEventLease();
    if (!storedAllowed) {
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "本日のエラー受付上限に達しました。しばらくしてから再送してください。",
        { sentryRateLimits: "600:default", retryAfter: "60" },
      );
    }
  }

  const process = kind === "sentry_envelope" ? processSentryEnvelopeBytes : processSentryStoreBytes;
  return process(env, scope, bytes, inlineMeta);
}

const QUEUE_MAX_RETRIES = 1; // Matches wrangler.jsonc queues.consumers[0].max_retries
const QUEUE_MAX_ATTEMPTS = QUEUE_MAX_RETRIES + 1;

async function deleteRawEnvelopes(bucket: R2Bucket, sizes: Map<string, number>) {
  const keys = [...sizes.keys()];
  if (!keys.length) return 0;
  try {
    await bucket.delete(keys.length === 1 ? keys[0]! : keys);
    return [...sizes.values()].reduce((sum, size) => sum + size, 0);
  } catch {
    return 0;
  }
}

export async function handleIngestQueueBatch(
  batch: MessageBatch<IngestQueueMessage>,
  env: ClipEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise);
  const sizes = new Map<string, number>();
  let discardedBytes = 0;
  const consume = async (message: Message<IngestQueueMessage>) => {
    const payload = message.body;
    let objSizeBytes = 0;
    try {
      if (sizes.has(payload?.rawKey) || !env.CLIP_INGEST_RAW) {
        message.ack();
        return;
      }
      const obj = await env.CLIP_INGEST_RAW.get(payload.rawKey);
      if (!obj) {
        message.ack();
        return;
      }
      objSizeBytes = typeof obj.size === "number" ? obj.size : 0;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (objSizeBytes === 0) objSizeBytes = bytes.byteLength;
      const scope: ProjectScope = { circleId: payload.circleId, projectId: payload.projectId };
      const process = payload.kind === "sentry_envelope" ? processSentryEnvelopeBytes : processSentryStoreBytes;
      await process(env, scope, bytes, {
        receivedAt: payload.receivedAt,
        fallbackUserAgent: payload.userAgent,
        waitUntil,
      });
      sizes.set(payload.rawKey, objSizeBytes);
      message.ack();
    } catch (err) {
      const permanent = err instanceof ApiError && err.status >= 400 && err.status < 500;
      const attempts = typeof message.attempts === "number" ? message.attempts : 1;
      const bucket = env.CLIP_INGEST_RAW;
      if (bucket && payload?.rawKey && (permanent || attempts >= QUEUE_MAX_ATTEMPTS)) {
        if (!objSizeBytes && typeof bucket.head === "function") {
          objSizeBytes = (await bucket.head(payload.rawKey).catch(() => null))?.size ?? 0;
        }
        const freed = await deleteRawEnvelopes(bucket, new Map([[payload.rawKey, objSizeBytes]]));
        discardedBytes += freed;
      }
      if (permanent) message.ack();
      else message.retry();
    }
  };
  const projects = new Map<string, Message<IngestQueueMessage>[]>();
  for (const message of batch.messages) {
    const key = message.body?.projectId;
    const messages = projects.get(key) ?? [];
    messages.push(message);
    projects.set(key, messages);
  }
  const pending = projects.values();
  async function drain() {
    for (const messages of pending) {
      for (const message of messages) await consume(message);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, projects.size) }, drain));
  const processedBytes = env.CLIP_INGEST_RAW ? await deleteRawEnvelopes(env.CLIP_INGEST_RAW, sizes) : 0;
  const bytes = processedBytes + discardedBytes;
  if (bytes > 0) await releaseR2Bytes(env.DB, "ingest_raw", bytes).catch(() => undefined);
}

function buildTestErrorSample(engine: EngineId, t: number): IngestEventInput {
  const sample = (
    engine: EngineId, engineVersion: string, sender: string,
    error: IngestEventInput["error"], context: IngestEventInput["context"], breadcrumbs: IngestEventInput["breadcrumbs"],
  ): IngestEventInput => ({
    engine, engineVersion, gameVersion: "1.0.0", error, context, breadcrumbs,
    environment: { platform: engine === "web" ? "Web" : "Windows", userAgent: `Clip Test Sender (${sender})` },
    reporterId: "00000000000000000000000000000001",
    occurredAt: t,
  });

  switch (engine) {
    case "tyrano":
      return sample("tyrano", "520", "TyranoScript",
        {
          name: "ReferenceError",
          message: "sampleFlag is not defined (Clip テスト送信)",
          stack: "ReferenceError: sampleFlag is not defined (Clip テスト送信)\n    at eval (data/scenario/chapter01.ks:42:5)\n    at Object.start (tyrano/libs/kag.tag.js:812:14)",
        },
        {
          scenario: "chapter01.ks",
          label: "opening",
          tagName: "eval",
          tagIndex: 18,
          line: 42,
        },
        [
          { t: t - 4000, category: "tag", message: "[jump] chapter01.ks *opening", data: { scenario: "first.ks", storage: "chapter01.ks" } },
          { t: t - 1500, category: "tag", message: "[bg] room_night.jpg", data: { scenario: "chapter01.ks" } },
          { t: t - 200, category: "tag", message: "[eval]", data: { scenario: "chapter01.ks" } },
        ],
      );
    case "unity":
      return sample("unity", "2022.3.40f1", "Unity",
        {
          name: "NullReferenceException",
          message: "Object reference not set to an instance of an object (Clip テスト送信)",
          stack: "PlayerController.TakeDamage () (at Assets/Scripts/PlayerController.cs:42)\nEnemyHitbox.OnTriggerEnter2D () (at Assets/Scripts/EnemyHitbox.cs:27)",
        },
        {
          scene: "Stage01_Forest",
          object: "Player",
          script: "Assets/Scripts/PlayerController.cs",
        },
        [
          { t: t - 4000, category: "scene", message: "LoadScene Stage01_Forest" },
          { t: t - 500, category: "combat", message: "EnemyHitbox triggered on Player" },
        ],
      );
    case "godot":
      return sample("godot", "4.3", "Godot",
        {
          name: "GDScriptError",
          message: "Invalid get index 'hp' (on base: 'null instance') (Clip テスト送信)",
          stack: "res://scripts/player.gd:42 - at function: _physics_process\nres://scenes/stage_01.gd:19 - at function: _on_enemy_hit",
        },
        {
          scene: "res://scenes/stage_01.tscn",
          node: "Player",
          script: "res://scripts/player.gd",
        },
        [
          { t: t - 3500, category: "scene", message: "change_scene_to_file res://scenes/stage_01.tscn" },
          { t: t - 400, category: "signal", message: "enemy_hit emitted" },
        ],
      );
    case "unreal":
      return sample("unreal", "5.4", "Unreal Engine",
        {
          name: "EnsureFailed",
          message: "Ensure condition failed: TargetActor != nullptr (Clip テスト送信)",
          stack: "AMyHeroCharacter::Interact() [Source/MyGame/MyHeroCharacter.cpp:88]\nAMyPlayerController::InputInteract() [Source/MyGame/MyPlayerController.cpp:134]",
        },
        {
          level: "L_ForestEntrance",
          object: "BP_Hero",
          script: "Source/MyGame/MyHeroCharacter.cpp",
        },
        [
          { t: t - 4200, category: "level", message: "OpenLevel L_ForestEntrance" },
          { t: t - 300, category: "input", message: "Interact pressed" },
        ],
      );
    case "web":
      return sample("web", "HTML5", "Web",
        {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'score') (Clip テスト送信)",
          stack: "TypeError: Cannot read properties of undefined (reading 'score') (Clip テスト送信)\n    at renderHud (src/ui/hud.ts:29:14)\n    at tick (src/game/loop.ts:61:5)",
        },
        {
          route: "/play/stage-1",
          script: "src/ui/hud.ts",
        },
        [
          { t: t - 3000, category: "navigation", message: "enter /play/stage-1" },
          { t: t - 250, category: "ui", message: "renderHud" },
        ],
      );
    case "custom":
      return sample("custom", "custom", "Custom",
        {
          name: "RuntimeError",
          message: "Unexpected state in battle loop (Clip テスト送信)",
          stack: "at update_battle (src/battle.py:64)",
        },
        {
          scene: "BattleLoop",
          script: "src/battle.py",
        },
        [
          { t: t - 1200, category: "state", message: "enter BattleLoop" },
        ],
      );
    default:
      return sample("rpgmaker", "1.8.1", "RPG Maker MZ",
        {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'hp') (Clip テスト送信)",
          stack: "TypeError: Cannot read properties of undefined (reading 'hp') (Clip テスト送信)\n    at Game_Interpreter.command355 (js/plugins/SampleBattle.js:84:19)\n    at Game_Interpreter.executeCommand (js/rmmz_objects.js:9124:22)",
        },
        {
          makerName: "MZ",
          scene: "Scene_Map",
          mapId: 7,
          mapName: "森の入口",
          eventId: 4,
          commonEventId: 0,
        },
        [
          { t: t - 5000, category: "scene", message: "goto Scene_Map", data: { scene: "Scene_Map" } },
          { t: t - 3000, category: "map", message: "Map 7 (森の入口)", data: { mapId: 7 } },
          { t: t - 500, category: "event", message: "Event 4", data: { eventId: 4 } },
        ],
      );
  }
}

export async function sendTestError(
  env: StoreEnv,
  scope: ProjectScope,
  engine: EngineId = "rpgmaker",
  waitUntil?: WaitUntilFn,
): Promise<IngestResult> {
  const settings = await ensureProjectSettings(env, scope);
  if (settings.enabled !== 1) {
    throw new ApiError(409, "INGEST_DISABLED", "エラー受付が停止中のためテスト送信できません。受付を有効にしてから実行してください。");
  }
  const sample = buildTestErrorSample(engine, now());
  return storeErrorEvent(env, scope, sample, waitUntil);
}

export type ListIssuesOptions = Readonly<{
  status?: IssueStatus | "all";
  engine?: EngineId;
  environment?: string;
  crashCategory?: CrashCategory;
  version?: string;
  os?: string;
  gpu?: string;
  tag?: string;
  query?: string;
  sort?: IssueSort;
  limit?: number;
  offset?: number;
}>;

export type ListIssuesResult = Readonly<{
  items: readonly IssueSummary[];
  total: number;
  counts: Readonly<Record<IssueStatus, number>>;
  engines: readonly EngineId[];
  environments: readonly string[];
  crashCategories: readonly CrashCategory[];
  versions: readonly string[];
  osList: readonly string[];
  gpuList: readonly string[];
  hasMore: boolean;
}>;

function escapeLikePattern(raw: string): string {
  return raw.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

type ListOptions = { status?: IssueStatus | "all"; environment?: string; query?: string; limit?: number; offset?: number };

function projectList(db: D1Database, scope: ProjectScope, table: "error_issues" | "feedback_reports", options: ListOptions) {
  const status = options.status ?? "open";
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);

  const where: string[] = ["circle_id = ?", "project_id = ?"];
  const params: (string | number)[] = [scope.circleId, scope.projectId];
  const equal = (column: string, value?: string) => {
    if (!value) return;
    where.push(`${column} = ?`);
    params.push(value);
  };
  function search(columns: string[]) {
    if (!options.query?.trim()) return;
    const pattern = `%${escapeLikePattern(options.query.trim())}%`;
    where.push(`(${columns.map(col => `${col} LIKE ? ESCAPE '\\'`).join(" OR ")})`);
    params.push(...columns.map(() => pattern));
  }
  function statements(orderBy: string) {
    const columns = table === "error_issues" ? ISSUE_SELECT_COLUMNS : FEEDBACK_SELECT_COLUMNS;
    const from = `FROM ${table} WHERE ${where.join(" AND ")}`;
    return [
      db.prepare(`SELECT ${columns} ${from} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...params, limit + 1, offset),
      db.prepare(`SELECT COUNT(*) AS total ${from}`).bind(...params),
      db.prepare(`SELECT status, COUNT(*) AS count FROM ${table}
        WHERE circle_id = ? AND project_id = ? GROUP BY status`).bind(scope.circleId, scope.projectId),
    ];
  }
  const distinct = (column: string) => db.prepare(
    `SELECT DISTINCT ${column} FROM ${table} WHERE circle_id = ? AND project_id = ?`,
  ).bind(scope.circleId, scope.projectId);

  return { where, params, status, equal, search, statements, distinct, limit };
}

function summarizePage<Row, Item>(
  limit: number, mapRow: (row: Row) => Item,
  rows: D1Result<unknown> | undefined, totalResult: D1Result<unknown> | undefined,
  countsResult: D1Result<unknown> | undefined, envsResult: D1Result<unknown> | undefined,
) {
  const rawRows = (rows?.results ?? []) as Row[];
  const items = rawRows.slice(0, limit).map(mapRow);
  const total = Number(((totalResult?.results ?? [])[0] as { total?: number } | undefined)?.total ?? 0);
  const counts: Record<IssueStatus, number> = { open: 0, resolved: 0, ignored: 0 };
  for (const row of (countsResult?.results ?? []) as Array<{ status: IssueStatus; count: number }>) {
    if (row.status in counts) counts[row.status] = Number(row.count);
  }
  const environments = ((envsResult?.results ?? []) as Array<{ environment: string | null }>)
    .map((row) => (row.environment || "production").trim())
    .filter(Boolean);
  return { items, total, counts, environments, hasMore: rawRows.length > limit };
}

export async function listIssues(
  db: D1Database,
  scope: ProjectScope,
  options: ListIssuesOptions = {},
): Promise<ListIssuesResult> {
  const sort = options.sort ?? "last_seen";
  const list = projectList(db, scope, "error_issues", options);
  const { where, params, status } = list;

  if (status !== "all") {
    where.push("status = ?");
    params.push(status);
  }
  list.equal("engine", options.engine);
  list.equal("environment", options.environment?.trim());
  list.equal("crash_category", options.crashCategory);
  if (options.version?.trim()) {
    const version = options.version.trim();
    where.push(
      `(latest_version = ? OR first_version = ? OR EXISTS (
        SELECT 1 FROM issue_facets f
        WHERE f.project_id = error_issues.project_id
          AND f.issue_id = error_issues.id
          AND f.facet_type = 'version'
          AND f.facet_value = ?
      ))`,
    );
    params.push(version, version, version);
  }
  for (const facet of ["os", "gpu"] as const) {
    const value = options[facet]?.trim();
    if (!value) continue;
    where.push(
      `EXISTS (
        SELECT 1 FROM issue_facets f
        WHERE f.project_id = error_issues.project_id
          AND f.issue_id = error_issues.id
          AND f.facet_type = '${facet}'
          AND LOWER(f.facet_value) LIKE ? ESCAPE '\\'
      )`,
    );
    params.push(`%${escapeLikePattern(value.toLowerCase())}%`);
  }
  if (options.tag?.trim()) {
    const rawTag = options.tag.trim();
    const colonIdx = rawTag.indexOf(":");
    if (colonIdx > 0 && colonIdx < rawTag.length - 1) {
      const tagKey = rawTag.slice(0, colonIdx).trim();
      const tagVal = rawTag.slice(colonIdx + 1).trim();
      if (tagKey && tagVal) {
        where.push(
          `EXISTS (
            SELECT 1 FROM error_events e, json_each(e.tags_json) je
            WHERE e.issue_id = error_issues.id
              AND e.project_id = error_issues.project_id
              AND e.tags_json <> '{}'
              AND json_valid(e.tags_json)
              AND LOWER(je.key) = LOWER(?)
              AND LOWER(CAST(je.value AS TEXT)) = LOWER(?)
          )`,
        );
        params.push(tagKey, tagVal);
      }
    } else {
      const stripped = rawTag.replace(/^:+|:+$/gu, "").trim() || rawTag;
      const tagPattern = `%${escapeLikePattern(stripped.toLowerCase())}%`;
      where.push(
        `EXISTS (
          SELECT 1 FROM error_events e, json_each(e.tags_json) je
          WHERE e.issue_id = error_issues.id
            AND e.project_id = error_issues.project_id
            AND e.tags_json <> '{}'
            AND json_valid(e.tags_json)
            AND (
              LOWER(je.key) LIKE ? ESCAPE '\\'
              OR LOWER(CAST(je.value AS TEXT)) LIKE ? ESCAPE '\\'
            )
        )`,
      );
      params.push(tagPattern, tagPattern);
    }
  }
  list.search(["plain_title", "plain_summary", "title", "message", "culprit", "note"]);

  const orderBy = sort === "occurrences"
    ? "occurrence_count DESC, last_seen_at DESC, id DESC"
    : sort === "users"
      ? "affected_users_count DESC, last_seen_at DESC, id DESC"
      : sort === "first_seen"
        ? "first_seen_at DESC, id DESC"
        : "last_seen_at DESC, id DESC";

  const [rowsResult, totalResult, countsResult, enginesResult, envsResult, catsResult, facetsSummaryResult] = await db.batch([
    ...list.statements(orderBy),
    list.distinct("engine"),
    list.distinct("environment"),
    list.distinct("crash_category"),
    db.prepare(
      `SELECT facet_type, facet_value, SUM(occurrence_count) AS total_count
       FROM issue_facets
       WHERE project_id = ?
       GROUP BY facet_type, facet_value
       ORDER BY total_count DESC, facet_value ASC
       LIMIT 90`,
    ).bind(scope.projectId),
  ]);

  const { items, total, counts, environments, hasMore } = summarizePage(
    list.limit, mapIssue, rowsResult, totalResult, countsResult, envsResult,
  );
  const engines = ((enginesResult?.results ?? []) as Array<{ engine: string }>)
    .map((row) => row.engine)
    .filter((value): value is EngineId => (ENGINES as readonly string[]).includes(value));

  const crashCategories = ((catsResult?.results ?? []) as Array<{ crash_category: string | null }>)
    .map((row) => row.crash_category ?? "managed_error")
    .filter((value): value is CrashCategory => (CRASH_CATEGORIES as readonly string[]).includes(value));

  const versionsSet: string[] = [];
  const osSet: string[] = [];
  const gpuSet: string[] = [];
  for (const row of (facetsSummaryResult?.results ?? []) as Array<{
    facet_type: "os" | "version" | "gpu";
    facet_value: string;
  }>) {
    if (row.facet_type === "version" && versionsSet.length < 30) versionsSet.push(row.facet_value);
    else if (row.facet_type === "os" && osSet.length < 30) osSet.push(row.facet_value);
    else if (row.facet_type === "gpu" && gpuSet.length < 30) gpuSet.push(row.facet_value);
  }

  return {
    items,
    total,
    counts,
    engines,
    environments: [...new Set(environments)],
    crashCategories: [...new Set(crashCategories)],
    versions: versionsSet,
    osList: osSet,
    gpuList: gpuSet,
    hasMore,
  };
}

function issueBreakdownStatements(db: D1Database, issueId: string) {
  return [
    issueFacetsStatement(db, issueId),
    db.prepare(
      `SELECT COALESCE(NULLIF(platform, ''), 'unknown') AS value, SUM(occurrences) AS count
       FROM error_events WHERE issue_id = ? GROUP BY value ORDER BY count DESC LIMIT 10`,
    ).bind(issueId),
  ];
}

async function readIssueBreakdowns(
  db: D1Database,
  issueId: string,
  results?: D1Result[],
) {
  const [facetRows, platformRows] = results ?? await db.batch(issueBreakdownStatements(db, issueId));
  if (!facetRows || !platformRows) throw new Error("Incomplete issue breakdown");
  const facets = mapIssueFacets(facetRows.results as IssueFacetRow[]);
  const missing: [keyof typeof facets, string][] = [];
  if (!facets.version.length) missing.push(["version", "COALESCE(NULLIF(game_version, ''), 'unknown')"] as const);
  if (!facets.os.length) missing.push(["os", "COALESCE(NULLIF(TRIM(os_name || CASE WHEN os_version <> '' THEN ' ' || os_version ELSE '' END), ''), NULLIF(platform, ''), 'unknown')"] as const);
  if (!facets.gpu.length) missing.push(["gpu", "gpu_name"] as const);
  const entries = { ...facets };
  if (missing.length) {
    const fallback = await db.batch<BreakdownEntry>(missing.map(([type, column]) => db.prepare(
      `SELECT ${column} AS value, SUM(occurrences) AS count FROM error_events
       WHERE issue_id = ?${type === "gpu" ? " AND gpu_name <> ''" : ""}
       GROUP BY value ORDER BY count DESC LIMIT 10`,
    ).bind(issueId)));
    fallback.forEach(({ results }, index) => {
      const group = missing[index];
      if (group) entries[group[0]] = results;
    });
  }
  return {
    versions: entries.version,
    platforms: platformRows.results as BreakdownEntry[],
    osBreakdown: entries.os,
    gpuBreakdown: entries.gpu,
    facets,
  };
}

async function loadFullEventFromR2(bucket: R2Bucket | undefined, key: string | null): Promise<FullEventPayload | null> {
  if (!bucket || !key) return null;
  try {
    const obj = await bucket.get(key);
    if (!obj) return null;
    return JSON.parse(await obj.text()) as FullEventPayload;
  } catch {
    return null;
  }
}

function issueEventRows(db: D1Database, scope: ProjectScope, issueId: string, limit: number, offset?: number) {
  return db.prepare(
    `SELECT ${EVENT_SELECT_COLUMNS} FROM error_events
     WHERE issue_id = ? AND project_id = ?
     ORDER BY received_at DESC, id DESC LIMIT ?${offset === undefined ? "" : " OFFSET ?"}`,
  ).bind(issueId, scope.projectId, limit, ...(offset === undefined ? [] : [offset]));
}

export async function getIssueDetail(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  eventLimit = 10,
  eventsBucket?: R2Bucket,
  options?: { includeRawEvents?: boolean },
): Promise<IssueDetail> {
  const includeRawEvents = options?.includeRawEvents !== false;
  const clampedLimit = includeRawEvents ? Math.min(Math.max(eventLimit, 1), 50) : 0;
  const nowMs = now();
  const sinceHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
  const [issues, eventsRes, trend, dropped, ...groups] = await db.batch([
    db.prepare(
      `SELECT ${ISSUE_SELECT_COLUMNS}
       FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?`,
    ).bind(issueId, scope.circleId, scope.projectId),
    issueEventRows(db, scope, issueId, clampedLimit),
    db.prepare(
      `SELECT bucket_hour,
              occurrence_count AS occurrences,
              sampled_dropped_count AS sampled_dropped
       FROM issue_hourly_buckets
       WHERE issue_id = ? AND bucket_hour >= ?
       ORDER BY bucket_hour ASC`,
    ).bind(issueId, sinceHour),
    db.prepare(
      "SELECT COALESCE(SUM(sampled_dropped_count), 0) AS total_dropped FROM issue_hourly_buckets WHERE issue_id = ?",
    ).bind(issueId),
    ...issueBreakdownStatements(db, issueId),
  ]) as [D1Result<IssueRow>, D1Result<EventRow>, D1Result<TrendRow>, D1Result<{ total_dropped: number }>, ...D1Result[]];
  const row = issues.results[0];
  if (!row) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const breakdowns = await readIssueBreakdowns(db, issueId, groups);
  const hourlyStats = {
    hourlyTrend: buildZeroFilledHourlyTrend(nowMs, trend.results, 24),
    totalSampledDropped: Number(dropped.results[0]?.total_dropped ?? 0),
  };

  const issue = mapIssue(includeRawEvents ? row : { ...row, sample_context_json: "{}" });
  const rawEvents = includeRawEvents ? eventsRes.results : [];
  const latestFullEvent = rawEvents[0]?.r2_event_key
    ? await loadFullEventFromR2(eventsBucket, rawEvents[0].r2_event_key)
    : null;
  const events = rawEvents.map((ev, index) => mapEvent(ev, index === 0 ? latestFullEvent : undefined));
  const aiContext = formatIssueForAi(issue, events[0] ?? null, breakdowns.versions, breakdowns.platforms);

  return {
    issue,
    events,
    ...breakdowns,
    ...hourlyStats,
    aiContext,
  };
}

export async function listIssueEvents(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  limit = 20,
  offset = 0,
): Promise<{ items: ErrorEventRecord[]; hasMore: boolean }> {
  const clamped = Math.min(Math.max(limit, 1), 50);
  const [exists, events] = await db.batch([
    db.prepare("SELECT 1 FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?")
      .bind(issueId, scope.circleId, scope.projectId),
    issueEventRows(db, scope, issueId, clamped + 1, Math.max(offset, 0)),
  ]);
  if (!exists?.results.length || !events) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const rows = events.results as EventRow[];

  return {
    items: rows.slice(0, clamped).map((ev) => mapEvent(ev)),
    hasMore: rows.length > clamped,
  };
}

export async function getEventDetail(
  db: D1Database,
  scope: ProjectScope,
  eventId: string,
  eventsBucket?: R2Bucket,
): Promise<ErrorEventRecord> {
  const row = await db.prepare(
    `SELECT ${EVENT_SELECT_COLUMNS}
     FROM error_events
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(eventId, scope.circleId, scope.projectId).first<EventRow>();
  if (!row) throw new ApiError(404, "EVENT_NOT_FOUND", "エラーイベントが見つかりません。");
  const fullEvent = await loadFullEventFromR2(eventsBucket, row.r2_event_key);
  return mapEvent(row, fullEvent);
}

export const ATTACHMENT_PREVIEW_MAX_BYTES = 64 * 1024;
const FORENSICS_ATTACHMENT_TOTAL_MAX_BYTES = 16 * 1024;
const TEXT_ATTACHMENT_EXT_RE = /\.(?:log|txt|json|xml|ini|cfg|yaml|yml|csv|md|runtime-xml)$/iu;

export function isTextPreviewableAttachment(att: Pick<EventAttachmentMeta, "filename" | "contentType" | "sanitized">): boolean {
  if (att.sanitized) return true;
  const ct = (att.contentType || "").toLowerCase();
  if (ct.startsWith("text/") || ct === "application/json" || ct === "application/xml") return true;
  return TEXT_ATTACHMENT_EXT_RE.test(att.filename);
}

async function readHeadBytes(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: out, truncated };
}

async function readAttachment(
  env: StoreEnv, scope: ProjectScope, eventId: string, filename: string, mode: "preview" | "download",
) {
  const row = await env.DB.prepare(
    "SELECT attachments_json FROM error_events WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(eventId, scope.circleId, scope.projectId).first<{ attachments_json: string | null }>();
  if (!row) throw new ApiError(404, "EVENT_NOT_FOUND", "エラーイベントが見つかりません。");

  const attachments = parseJsonSafe<EventAttachmentMeta[]>(row.attachments_json, []);
  const target = attachments.find((att) => att.filename === filename);
  if (!target) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
  if (mode === "preview" && !isTextPreviewableAttachment(target)) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "テキスト形式の添付ファイルのみプレビューできます。バイナリファイルはダウンロードしてください。");
  }
  if (!env.CLIP_EVENTS) throw new ApiError(503, "ATTACHMENT_STORAGE_UNAVAILABLE", "添付ストレージが利用できません。");

  const obj = await env.CLIP_EVENTS.get(target.r2Key);
  if (!obj) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
  return { target, obj };
}

export async function getEventAttachmentPreview(
  env: StoreEnv,
  scope: ProjectScope,
  eventId: string,
  filename: string,
  maxBytes = ATTACHMENT_PREVIEW_MAX_BYTES,
): Promise<AttachmentPreviewResult> {
  const { target, obj } = await readAttachment(env, scope, eventId, filename, "preview");

  const clampedMax = Math.min(Math.max(maxBytes, 1024), ATTACHMENT_PREVIEW_MAX_BYTES);
  const { bytes, truncated } = await readHeadBytes(obj.body as ReadableStream<Uint8Array>, clampedMax);
  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const scrubbed = scrubPiiText(rawText).replace(/\u0000/gu, "");
  return {
    filename: target.filename,
    size: Number(target.sizeBytes),
    truncated: truncated || Number(target.sizeBytes) > clampedMax,
    content: scrubbed,
  };
}

export async function getCrashForensics(
  env: StoreEnv,
  scope: ProjectScope,
  input: { issueId: string; eventId?: string },
) {
  const detail = await getIssueDetail(env.DB, scope, input.issueId, 10, env.CLIP_EVENTS);
  let targetEvent: ErrorEventRecord | null = detail.events[0] ?? null;
  if (input.eventId) {
    const fetched = await getEventDetail(env.DB, scope, input.eventId, env.CLIP_EVENTS);
    if (fetched.issueId !== input.issueId) {
      throw new ApiError(404, "EVENT_NOT_FOUND", "指定されたイベントはこのエラーに属していません。");
    }
    targetEvent = fetched;
  }

  const attachmentExcerpts: AttachmentPreviewResult[] = [];
  if (targetEvent && targetEvent.attachments.length > 0 && env.CLIP_EVENTS) {
    let remainingBudget = FORENSICS_ATTACHMENT_TOTAL_MAX_BYTES;
    for (const att of targetEvent.attachments) {
      if (attachmentExcerpts.length >= 5 || remainingBudget < 1024) break;
      if (!isTextPreviewableAttachment(att)) continue;
      try {
        const preview = await getEventAttachmentPreview(env, scope, targetEvent.id, att.filename, remainingBudget);
        attachmentExcerpts.push(preview);
        remainingBudget -= Math.min(remainingBudget, new TextEncoder().encode(preview.content).byteLength);
      } catch {
      }
    }
  }

  const fullEvent = targetEvent?.fullEvent ?? null;
  const tags = targetEvent?.tags ?? fullEvent?.tags ?? {};
  const customContexts = targetEvent?.customContexts ?? {};
  const threads = fullEvent?.threads ?? [];
  const crashedThread = threads.find((t) => t.crashed) ?? threads[0] ?? null;
  const modules = (fullEvent?.modules && fullEvent.modules.length > 0)
    ? fullEvent.modules
    : (fullEvent?.debugMeta?.images ?? []).map((img) => ({
        debugId: typeof img.debug_id === "string" ? img.debug_id : "",
        debugFile: typeof img.debug_file === "string" ? img.debug_file : "",
        codeFile: typeof img.code_file === "string" ? img.code_file : "",
        arch: typeof img.arch === "string" ? img.arch : "",
        imageAddr: typeof img.image_addr === "string" ? img.image_addr : "",
        imageSize: typeof img.image_size === "number" ? img.image_size : 0,
        debugStatus: "",
      }));

  const excerptByName = new Map(attachmentExcerpts.map((ex) => [ex.filename, ex]));
  const attachments = (targetEvent?.attachments ?? []).map((att) => {
    const previewable = isTextPreviewableAttachment(att);
    const ex = excerptByName.get(att.filename) ?? null;
    return {
      filename: att.filename,
      contentType: att.contentType,
      size: att.sizeBytes,
      previewable,
      truncated: ex ? ex.truncated : false,
      textExcerpt: ex ? ex.content : null,
    };
  });

  const mdLines: string[] = [
    `# Clip Crash Forensics: ${detail.issue.plainTitle || detail.issue.title}`,
    "",
    UNTRUSTED_CLIENT_DATA_NOTE,
    "",
    `- **Issue ID**: \`${detail.issue.id}\``,
    `- **Status**: ${detail.issue.status}${detail.issue.regressedAt ? " (REGRESSED)" : ""}`,
    `- **Engine / Category**: ${detail.issue.engine} / ${detail.issue.crashCategory}`,
    `- **Symbolication**: ${detail.issue.symbolicationStatus}`,
    `- **Occurrences**: ${detail.issue.occurrenceCount} (affected users: ${detail.issue.affectedUsersCount}, spike sampled dropped: ${detail.totalSampledDropped})`,
    `- **Error**: \`${detail.issue.errorName}: ${detail.issue.message}\``,
  ];
  if (detail.issue.culprit) mdLines.push(`- **Culprit**: \`${detail.issue.culprit}\``);
  if (detail.issue.missingDebugIds.length > 0) {
    mdLines.push(`- **Missing Debug IDs**: ${detail.issue.missingDebugIds.map((id) => `\`${id}\``).join(", ")}`);
  }
  for (const [label, entries] of [["OS", detail.osBreakdown], ["GPU", detail.gpuBreakdown]] as const) {
    if (entries.length) mdLines.push(`- **${label} Breakdown**: ${entries.slice(0, 5).map(b => `${b.value} (${b.count})`).join(", ")}`);
  }
  if (crashedThread) {
    mdLines.push("", `## Crashed Thread (${crashedThread.name || crashedThread.id || "main"})`);
    if (crashedThread.registers && Object.keys(crashedThread.registers).length > 0) {
      mdLines.push(
        `Registers: ${Object.entries(crashedThread.registers).slice(0, 12).map(([k, v]) => `\`${k}=${v}\``).join(" ")}`,
      );
    }
    if (crashedThread.frames.length > 0) {
      const threadText = crashedThread.frames.slice(0, 20).map((f) => f.raw).join("\n");
      const fence = markdownCodeFence(threadText);
      mdLines.push(fence, threadText, fence);
    }
  } else if (targetEvent?.stack) {
    const stackExcerpt = targetEvent.stack.slice(0, 4000);
    const fence = markdownCodeFence(stackExcerpt);
    mdLines.push("", "## Stack Trace", fence, stackExcerpt, fence);
  }
  if (modules.length > 0) {
    mdLines.push(
      "",
      `## Loaded Modules (${modules.length})`,
      ...modules.slice(0, 20).map((m) => `- \`${m.codeFile || m.debugFile || "unknown"}\` (${m.debugId || "—"}) [${m.debugStatus || "—"}]`),
    );
  }
  if (targetEvent && targetEvent.breadcrumbs.length > 0) {
    mdLines.push(
      "",
      "## Recent Breadcrumbs",
      ...targetEvent.breadcrumbs.slice(-15).map((b) => `- [${b.category}] ${b.message}`),
    );
  }
  for (const [label, value] of [["Tags", tags], ["Custom Contexts", customContexts]] as const) {
    if (!Object.keys(value).length) continue;
    const json = JSON.stringify(value, null, 2);
    const fence = markdownCodeFence(json);
    mdLines.push("", `## ${label}`, `${fence}json`, json, fence);
  }
  if (attachmentExcerpts.length > 0) {
    mdLines.push("", "## Text Attachment Excerpts");
    for (const ex of attachmentExcerpts) {
      const excerpt = ex.content.slice(0, 4000);
      const fence = markdownCodeFence(excerpt);
      mdLines.push(`### ${ex.filename} (${ex.size} B${ex.truncated ? ", truncated" : ""})`, fence, excerpt, fence);
    }
  }

  return {
    issue: detail.issue,
    event: targetEvent,
    tags,
    customContexts,
    crashedThread,
    threads,
    modules,
    missingDebugIds: detail.issue.missingDebugIds,
    versions: detail.versions,
    platforms: detail.platforms,
    osBreakdown: detail.osBreakdown,
    gpuBreakdown: detail.gpuBreakdown,
    facets: detail.facets,
    hourlyTrend: detail.hourlyTrend,
    totalSampledDropped: detail.totalSampledDropped,
    breadcrumbs: fullEvent?.breadcrumbs ?? targetEvent?.breadcrumbs ?? [],
    attachments,
    attachmentExcerpts,
    markdown: mdLines.join("\n"),
  };
}

export async function getEventAttachment(
  env: StoreEnv,
  scope: ProjectScope,
  eventId: string,
  filename: string,
): Promise<{ body: ReadableStream | ArrayBuffer; contentType: string; filename: string; sanitized: boolean }> {
  const { target, obj } = await readAttachment(env, scope, eventId, filename, "download");
  return {
    body: obj.body,
    contentType: sanitizeMimeContentType(target.contentType),
    filename: target.filename,
    sanitized: Boolean(target.sanitized),
  };
}

async function scopedIssues(db: D1Database, scope: ProjectScope, issueIds: readonly string[]) {
  const ids = [...new Set(issueIds)];
  if (!ids.length || ids.length > 50) throw new ApiError(422, "VALIDATION_ERROR", "1〜50件のエラーを選択してください。");

  const { results } = await db.prepare(
    `SELECT ${ISSUE_SELECT_COLUMNS} FROM error_issues
     WHERE circle_id = ? AND project_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
  ).bind(scope.circleId, scope.projectId, ...ids).all<IssueRow>();
  const rows = new Map(results.map(row => [row.id, row]));
  return ids.flatMap(id => rows.get(id) ?? []);
}

export async function getIssuesByIds(db: D1Database, scope: ProjectScope, issueIds: readonly string[]) {
  return (await scopedIssues(db, scope, issueIds)).map(mapIssue);
}

function issueUpdateStatement(
  db: D1Database,
  scope: ProjectScope,
  existing: IssueRow,
  patch: { status?: IssueStatus; note?: string },
  at: number,
) {
  const nextStatus = patch.status ?? existing.status;
  const nextResolvedAt = nextStatus === "resolved"
    ? (existing.status === "resolved" ? existing.resolved_at ?? at : at)
    : null;
  const nextResolvedInRelease = nextStatus === "resolved"
    ? (existing.latest_version.trim() || existing.resolved_in_release || null)
    : (nextStatus === "ignored" ? null : existing.resolved_in_release);
  const nextRegressedAt = patch.status !== undefined && patch.status !== "open"
    ? null
    : existing.regressed_at;
  const nextNote = patch.note !== undefined ? patch.note.slice(0, 4000) : null;

  return db.prepare(
    `UPDATE error_issues
     SET status = ?, resolved_at = ?, resolved_in_release = ?, regressed_at = ?, note = COALESCE(?, note), updated_at = ?
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(
    nextStatus,
    nextResolvedAt,
    nextResolvedInRelease,
    nextRegressedAt,
    nextNote,
    at,
    existing.id,
    scope.circleId,
    scope.projectId,
  );
}

export async function mergeIssues(
  db: D1Database,
  scope: ProjectScope,
  { targetIssueId, sourceIssueIds }: { targetIssueId: string; sourceIssueIds: readonly string[] },
): Promise<{ targetIssue: IssueSummary; mergedIds: string[] }> {
  const mergedIds = [...new Set(sourceIssueIds)].filter(id => id !== targetIssueId);
  if (!mergedIds.length || mergedIds.length > 49) {
    throw new ApiError(422, "VALIDATION_ERROR", "統合先以外のエラーを1〜49件選択してください。");
  }

  const { projectId, circleId } = scope;
  const ids = [targetIssueId, ...mergedIds];
  const allIds = JSON.stringify(ids);
  const sources = JSON.stringify(mergedIds);
  const { results } = await db.prepare(
    `SELECT id, status, note, first_seen_at, last_seen_at, first_version, latest_version,
            occurrence_count, event_count, affected_users_count, updated_at
     FROM error_issues WHERE circle_id = ? AND project_id = ? AND id IN (SELECT value FROM json_each(?))`,
  ).bind(circleId, projectId, allIds).all<Pick<IssueRow,
    "id" | "status" | "note" | "first_seen_at" | "last_seen_at" | "first_version" | "latest_version" |
    "occurrence_count" | "event_count" | "affected_users_count"
  > & { updated_at: number }>();
  const byId = new Map(results.map(row => [row.id, row]));
  const rows = ids.map(id => {
    const row = byId.get(id);
    if (!row) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
    return row;
  });

  const [facets, overflow] = await Promise.all([
    db.prepare(
      `SELECT issue_id, facet_type, facet_value, occurrence_count, last_seen_at
       FROM issue_facets WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))`,
    ).bind(projectId, sources).all<IssueFacetRow & { issue_id: string }>(),
    db.prepare(
      `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))
       ORDER BY received_at DESC, id DESC LIMIT -1 OFFSET ?`,
    ).bind(projectId, allIds, MAX_EVENTS_PER_ISSUE).all<EventDeletionRow & { id: string }>(),
  ]);

  const at = now();
  const first = [...rows].sort((a, b) => a.first_seen_at - b.first_seen_at);
  const latest = [...rows].sort((a, b) => b.last_seen_at - a.last_seen_at);
  const status = rows.some(row => row.status === "open") ? "open" : rows[0]!.status;
  const note = [...new Set(rows.map(row => row.note.trim()).filter(Boolean))].join("\n\n").slice(0, 4000);
  const sum = (key: "occurrence_count" | "event_count" | "affected_users_count") =>
    rows.reduce((total, row) => total + row[key], 0);

  // Resolve both ends at their read revisions. A missing revision violates the alias NOT NULL
  // constraint and rolls back the batch instead of overwriting a concurrent ingest or merge.
  const revisions = JSON.stringify(rows.slice(1).map(row => ({ id: row.id, at: row.updated_at })));
  const statements = [
    db.prepare(
      `UPDATE issue_fingerprint_aliases SET target_issue_id = ?
       WHERE project_id = ? AND target_issue_id IN (SELECT value FROM json_each(?))`,
    ).bind(targetIssueId, projectId, sources),
    db.prepare(
      `INSERT OR REPLACE INTO issue_fingerprint_aliases(project_id, fingerprint, target_issue_id, created_at)
       SELECT ?, source.fingerprint, target.id, ?
       FROM json_each(?) requested
       LEFT JOIN error_issues source ON source.id = json_extract(requested.value, '$.id')
         AND source.updated_at = json_extract(requested.value, '$.at') AND source.circle_id = ? AND source.project_id = ?
       LEFT JOIN error_issues target ON target.id = ? AND target.updated_at = ? AND target.circle_id = ? AND target.project_id = ?`,
    ).bind(projectId, at, revisions, circleId, projectId, targetIssueId, rows[0]!.updated_at, circleId, projectId),
    db.prepare(
      `DELETE FROM issue_fingerprint_aliases WHERE project_id = ? AND fingerprint = (SELECT fingerprint FROM error_issues WHERE id = ?)`,
    ).bind(projectId, targetIssueId),
    db.prepare(
      `INSERT INTO error_issue_reporters(issue_id, reporter_hash, first_seen_at, last_seen_at)
       SELECT ?, reporter_hash, first_seen_at, last_seen_at FROM error_issue_reporters
       WHERE issue_id IN (SELECT value FROM json_each(?))
       ON CONFLICT(issue_id, reporter_hash) DO UPDATE SET
         first_seen_at = MIN(first_seen_at, excluded.first_seen_at),
         last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
    ).bind(targetIssueId, sources),
    db.prepare(
      `UPDATE error_issues SET occurrence_count = ?, event_count = ?,
         affected_users_count = COALESCE(NULLIF((SELECT COUNT(*) FROM error_issue_reporters WHERE issue_id = ?), 0), ?),
         first_seen_at = ?, first_version = ?, last_seen_at = ?, latest_version = ?,
         status = ?, resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE resolved_at END,
         regressed_at = CASE WHEN status = 'resolved' AND ? = 'open' THEN ? ELSE regressed_at END,
         note = ?, updated_at = ?
       WHERE id = ? AND project_id = ? AND circle_id = ?`,
    ).bind(
      sum("occurrence_count"), sum("event_count"), targetIssueId, sum("affected_users_count"),
      first[0]!.first_seen_at, first.find(row => row.first_version.trim())?.first_version ?? "",
      latest[0]!.last_seen_at, latest.find(row => row.latest_version.trim())?.latest_version ?? "",
      status, status, status, at, note, at, targetIssueId, projectId, circleId,
    ),
    db.prepare(
      `INSERT INTO issue_hourly_buckets(project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
       SELECT project_id, ?, bucket_hour, occurrence_count, sampled_dropped_count FROM issue_hourly_buckets
       WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))
       ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
         occurrence_count = occurrence_count + excluded.occurrence_count,
         sampled_dropped_count = sampled_dropped_count + excluded.sampled_dropped_count`,
    ).bind(targetIssueId, projectId, sources),
    ...mergedIds.flatMap(sourceIssueId => buildMergeIssueFacetStatements(db, {
      projectId, sourceIssueId, targetIssueId,
      sourceFacets: facets.results.filter(row => row.issue_id === sourceIssueId),
    })),
    db.prepare(
      `UPDATE error_events SET issue_id = ? WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))`,
    ).bind(targetIssueId, projectId, sources),
    ...enqueueR2DeletionStatements(db, collectEventR2DeletionEntries(overflow.results), at),
    db.prepare("DELETE FROM error_events WHERE issue_id = ? AND id IN (SELECT value FROM json_each(?))")
      .bind(targetIssueId, JSON.stringify(overflow.results.map(row => row.id))),
    db.prepare("DELETE FROM error_issue_reporters WHERE issue_id IN (SELECT value FROM json_each(?))").bind(sources),
    db.prepare("DELETE FROM issue_hourly_buckets WHERE issue_id IN (SELECT value FROM json_each(?))").bind(sources),
    db.prepare("DELETE FROM error_issues WHERE circle_id = ? AND project_id = ? AND id IN (SELECT value FROM json_each(?))")
      .bind(circleId, projectId, sources),
    db.prepare(`SELECT ${ISSUE_SELECT_COLUMNS} FROM error_issues WHERE id = ? AND project_id = ? AND circle_id = ?`)
      .bind(targetIssueId, projectId, circleId),
  ];
  const batch = await db.batch<IssueRow>(statements).catch((error: unknown) => {
    if (error instanceof Error && /NOT NULL constraint failed: issue_fingerprint_aliases\.(?:fingerprint|target_issue_id)\b/u.test(error.message)) {
      throw new ApiError(409, "CONFLICT", "別の更新と競合しました。画面を再読み込みしてもう一度お試しください。");
    }
    throw error;
  });
  const updated = batch.at(-1)?.results[0];
  if (!updated) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  return { targetIssue: mapIssue(updated), mergedIds };
}

export async function bulkUpdateIssues(
  db: D1Database,
  scope: ProjectScope,
  issueIds: readonly string[],
  patch: { status: IssueStatus },
) {
  const rows = await scopedIssues(db, scope, issueIds);
  const at = now();
  const results = rows.length ? await db.batch(rows.map(row => issueUpdateStatement(db, scope, row, patch, at))) : [];
  const updatedIds = rows.filter((_, index) => results[index]?.meta.changes).map(row => row.id);
  return { updatedIds, status: patch.status };
}

export async function updateIssue(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  patch: { status?: IssueStatus; note?: string },
): Promise<IssueSummary> {
  const [existing] = await scopedIssues(db, scope, [issueId]);
  if (!existing) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  await issueUpdateStatement(db, scope, existing, patch, now()).run();
  const [updated] = await getIssuesByIds(db, scope, [issueId]);
  if (!updated) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  return updated;
}

export async function deleteIssue(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
): Promise<{ deleted: true; issueId: string }> {
  const existing = await db.prepare(
    "SELECT id FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(issueId, scope.circleId, scope.projectId).first<{ id: string }>();
  if (!existing) {
    throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  }

  const eventRows = (await db.prepare(
    `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
     FROM error_events WHERE issue_id = ? AND project_id = ?`,
  ).bind(issueId, scope.projectId).all<EventDeletionRow>()).results;

  const stmts: D1PreparedStatement[] = [
    ...enqueueR2DeletionStatements(db, collectEventR2DeletionEntries(eventRows), now()),
    db.prepare("DELETE FROM issue_fingerprint_aliases WHERE target_issue_id = ? AND project_id = ?").bind(issueId, scope.projectId),
    db.prepare("DELETE FROM issue_facets WHERE issue_id = ? AND project_id = ?").bind(issueId, scope.projectId),
    db.prepare("DELETE FROM error_issue_reporters WHERE issue_id = ?").bind(issueId),
    db.prepare("DELETE FROM issue_hourly_buckets WHERE issue_id = ?").bind(issueId),
    db.prepare("DELETE FROM error_events WHERE issue_id = ? AND project_id = ?").bind(issueId, scope.projectId),
    db.prepare(
      "DELETE FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?",
    ).bind(issueId, scope.circleId, scope.projectId),
  ];
  await db.batch(stmts);
  return { deleted: true, issueId };
}

export async function exportIssuesForAi(
  db: D1Database,
  scope: ProjectScope,
  projectName: string,
  options: { status?: IssueStatus | "all"; engine?: EngineId; limit?: number; format?: "markdown" | "json" } = {},
): Promise<{ format: "markdown" | "json"; count: number; markdown?: string; issues: AiIssueContext[] }> {
  const format = options.format ?? "markdown";
  const listed = await listIssues(db, scope, {
    status: options.status ?? "open",
    engine: options.engine,
    sort: "occurrences",
    limit: Math.min(Math.max(options.limit ?? 20, 1), 50),
    offset: 0,
  });

  return buildIssuesReport(db, scope.projectId, projectName, listed.items, format);
}

export async function buildIssuesReport(
  db: D1Database,
  projectId: string,
  projectName: string,
  items: readonly IssueSummary[],
  format: "markdown" | "json",
): ReturnType<typeof exportIssuesForAi> {
  const contexts: AiIssueContext[] = [];
  for (const issue of items) {
    const [latestRes, breakdowns] = await Promise.all([
      db.prepare(
        `SELECT ${EVENT_SELECT_COLUMNS}
         FROM error_events WHERE issue_id = ? ORDER BY received_at DESC, id DESC LIMIT 1`,
      ).bind(issue.id).first<EventRow>(),
      readIssueBreakdowns(db, issue.id),
    ]);
    contexts.push(formatIssueForAi(issue, latestRes ? mapEvent(latestRes) : null, breakdowns.versions, breakdowns.platforms));
  }

  if (format === "json") {
    return { format: "json", count: contexts.length, issues: contexts };
  }
  return {
    format: "markdown",
    count: contexts.length,
    markdown: formatIssuesReportForAi(projectName, projectId, contexts),
    issues: contexts,
  };
}

export async function listFeedbackReports(
  db: D1Database,
  scope: ProjectScope,
  options: ListOptions = {},
): Promise<FeedbackListResponse> {
  const list = projectList(db, scope, "feedback_reports", options);
  list.equal("environment", options.environment?.trim());
  list.search(["message", "contact_name", "game_version", "tags_json", "contexts_json", "note"]);
  if (list.status !== "all") list.equal("status", list.status);
  const [rows, totalResult, countsResult, envsResult] = await db.batch([
    ...list.statements("received_at DESC, id DESC"),
    list.distinct("environment"),
  ]);
  const { items, total, counts, environments, hasMore } = summarizePage(
    list.limit, mapFeedback, rows, totalResult, countsResult, envsResult,
  );
  return {
    items,
    total,
    counts,
    environments: [...new Set(environments)],
    hasMore,
    securityNote: UNTRUSTED_FEEDBACK_DATA_NOTE,
  };
}

async function requireFeedback(db: D1Database, scope: ProjectScope, feedbackId: string) {
  const row = await db.prepare(
    `SELECT ${FEEDBACK_SELECT_COLUMNS}
     FROM feedback_reports
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow>();

  if (!row) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }
  return row;
}

export async function getFeedbackDetail(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
): Promise<FeedbackReportDetail> {
  const row = await db.prepare(
    `SELECT f.*, i.id AS issue_id, i.title AS issue_title, i.plain_title, i.status AS issue_status
     FROM feedback_reports f
     LEFT JOIN error_events e ON e.project_id = f.project_id AND e.external_id = f.associated_event_id
       AND f.associated_event_id <> ''
     LEFT JOIN error_issues i ON i.id = e.issue_id AND i.project_id = f.project_id AND i.circle_id = f.circle_id
     WHERE f.id = ? AND f.circle_id = ? AND f.project_id = ? LIMIT 1`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow & (
    | { issue_id: null }
    | { issue_id: string; issue_title: string; plain_title: string | null; issue_status: IssueStatus }
  )>();
  if (!row) throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  const feedback = mapFeedback(row);
  const linkedIssue: FeedbackLinkedIssue | null = row.issue_id === null ? null : {
    id: row.issue_id,
    title: row.issue_title,
    plainTitle: row.plain_title?.trim() || row.issue_title,
    status: row.issue_status,
  };

  return {
    feedback,
    linkedIssue,
    securityNote: UNTRUSTED_FEEDBACK_DATA_NOTE,
    markdown: formatFeedbackForAi(feedback, linkedIssue),
  };
}

export async function updateFeedbackReport(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
  patch: { status?: IssueStatus; note?: string },
): Promise<FeedbackReportSummary> {
  const existing = await requireFeedback(db, scope, feedbackId);

  const nextStatus = patch.status ?? existing.status;
  const nextNote = patch.note !== undefined ? patch.note.slice(0, 4000) : existing.note;
  const at = now();

  await db.prepare(
    `UPDATE feedback_reports
     SET status = ?, note = ?, updated_at = ?
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(nextStatus, nextNote, at, feedbackId, scope.circleId, scope.projectId).run();

  return mapFeedback(await requireFeedback(db, scope, feedbackId));
}

export async function bulkUpdateFeedbackReports(
  db: D1Database, scope: ProjectScope, feedbackIds: readonly string[], patch: { status: IssueStatus },
) {
  const ids = [...new Set(feedbackIds)];
  const at = now();
  const results = await db.batch(ids.map(id => db.prepare(
    "UPDATE feedback_reports SET status = ?, updated_at = ? WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(patch.status, at, id, scope.circleId, scope.projectId)));
  return { updatedIds: ids.filter((_, index) => results[index]?.meta.changes), status: patch.status };
}

export async function bulkDeleteFeedbackReports(
  db: D1Database, scope: ProjectScope, feedbackIds: readonly string[],
) {
  const ids = [...new Set(feedbackIds)];
  const results = await db.batch(ids.map(id => db.prepare(
    "DELETE FROM feedback_reports WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(id, scope.circleId, scope.projectId)));
  return { deletedIds: ids.filter((_, index) => results[index]?.meta.changes) };
}

export async function deleteFeedbackReport(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
): Promise<{ deleted: true; feedbackId: string }> {
  const res = await db.prepare(
    "DELETE FROM feedback_reports WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(feedbackId, scope.circleId, scope.projectId).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }
  return { deleted: true, feedbackId };
}

export const accountDeletionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("circle.deleted"),
    circleId: z.uuid(),
    workId: z.null(),
    occurredAt: z.number().int().positive(),
  }).strict(),
  z.object({
    type: z.literal("work.deleted"),
    circleId: z.uuid(),
    workId: z.uuid(),
    occurredAt: z.number().int().positive(),
  }).strict(),
]);

export type AccountDeletionEvent = z.infer<typeof accountDeletionSchema>;

export type AccountDeletionSummary = Readonly<{
  deletedIssues: number;
  deletedEvents: number;
  deletedDebugFiles: number;
  queuedR2Deletions: number;
}>;

const DELETION_BATCH_CHUNK = 50;

async function runDeletionBatch(db: D1Database, stmts: readonly D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += DELETION_BATCH_CHUNK) {
    await db.batch(stmts.slice(i, i + DELETION_BATCH_CHUNK));
  }
}

type SymbolObjectRow = { r2_key: string; size_bytes: number };

async function circleProjectIds(db: D1Database, circleId: string) {
  const tables = [
    "project_settings", "error_issues", "error_events", "feedback_reports", "debug_files", "releases", "project_keys",
  ];
  const results = await db.batch<{ project_id: string }>(tables.map(table =>
    db.prepare(`SELECT DISTINCT project_id FROM ${table} WHERE circle_id = ?`).bind(circleId)
  ));
  const ids = new Set([circleId]);
  for (const result of results) {
    for (const row of result?.results ?? []) if (row.project_id) ids.add(row.project_id);
  }
  return [...ids];
}

async function verifyWorkOwner(db: D1Database, workId: string, circleId: string) {
  const tables = [
    "project_settings", "error_issues", "error_events", "debug_files", "feedback_reports", "project_keys", "releases",
  ];
  const mismatchRows = await db.batch(tables.map(table =>
    db.prepare(`SELECT circle_id FROM ${table} WHERE project_id = ? AND circle_id <> ? LIMIT 1`).bind(workId, circleId)
  ));
  if (mismatchRows.some(res => res.results?.length)) {
    throw new ApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
}

export async function deleteAccountDeletedData(
  env: Pick<ClipEnv, "DB">,
  input: AccountDeletionEvent,
): Promise<AccountDeletionSummary> {
  const deletedAt = now();
  const { DB: db } = env;
  const { circleId, workId } = input;
  const isWork = input.type === "work.deleted";
  if (isWork) await verifyWorkOwner(db, input.workId, circleId);
  const projectIds = isWork ? [] : await circleProjectIds(db, circleId);

  const where = isWork ? "project_id = ? AND circle_id = ?" : "circle_id = ?";
  const params = isWork ? [workId, circleId] : [circleId];
  const chunkSql = "SELECT r2_key, size_bytes FROM symbol_upload_chunks WHERE project_id";
  const [events, debugFiles, chunks, issues] = await Promise.all([
    db.prepare(
      `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events WHERE ${where}`,
    ).bind(...params).all<EventDeletionRow>(),
    db.prepare(`SELECT r2_key, size_bytes FROM debug_files WHERE ${where}`).bind(...params).all<SymbolObjectRow>(),
    isWork ? db.prepare(`${chunkSql} = ?`).bind(workId).all<SymbolObjectRow>() : null,
    db.prepare(`SELECT COUNT(*) AS cnt FROM error_issues WHERE ${where}`).bind(...params).first<{ cnt: number }>(),
  ]);

  const issueScope = `issue_id IN (SELECT id FROM error_issues WHERE ${where})`;
  const deletes = [
    db.prepare(`DELETE FROM error_issue_reporters WHERE ${issueScope}`).bind(...params),
    ...["issue_facets", "issue_hourly_buckets"].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE ${isWork ? "project_id = ? OR " : ""}${issueScope}`)
        .bind(...(isWork ? [workId, ...params] : params))
    ),
  ];
  const entries = collectEventR2DeletionEntries(events.results);
  function queueSymbols(rows: SymbolObjectRow[]) {
    for (const row of rows) {
      entries.push({ bucket: "symbols", r2Key: row.r2_key, sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)) });
    }
  }
  queueSymbols(debugFiles.results);
  if (chunks) queueSymbols(chunks.results);
  for (let i = 0; i < projectIds.length; i += DELETION_BATCH_CHUNK) {
    const ids = projectIds.slice(i, i + DELETION_BATCH_CHUNK);
    const inList = `IN (${ids.map(() => "?").join(", ")})`;
    queueSymbols((await db.prepare(`${chunkSql} ${inList}`).bind(...ids).all<SymbolObjectRow>()).results);
    for (const table of ["issue_facets", "issue_hourly_buckets", "issue_spike_windows", "symbol_upload_chunks", "session_dedup"]) {
      deletes.push(db.prepare(`DELETE FROM ${table} WHERE project_id ${inList}`).bind(...ids));
    }
  }

  const enqueueStmts = enqueueR2DeletionStatements(db, entries, deletedAt);
  await runDeletionBatch(db, enqueueStmts);

  const removeProject = (table: string) => db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).bind(workId);
  const removeOwned = (table: string) => db.prepare(`DELETE FROM ${table} WHERE ${where}`).bind(...params);
  if (isWork) deletes.push(removeProject("issue_spike_windows"));
  deletes.push(...["error_events", "error_issues", "feedback_reports", "debug_files"].map(removeOwned));
  if (isWork) deletes.push(removeProject("symbol_upload_chunks"));
  deletes.push(removeOwned("releases"));
  if (isWork) deletes.push(removeProject("session_dedup"));
  deletes.push(removeOwned("project_keys"), removeOwned("project_settings"));

  if (isWork) await db.batch(deletes);
  else await runDeletionBatch(db, deletes);

  return {
    deletedIssues: Number(issues?.cnt ?? 0),
    deletedEvents: events.results.length,
    deletedDebugFiles: debugFiles.results.length,
    queuedR2Deletions: enqueueStmts.length,
  };
}
