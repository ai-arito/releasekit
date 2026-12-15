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
  type IssueFacetBreakdown,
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
  DEFAULT_MAX_SYMBOLS_BYTES,
  DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT,
  DEFAULT_PROJECT_DAILY_QUEUE_LIMIT,
  DEFAULT_PROJECT_SYMBOLS_MAX_BYTES,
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
  buildUpsertIssueFacetStatements,
  extractEventFacets,
  readIssueFacets,
} from "./issue-facets";
import { planAndRotateProjectSymbols } from "./symbol-rotation";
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
import { normalizeDebugIdKey } from "./symbol-proxy";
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

export function collectEventR2DeletionEntries(
  rows: readonly {
    r2_event_key: string | null;
    r2_minidump_key: string | null;
    r2_event_bytes?: number | null;
    r2_minidump_bytes?: number | null;
    attachments_json: string | null;
  }[],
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

type IngestEnv = Pick<
  ClipEnv,
  | "DB"
  | "TOKEN_ENCRYPTION_KEY"
  | "APP_ORIGIN"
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
  const parsed = new URL(env.APP_ORIGIN);
  return `${parsed.protocol}//****${hint}@${parsed.host}/${encodeURIComponent(projectId)}`;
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
  const existing = await env.DB.prepare(
    "SELECT * FROM project_settings WHERE project_id = ?",
  ).bind(scope.projectId).first<ProjectSettingsRow>();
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
      ingest_token_hint, token_rotated_at, created_at, updated_at
    ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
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
  ).run();
  const created = await env.DB.prepare(
    "SELECT * FROM project_settings WHERE project_id = ?",
  ).bind(scope.projectId).first<ProjectSettingsRow>();
  if (!created || created.circle_id !== scope.circleId) {
    throw new ApiError(500, "SETTINGS_INIT_FAILED", "作品設定を初期化できませんでした。");
  }
  return created;
}

export async function ensureDefaultProjectKey(
  env: StoreEnv,
  scope: ProjectScope,
): Promise<ProjectKeyRow> {
  const existing = await env.DB.prepare(
    `SELECT * FROM project_keys
     WHERE project_id = ? AND circle_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  ).bind(scope.projectId, scope.circleId).first<ProjectKeyRow>();
  if (existing) return existing;

  const at = now();
  const id = crypto.randomUUID();
  const material = await createPublicKeyMaterial(env, scope.projectId);
  await env.DB.prepare(
    `INSERT INTO project_keys (
      id, project_id, circle_id, label, public_key_enc, public_key_digest,
      public_key_hint, environment_default, enabled, created_at, updated_at, revoked_at
    ) VALUES (?, ?, ?, 'default', ?, ?, ?, 'production', 1, ?, ?, NULL)`,
  ).bind(
    id,
    scope.projectId,
    scope.circleId,
    material.encrypted,
    material.digest,
    material.hint,
    at,
    at,
  ).run();

  const created = await env.DB.prepare(
    `SELECT * FROM project_keys
     WHERE project_id = ? AND circle_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  ).bind(scope.projectId, scope.circleId).first<ProjectKeyRow>();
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

export async function getProjectSetup(env: StoreEnv, scope: ProjectScope): Promise<ProjectSetup> {
  const [row, keyRow] = await Promise.all([
    ensureProjectSettings(env, scope),
    ensureDefaultProjectKey(env, scope),
  ]);
  return toProjectSetup(env, row, keyRow);
}

export async function getProjectDsnSetup(env: StoreEnv, scope: ProjectScope): Promise<DsnSetupInfo> {
  const [settings, keyRow] = await Promise.all([
    ensureProjectSettings(env, scope),
    ensureDefaultProjectKey(env, scope),
  ]);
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
  const id = crypto.randomUUID();
  const material = await createPublicKeyMaterial(env, scope.projectId);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE project_keys SET revoked_at = ?, updated_at = ?
       WHERE project_id = ? AND circle_id = ? AND revoked_at IS NULL`,
    ).bind(at, at, scope.projectId, scope.circleId),
    env.DB.prepare(
      `INSERT INTO project_keys (
        id, project_id, circle_id, label, public_key_enc, public_key_digest,
        public_key_hint, environment_default, enabled, created_at, updated_at, revoked_at
      ) VALUES (?, ?, ?, 'default', ?, ?, ?, 'production', 1, ?, ?, NULL)`,
    ).bind(
      id,
      scope.projectId,
      scope.circleId,
      material.encrypted,
      material.digest,
      material.hint,
      at,
      at,
    ),
  ]);
  return getProjectDsnSetup(env, scope);
}

export async function getProjectPluginConfig(env: StoreEnv, scope: ProjectScope) {
  const [row, keyRow] = await Promise.all([
    ensureProjectSettings(env, scope),
    ensureDefaultProjectKey(env, scope),
  ]);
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

  const settingsByProject = new Map<string, { circle_id: string; enabled: number }>();
  for (const row of (settingsRows?.results ?? []) as Array<{ project_id: string; circle_id: string; enabled: number }>) {
    settingsByProject.set(row.project_id, row);
  }
  const issuesByProject = new Map<string, { open_issues: number; total_occurrences: number; last_seen_at: number | null }>();
  for (const row of (issueRows?.results ?? []) as Array<{
    project_id: string;
    open_issues: number;
    total_occurrences: number;
    last_seen_at: number | null;
  }>) {
    issuesByProject.set(row.project_id, row);
  }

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
    `SELECT k.project_id, k.circle_id, k.environment_default, k.enabled AS key_enabled, s.enabled AS project_enabled
     FROM project_keys k
     LEFT JOIN project_settings s ON s.project_id = k.project_id
     WHERE k.project_id = ? AND k.public_key_digest = ? AND k.revoked_at IS NULL`,
  ).bind(projectId, dsnDigest).first<{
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
    return {
      circleId: keyRow.circle_id,
      projectId: keyRow.project_id,
      environmentDefault: keyRow.environment_default || "production",
    };
  }

  if (cleanKey.startsWith(TOKEN_PREFIX)) {
    const tokenDigest = await hmacSha256(cleanKey, env.TOKEN_ENCRYPTION_KEY, TOKEN_DIGEST_CONTEXT);
    const settings = await env.DB.prepare(
      "SELECT project_id, circle_id, enabled FROM project_settings WHERE project_id = ? AND ingest_token_digest = ?",
    ).bind(projectId, tokenDigest).first<{ project_id: string; circle_id: string; enabled: number }>();
    if (settings) {
      if (settings.enabled !== 1) {
        throw new ApiError(409, "INGEST_DISABLED", "この作品のエラー受付は現在停止しています。");
      }
      return {
        circleId: settings.circle_id,
        projectId: settings.project_id,
        environmentDefault: "production",
      };
    }
  }

  throw new ApiError(401, "INVALID_DSN_KEY", "DSN キーが無効か、再発行により失効しています。");
}


export async function recordReleaseSessionDelta(
  env: IngestEnv,
  scope: ProjectScope,
  delta: SessionReleaseDelta,
  at = now(),
  options: { skipMetrics?: boolean; scale?: number } = {},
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
    try {
      const metricsAllowed = await acquireIsolateLease(env.DB, {
        metric: "metrics_writes",
        limit: DEFAULT_DAILY_METRICS_LIMIT,
        blockSize: 500,
      });
      if (metricsAllowed) {
        env.CLIP_METRICS.writeDataPoint({
          indexes: [scope.projectId],
          blobs: ["session", environment, version],
          doubles: [totalDelta, crashedDelta, erroredDelta, abnormalDelta],
        });
      }
    } catch {
    }
  }
}

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const LOGSET_ALLOWED_ORIGIN = "https://logset.releasekit.example.com";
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
  const sinceHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS - (hours - 1) * HOUR_MS;
  const rows = (await db.prepare(
    `SELECT bucket_hour,
            SUM(occurrence_count) AS occurrences,
            SUM(sampled_dropped_count) AS sampled_dropped
     FROM issue_hourly_buckets
     WHERE project_id = ? AND bucket_hour >= ?
     GROUP BY bucket_hour
     ORDER BY bucket_hour ASC`,
  ).bind(projectId, sinceHour).all<{ bucket_hour: number; occurrences: number; sampled_dropped: number }>()).results;
  return buildZeroFilledHourlyTrend(nowMs, rows, hours);
}

export function validateLogsetUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new ApiError(422, "INVALID_LOGSET_URL", "logsetUrl は https://logset.releasekit.example.com/ で始まる有効な URL を指定してください。");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError(422, "INVALID_LOGSET_URL", "logsetUrl は有効な URL 形式で指定してください。");
  }
  if (
    parsed.protocol !== "https:"
    || parsed.origin !== LOGSET_ALLOWED_ORIGIN
    || parsed.username !== ""
    || parsed.password !== ""
  ) {
    throw new ApiError(422, "INVALID_LOGSET_URL", "logsetUrl は https://logset.releasekit.example.com/ 配下の URL のみ指定できます。");
  }
  return parsed.toString();
}

export async function listReleaseHealth(
  db: D1Database,
  scope: ProjectScope,
  options: { environment?: string; limit?: number } = {},
): Promise<ReleaseHealthSummary[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const where = ["project_id = ?", "circle_id = ?"];
  const params: (string | number)[] = [scope.projectId, scope.circleId];
  if (options.environment?.trim()) {
    where.push("environment = ?");
    params.push(options.environment.trim());
  }
  const [rowsRes, issueCountsRes, hourlyTrend] = await Promise.all([
    db.prepare(
      `SELECT id, project_id, circle_id, version, environment,
              logset_entry_id, logset_url, logset_title,
              sessions_total, sessions_crashed, sessions_errored, sessions_abnormal,
              first_seen_at, last_seen_at
       FROM releases
       WHERE ${where.join(" AND ")}
       ORDER BY last_seen_at DESC
       LIMIT ?`,
    ).bind(...params, limit).all<ReleaseRow>(),
    db.prepare(
      `SELECT latest_version AS version,
              COALESCE(NULLIF(environment, ''), 'production') AS environment,
              SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_issues,
              SUM(CASE WHEN status = 'open' AND regressed_at IS NOT NULL THEN 1 ELSE 0 END) AS regressed_issues
       FROM error_issues
       WHERE project_id = ? AND circle_id = ? AND latest_version <> ''
       GROUP BY latest_version, COALESCE(NULLIF(environment, ''), 'production')`,
    ).bind(scope.projectId, scope.circleId).all<{
      version: string;
      environment: string;
      open_issues: number;
      regressed_issues: number;
    }>(),
    readProjectHourlyTrend(db, scope.projectId, 24),
  ]);

  const countsByKey = new Map<string, { openIssues: number; regressedIssues: number }>();
  for (const row of issueCountsRes.results) {
    countsByKey.set(`${row.version}\u0000${row.environment}`, {
      openIssues: Number(row.open_issues ?? 0),
      regressedIssues: Number(row.regressed_issues ?? 0),
    });
  }

  return rowsRes.results.map((row) => {
    const total = Math.max(0, Number(row.sessions_total ?? 0));
    const crashed = Math.max(0, Number(row.sessions_crashed ?? 0));
    const errored = Math.max(0, Number(row.sessions_errored ?? 0));
    const abnormal = Math.max(0, Number(row.sessions_abnormal ?? 0));
    const crashFreeRate = total > 0
      ? Math.round(Math.max(0, Math.min(100, ((total - crashed) / total) * 100)) * 100) / 100
      : 100;
    const issueStats = countsByKey.get(`${row.version}\u0000${row.environment || "production"}`);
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
      openIssues: issueStats?.openIssues ?? 0,
      regressedIssues: issueStats?.regressedIssues ?? 0,
      hourlyTrend,
    };
  });
}

export async function linkReleaseChangelog(
  db: D1Database,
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
  const logsetUrl = validateLogsetUrl(input.logsetUrl);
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
  const debugIdNorm = normalizeDebugIdKey(debugId);
  const objectName = extractObjectBasename(input.objectName || "")
    .replace(/[\u0000-\u001f\u007f]+/gu, "")
    .trim()
    .slice(0, 200);
  const release = input.release
    .replace(/[\u0000-\u001f\u007f]+/gu, "")
    .trim()
    .slice(0, 100);

  const projectMaxBytes = parsePositiveIntEnv(env.CLIP_PROJECT_SYMBOLS_MAX_BYTES, DEFAULT_PROJECT_SYMBOLS_MAX_BYTES);
  const globalMaxBytes = parsePositiveIntEnv(env.CLIP_MAX_SYMBOLS_BYTES, DEFAULT_MAX_SYMBOLS_BYTES);
  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);

  const existingRow = await env.DB.prepare(
    `SELECT id, debug_id, size_bytes, r2_key, sha256
     FROM debug_files
     WHERE project_id = ? AND file_type = 'sourcemap' AND (debug_id = ? OR debug_id_norm = ?)
     ORDER BY CASE WHEN debug_id = ? THEN 0 ELSE 1 END ASC
     LIMIT 1`,
  ).bind(scope.projectId, debugId, debugIdNorm, debugId).first<{
    id: string;
    debug_id: string;
    size_bytes: number;
    r2_key: string;
    sha256: string;
  }>();
  const canonicalDebugId = existingRow?.debug_id ?? debugId;
  const canonicalDebugIdNorm = normalizeDebugIdKey(canonicalDebugId);
  const canonicalR2Key = `symbols/${scope.projectId}/sourcemap/${canonicalDebugId}.map`;
  const existingSize = Math.max(0, Number(existingRow?.size_bytes ?? 0));

  await planAndRotateProjectSymbols(env, {
    projectId: scope.projectId,
    incomingBytes: bytes.byteLength,
    existingSize,
    excludeDebugFileId: existingRow?.id ?? null,
    incomingRelease: release,
    projectMaxBytes,
    globalMaxBytes,
    preserveR2Key: canonicalR2Key,
  });

  const deltaBytes = Math.max(0, bytes.byteLength - existingSize);
  let reservedDelta = 0;
  if (deltaBytes > 0) {
    const ok = await reserveR2Bytes(env.DB, "symbols", deltaBytes, globalMaxBytes);
    if (!ok) {
      throw new ApiError(413, "SYMBOL_STORAGE_FULL", "デバッグシンボルストレージの全体容量上限に達しています。");
    }
    reservedDelta = deltaBytes;
  }

  if (env.CLIP_SYMBOLS) {
    const isExactDuplicate = Boolean(
      existingRow
      && existingRow.sha256 === sha256
      && existingRow.r2_key === canonicalR2Key
      && existingSize === bytes.byteLength,
    );
    const alreadyInR2 = isExactDuplicate && typeof env.CLIP_SYMBOLS.head === "function"
      ? Boolean(await env.CLIP_SYMBOLS.head(canonicalR2Key).catch(() => null))
      : false;
    if (!alreadyInR2) {
      const putAllowed = await acquireIsolateLease(env.DB, {
        metric: "r2_puts",
        limit: r2PutLimit,
        blockSize: 100,
      });
      if (!putAllowed) {
        if (reservedDelta > 0) await releaseR2Bytes(env.DB, "symbols", reservedDelta).catch(() => undefined);
        throw new ApiError(429, "RATE_LIMITED", "本日のストレージ書き込み上限に達しています。しばらくしてからやり直してください。");
      }
      try {
        await env.CLIP_SYMBOLS.put(canonicalR2Key, bytes, {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
          customMetadata: {
            projectId: scope.projectId,
            debugId: canonicalDebugId,
            objectName: objectName.replace(/[^\x20-\x7e]/gu, "_"),
            release: release.replace(/[^\x20-\x7e]/gu, "_"),
          },
        });
      } catch (err) {
        if (reservedDelta > 0) await releaseR2Bytes(env.DB, "symbols", reservedDelta).catch(() => undefined);
        throw err;
      }
    }
  }

  const id = existingRow?.id ?? crypto.randomUUID();
  const uploadedAt = now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO debug_files (
        id, project_id, circle_id, debug_id, code_id, debug_id_norm, code_id_norm, file_type, arch,
        object_name, release, r2_key, size_bytes, sha256, uploaded_at
      ) VALUES (?, ?, ?, ?, NULL, ?, '', 'sourcemap', 'js', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, debug_id, file_type) DO UPDATE SET
        debug_id_norm = excluded.debug_id_norm,
        object_name = excluded.object_name,
        release = excluded.release,
        r2_key = excluded.r2_key,
        size_bytes = excluded.size_bytes,
        sha256 = excluded.sha256,
        uploaded_at = excluded.uploaded_at`,
    ).bind(
      id,
      scope.projectId,
      scope.circleId,
      canonicalDebugId,
      canonicalDebugIdNorm,
      objectName,
      release,
      canonicalR2Key,
      bytes.byteLength,
      sha256,
      uploadedAt,
    ),
    env.DB.prepare(
      "UPDATE project_settings SET last_symbol_uploaded_at = ? WHERE project_id = ?",
    ).bind(uploadedAt, scope.projectId),
  ]);

  if (existingSize > bytes.byteLength) {
    await releaseR2Bytes(env.DB, "symbols", existingSize - bytes.byteLength).catch(() => undefined);
  }

  return { id, debugId: canonicalDebugId, objectName, release, sizeBytes: bytes.byteLength, sha256 };
}

async function resolveProjectSourceMap(
  env: IngestEnv,
  projectId: string,
  release: string,
  lookup: { filename: string; basename: string; debugId?: string },
) {
  if (!env.CLIP_SYMBOLS) return null;
  let row: { r2_key: string; sha256: string; size_bytes: number } | null = null;
  if (lookup.debugId) {
    row = await env.DB.prepare(
      `SELECT r2_key, sha256, size_bytes FROM debug_files
       WHERE project_id = ? AND debug_id = ? AND file_type = 'sourcemap'
       LIMIT 1`,
    ).bind(projectId, lookup.debugId).first<{ r2_key: string; sha256: string; size_bytes: number }>();
  }
  if (!row && lookup.basename) {
    if (release) {
      row = await env.DB.prepare(
        `SELECT r2_key, sha256, size_bytes FROM debug_files
         WHERE project_id = ? AND release = ? AND object_name IN (?, ?) AND file_type = 'sourcemap'
         ORDER BY uploaded_at DESC LIMIT 1`,
      ).bind(projectId, release, lookup.basename, `${lookup.basename}.map`).first<{ r2_key: string; sha256: string; size_bytes: number }>();
    }
    if (!row) {
      row = await env.DB.prepare(
        `SELECT r2_key, sha256, size_bytes FROM debug_files
         WHERE project_id = ? AND object_name IN (?, ?) AND file_type = 'sourcemap'
         ORDER BY uploaded_at DESC LIMIT 1`,
      ).bind(projectId, lookup.basename, `${lookup.basename}.map`).first<{ r2_key: string; sha256: string; size_bytes: number }>();
    }
  }
  if (!row) return null;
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
  const eventFacets = extractEventFacets({
    osName: event.osName,
    osVersion: event.osVersion,
    platform: event.platform,
    gameVersion: event.gameVersion,
    gpuName: event.gpuName,
  });

  const existingEvent = await env.DB.prepare(
    `SELECT id, issue_id, external_revision, occurrences
     FROM error_events WHERE project_id = ? AND external_id = ?`,
  ).bind(scope.projectId, event.externalId).first<{
    id: string;
    issue_id: string;
    external_revision: number;
    occurrences: number;
  }>();

  if (existingEvent) {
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
      ...(delta > 0
        ? buildUpsertIssueFacetStatements(env.DB, {
            projectId: scope.projectId,
            issueId: existingEvent.issue_id,
            facets: eventFacets,
            occurrences: delta,
            occurredAt,
          })
        : []),
    ]);
    return { issueId: existingEvent.issue_id, eventId: existingEvent.id, externalId: event.externalId, acceptance: "updated" };
  }

  let frames: StackFrame[] = [...event.frames];
  let stack = event.stack;
  let symbolicationStatus: SymbolicationStatus = event.symbolicationStatus;
  if (env.CLIP_SYMBOLS && frames.some((f) => /\.(?:m?js|cjs)$/iu.test(f.file.split("?", 1)[0] ?? ""))) {
    const sym = await symbolicateJsFrames(
      frames,
      (lookup) => resolveProjectSourceMap(env, scope.projectId, event.gameVersion, lookup),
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
  const plain = buildPlainIssuePresentation({
    engine: event.engine,
    errorName: event.errorName,
    message: event.message,
    context: event.context,
    frames,
  });

  const eventId = crypto.randomUUID();
  const hasIncomingMinidump = event.hasMinidump || Boolean(options.minidumpBytes && options.minidumpBytes.byteLength > 0);
  // Isolate pending minidumps with an event-unique placeholder fingerprint so they never
  // temporarily match or mutate existing open/resolved/ignored issues prior to symbolication.
  const fingerprint = hasIncomingMinidump && symbolicationStatus === "pending"
    ? await sha256Hex(`pending-minidump:${eventId}`)
    : await sha256Hex(buildFingerprintInputV3({
        engine: event.engine,
        errorName: event.errorName,
        message: event.message,
        frames,
        context: event.context,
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
  const [settingsRow, spikeRow, existingIssueLookup] = await Promise.all([
    env.DB.prepare(
      "SELECT retain_raw_minidump, ai_explain_enabled, spike_threshold_per_min, last_symbol_uploaded_at FROM project_settings WHERE project_id = ?",
    ).bind(scope.projectId).first<{
      retain_raw_minidump: number | null;
      ai_explain_enabled: number | null;
      spike_threshold_per_min: number | null;
      last_symbol_uploaded_at: number | null;
    }>(),
    env.DB.prepare(
      `INSERT INTO issue_spike_windows (project_id, fingerprint, window_minute, hit_count)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(project_id, fingerprint, window_minute)
       DO UPDATE SET hit_count = hit_count + 1
       RETURNING hit_count`,
    ).bind(scope.projectId, fingerprint, windowMinute).first<{ hit_count: number }>(),
    env.DB.prepare(
      `SELECT id, status, resolved_at, resolved_in_release, latest_version,
              symbolication_status, updated_at, occurrence_count, ai_summary_source
       FROM error_issues WHERE project_id = ? AND fingerprint = ?`,
    ).bind(scope.projectId, fingerprint).first<{
      id: string;
      status: IssueStatus;
      resolved_at: number | null;
      resolved_in_release: string | null;
      latest_version: string;
      symbolication_status: SymbolicationStatus | null;
      updated_at: number;
      occurrence_count: number;
      ai_summary_source: string | null;
    }>(),
  ]);

  const retainRawMinidump = (settingsRow?.retain_raw_minidump ?? 0) === 1;
  const aiExplainEnabled = (settingsRow?.ai_explain_enabled ?? 1) === 1;
  const spikeThreshold = Number(settingsRow?.spike_threshold_per_min ?? SPIKE_THRESHOLD_DEFAULT);
  const lastSymbolUploadedAt = Number(settingsRow?.last_symbol_uploaded_at ?? 0);
  const hitCount = Number(spikeRow?.hit_count ?? 1);

  const isSpikeSampledOut = hitCount > spikeThreshold && hitCount % 100 !== 0;
  if (isSpikeSampledOut && existingIssueLookup) {
    const isResolved = existingIssueLookup.status === "resolved";
    const afterResolve = existingIssueLookup.resolved_at === null || receivedAt >= existingIssueLookup.resolved_at;
    const differentRelease = !existingIssueLookup.resolved_in_release
      || !event.gameVersion
      || existingIssueLookup.resolved_in_release !== event.gameVersion;
    const regressed = isResolved && afterResolve && differentRelease;
    const nextStatus: IssueStatus = regressed ? "open" : existingIssueLookup.status;

    const reporterInsert = await env.DB.prepare(
      `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?)`,
    ).bind(existingIssueLookup.id, reporterHash, occurredAt, occurredAt).run();
    const newReporterDelta = (reporterInsert.meta.changes ?? 0) > 0 ? 1 : 0;

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE error_issues
         SET status = ?,
             resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE resolved_at END,
             regressed_at = CASE WHEN ? = 1 THEN ? ELSE regressed_at END,
             occurrence_count = occurrence_count + ?,
             affected_users_count = affected_users_count + ?,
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
        newReporterDelta,
        event.gameVersion,
        event.gameVersion,
        occurredAt,
        receivedAt,
        existingIssueLookup.id,
      ),
      env.DB.prepare(
        `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
           occurrence_count = occurrence_count + excluded.occurrence_count,
           sampled_dropped_count = sampled_dropped_count + excluded.sampled_dropped_count`,
      ).bind(scope.projectId, existingIssueLookup.id, bucketHour, event.occurrences, event.occurrences),
      ...buildUpsertIssueFacetStatements(env.DB, {
        projectId: scope.projectId,
        issueId: existingIssueLookup.id,
        facets: eventFacets,
        occurrences: event.occurrences,
        occurredAt,
      }),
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

  let r2MinidumpKey: string | null = null;
  let r2MinidumpBytes = 0;
  if (options.minidumpBytes && options.minidumpBytes.byteLength > 0 && env.CLIP_INGEST_RAW) {
    if (retainRawMinidump) {
      const canPutMinidump = await acquireIsolateLease(env.DB, {
        metric: "r2_puts",
        limit: r2PutLimit,
        blockSize: 100,
      });
      const reservedRaw = canPutMinidump
        && await reserveR2Bytes(env.DB, "ingest_raw", options.minidumpBytes.byteLength, maxRawBytes);
      if (reservedRaw) {
        r2MinidumpKey = `minidumps/${scope.projectId}/${eventId}.dmp`;
        try {
          await env.CLIP_INGEST_RAW.put(r2MinidumpKey, options.minidumpBytes, {
            httpMetadata: { contentType: "application/octet-stream" },
            customMetadata: { projectId: scope.projectId, eventId },
          });
          r2MinidumpBytes = options.minidumpBytes.byteLength;
        } catch (err) {
          await releaseR2Bytes(env.DB, "ingest_raw", options.minidumpBytes.byteLength).catch(() => undefined);
          throw err;
        }
      }
    }
  }

  const storedAttachments: EventAttachmentMeta[] = [];
  if (options.attachments && options.attachments.length > 0) {
    for (const att of options.attachments) {
      const r2Key = `attachments/${scope.projectId}/${eventId}/${att.filename}`;
      if (env.CLIP_EVENTS) {
        const canPutAtt = await acquireIsolateLease(env.DB, {
          metric: "r2_puts",
          limit: r2PutLimit,
          blockSize: 100,
        });
        const reservedAtt = canPutAtt
          && await reserveR2Bytes(env.DB, "events", att.bytes.byteLength, maxEventsBytes);
        if (!reservedAtt) continue;
        try {
          await env.CLIP_EVENTS.put(r2Key, att.bytes, {
            httpMetadata: { contentType: att.contentType || "application/octet-stream" },
            customMetadata: { projectId: scope.projectId, eventId, filename: att.filename },
          });
        } catch (err) {
          await releaseR2Bytes(env.DB, "events", att.bytes.byteLength).catch(() => undefined);
          throw err;
        }
      }
      storedAttachments.push({
        filename: att.filename,
        contentType: att.contentType || "application/octet-stream",
        sizeBytes: att.bytes.byteLength,
        r2Key,
        sanitized: att.sanitized,
      });
    }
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
    const fullBytes = new TextEncoder().encode(serializedFull).byteLength;
    const canPutEvent = await acquireIsolateLease(env.DB, {
      metric: "r2_puts",
      limit: r2PutLimit,
      blockSize: 100,
    });
    const reservedEvent = canPutEvent
      && await reserveR2Bytes(env.DB, "events", fullBytes, maxEventsBytes);
    if (reservedEvent) {
      r2EventKey = `events/${scope.projectId}/${eventId}.json`;
      try {
        await env.CLIP_EVENTS.put(r2EventKey, serializedFull, {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
          customMetadata: { projectId: scope.projectId, eventId },
        });
        r2EventBytes = fullBytes;
      } catch (err) {
        await releaseR2Bytes(env.DB, "events", fullBytes).catch(() => undefined);
        throw err;
      }
    }
  }

  const framesJson = JSON.stringify(frames);
  const contextJson = JSON.stringify(event.context);
  const breadcrumbsJson = JSON.stringify(event.breadcrumbs);
  const missingDebugIdsJson = JSON.stringify(event.missingDebugIds);
  const attachmentsJson = JSON.stringify(storedAttachments);
  const tagsJson = serializeBoundedJsonRecord(event.tags, MAX_EVENT_METADATA_JSON_BYTES);
  const customContextsJson = serializeBoundedJsonRecord(event.customContexts, MAX_EVENT_METADATA_JSON_BYTES);

  let issueRow = existingIssueLookup;

  let issueId: string;
  let createdNewIssue = false;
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
      issueRow = await env.DB.prepare(
        `SELECT id, status, resolved_at, resolved_in_release, latest_version,
                symbolication_status, updated_at, occurrence_count, ai_summary_source
         FROM error_issues WHERE project_id = ? AND fingerprint = ?`,
      ).bind(scope.projectId, fingerprint).first<{
        id: string;
        status: IssueStatus;
        resolved_at: number | null;
        resolved_in_release: string | null;
        latest_version: string;
        symbolication_status: SymbolicationStatus | null;
        updated_at: number;
        occurrence_count: number;
        ai_summary_source: string | null;
      }>();
      if (!issueRow) throw new ApiError(500, "ISSUE_UPSERT_FAILED", "エラーの保存に失敗しました。");
    } else {
      createdNewIssue = true;
    }
  }

  if (issueRow) {
    issueId = issueRow.id;
    const isResolved = issueRow.status === "resolved";
    const afterResolve = issueRow.resolved_at === null || receivedAt >= issueRow.resolved_at;
    const differentRelease = !issueRow.resolved_in_release
      || !event.gameVersion
      || issueRow.resolved_in_release !== event.gameVersion;
    const regressed = isResolved && afterResolve && differentRelease;
    const nextStatus: IssueStatus = regressed ? "open" : issueRow.status;

    await env.DB.prepare(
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
       WHERE id = ?`,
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
    ).run();
  }

  const [, reporterInsertRes] = await env.DB.batch([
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
      `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?)`,
    ).bind(issueId!, reporterHash, occurredAt, occurredAt),
    env.DB.prepare(
      `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
         occurrence_count = occurrence_count + excluded.occurrence_count`,
    ).bind(scope.projectId, issueId!, bucketHour, event.occurrences),
    ...buildUpsertIssueFacetStatements(env.DB, {
      projectId: scope.projectId,
      issueId: issueId!,
      facets: eventFacets,
      occurrences: event.occurrences,
      occurredAt,
    }),
  ]);

  const followUpStmts: D1PreparedStatement[] = [];
  if ((reporterInsertRes?.meta.changes ?? 0) > 0) {
    followUpStmts.push(
      env.DB.prepare(
        "UPDATE error_issues SET affected_users_count = affected_users_count + 1 WHERE id = ?",
      ).bind(issueId!),
    );
  } else {
    followUpStmts.push(
      env.DB.prepare(
        `UPDATE error_issue_reporters
         SET last_seen_at = MAX(last_seen_at, ?)
         WHERE issue_id = ? AND reporter_hash = ?`,
      ).bind(occurredAt, issueId!, reporterHash),
    );
  }

  if (!createdNewIssue) {
    const overflowRows = (await env.DB.prepare(
      `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events
       WHERE issue_id = ?
       ORDER BY received_at DESC, id DESC
       LIMIT -1 OFFSET ?`,
    ).bind(issueId!, MAX_EVENTS_PER_ISSUE).all<{
      id: string;
      r2_event_key: string | null;
      r2_minidump_key: string | null;
      r2_event_bytes: number | null;
      r2_minidump_bytes: number | null;
      attachments_json: string | null;
    }>()).results;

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
    try {
      const metricsAllowed = await acquireIsolateLease(env.DB, {
        metric: "metrics_writes",
        limit: DEFAULT_DAILY_METRICS_LIMIT,
        blockSize: 500,
      });
      if (metricsAllowed) {
        env.CLIP_METRICS.writeDataPoint({
          indexes: [scope.projectId],
          blobs: ["event", finalEngine, finalCrashCategory, event.environment, event.gameVersion],
          doubles: [event.occurrences, 1],
        });
      }
    } catch {
    }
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
  const digest = await hmacSha256(token, env.TOKEN_ENCRYPTION_KEY, TOKEN_DIGEST_CONTEXT);
  const settings = await env.DB.prepare(
    "SELECT project_id, circle_id, enabled FROM project_settings WHERE project_id = ? AND ingest_token_digest = ?",
  ).bind(projectId, digest).first<{ project_id: string; circle_id: string; enabled: number }>();
  if (!settings) {
    throw new ApiError(401, "INVALID_INGEST_TOKEN", "送信専用トークンが正しくないか、再発行により無効になっています。");
  }
  if (settings.enabled !== 1) {
    throw new ApiError(409, "INGEST_DISABLED", "この作品のエラー受付は現在停止しています。");
  }
  return storeErrorEvent(env, { circleId: settings.circle_id, projectId: settings.project_id }, input, waitUntil);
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
  const existing = await env.DB.prepare(
    "SELECT id FROM feedback_reports WHERE project_id = ? AND external_id = ?",
  ).bind(scope.projectId, feedback.externalId).first<{ id: string }>();
  if (existing) {
    return {
      feedbackId: existing.id,
      externalId: feedback.externalId,
      acceptance: "duplicate",
    };
  }

  const dailyFeedbackLimit = parsePositiveIntEnv(env.CLIP_DAILY_FEEDBACK_LIMIT, DEFAULT_DAILY_FEEDBACK_LIMIT);
  const projectFeedbackLimit = Math.min(
    dailyFeedbackLimit,
    parsePositiveIntEnv(env.CLIP_PROJECT_DAILY_FEEDBACK_LIMIT, DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT),
  );
  const projectMetric = `feedback_reports:${scope.projectId}`;
  const projectAllowed = await reserveExactBudget(env.DB, {
    scope: "daily",
    metric: projectMetric,
    units: 1,
    limit: projectFeedbackLimit,
    nowMs: receivedAt,
  });
  if (!projectAllowed) {
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "フィードバックの受付上限に達しました。しばらくしてから再送してください。",
      { sentryRateLimits: "3600:feedback", retryAfter: "60" },
    );
  }
  const globalAllowed = await reserveExactBudget(env.DB, {
    scope: "daily",
    metric: "feedback_reports",
    units: 1,
    limit: dailyFeedbackLimit,
    nowMs: receivedAt,
  });
  if (!globalAllowed) {
    await releaseExactBudget(env.DB, {
      scope: "daily",
      metric: projectMetric,
      units: 1,
      nowMs: receivedAt,
    }).catch(() => undefined);
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "フィードバックの受付上限に達しました。しばらくしてから再送してください。",
      { sentryRateLimits: "3600:feedback", retryAfter: "60" },
    );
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
    await Promise.all([
      releaseExactBudget(env.DB, { scope: "daily", metric: projectMetric, units: 1, nowMs: receivedAt }).catch(() => undefined),
      releaseExactBudget(env.DB, { scope: "daily", metric: "feedback_reports", units: 1, nowMs: receivedAt }).catch(() => undefined),
    ]);
    const raced = await env.DB.prepare(
      "SELECT id FROM feedback_reports WHERE project_id = ? AND external_id = ?",
    ).bind(scope.projectId, feedback.externalId).first<{ id: string }>();
    return {
      feedbackId: raced?.id ?? feedback.feedbackId,
      externalId: feedback.externalId,
      acceptance: "duplicate",
    };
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

export async function processSentryEnvelopeBytes(
  env: IngestEnv,
  scope: ProjectScope,
  bytes: Uint8Array,
  meta: { receivedAt?: number; fallbackUserAgent?: string; waitUntil?: WaitUntilFn } = {},
): Promise<SentryIngestOutcome> {
  const receivedAt = meta.receivedAt ?? now();
  const parsed = parseSentryEnvelope(bytes);

  const eventPayloads: Array<Record<string, unknown>> = [];
  const feedbackPayloads: Array<Record<string, unknown>> = [];
  let minidumpBytes: Uint8Array | null = null;
  let unrealReport: ReturnType<typeof parseUnrealCrashReport> = null;
  const attachments: Array<{ filename: string; contentType: string; bytes: Uint8Array; sanitized: boolean }> = [];
  const usedFilenames = new Set<string>();
  let attachmentTotalBytes = 0;
  let sessionsRecorded = 0;
  let feedbackRecorded = 0;

  for (let i = 0; i < parsed.items.length; i += 1) {
    const item = parsed.items[i]!;
    const itemType = item.header.type.toLowerCase();

    if (itemType === "event") {
      if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "event アイテムが 1MiB の上限を超えています。");
      }
      if (eventPayloads.length >= MAX_EVENTS_PER_ENVELOPE) continue;
      try {
        const json = JSON.parse(utf8Decoder.decode(item.payload));
        if (json && typeof json === "object" && !Array.isArray(json)) {
          eventPayloads.push(json as Record<string, unknown>);
        }
      } catch {
      }
    } else if (itemType === "feedback") {
      if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "feedback アイテムが 1MiB の上限を超えています。");
      }
      if (feedbackPayloads.length >= MAX_EVENTS_PER_ENVELOPE) continue;
      try {
        const json = JSON.parse(utf8Decoder.decode(item.payload));
        if (json && typeof json === "object" && !Array.isArray(json)) {
          feedbackPayloads.push(json as Record<string, unknown>);
        }
      } catch {
      }
    } else if (itemType === "session") {
      const delta = parseSentrySessionItem(item.payload);
      if (delta) {
        await recordReleaseSessionDelta(env, scope, delta, receivedAt);
        sessionsRecorded += 1;
      }
    } else if (itemType === "sessions") {
      const delta = parseSentrySessionsAggregateItem(item.payload);
      if (delta) {
        await recordReleaseSessionDelta(env, scope, delta, receivedAt);
        sessionsRecorded += 1;
      }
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
  } else if (unrealReport) {
    const serverEventId = crypto.randomUUID();
    const frames = parseStackFrames(unrealReport.callStack, "UnrealCrash", unrealReport.errorMessage);
    const synthesized: NormalizedSentryEvent = {
      eventId: serverEventId,
      externalId: normalizeSentryExternalId(parsed.header.event_id, serverEventId),
      externalRevision: 1,
      occurrences: 1,
      engine: "unreal",
      engineVersion: unrealReport.engineVersion,
      gameVersion: unrealReport.buildVersion,
      environment: "production",
      level: "fatal",
      handled: false,
      errorName: "UnrealCrash",
      message: unrealReport.errorMessage,
      stack: unrealReport.callStack,
      frames,
      threads: [],
      context: sanitizeEngineContext({
        ...(unrealReport.engineVersion ? { engineVersion: unrealReport.engineVersion } : {}),
        ...(unrealReport.gpuBrand ? { gpu: unrealReport.gpuBrand } : {}),
      }),
      breadcrumbs: [],
      fullBreadcrumbs: [],
      tags: {},
      contexts: {
        unreal: { engineVersion: unrealReport.engineVersion, buildVersion: unrealReport.buildVersion },
        gpu: unrealReport.gpuBrand ? { name: unrealReport.gpuBrand } : {},
      },
      customContexts: {},
      debugMetaImages: [],
      debugIdByFilename: new Map(),
      missingDebugIds: [],
      symbolicationStatus: minidumpBytes ? "pending" : "not_needed",
      crashCategory: classifyCrashCategory({
        engine: "unreal",
        errorName: "UnrealCrash",
        message: unrealReport.errorMessage,
        frames,
        hasMinidump: Boolean(minidumpBytes),
      }),
      osName: unrealReport.platformName,
      osVersion: "",
      gpuName: unrealReport.gpuBrand,
      platform: unrealReport.platformName || "Windows",
      userAgent: meta.fallbackUserAgent ?? "",
      occurredAt: receivedAt,
      hasMinidump: Boolean(minidumpBytes),
    };
    lastResult = await storeNormalizedEvent(env, scope, synthesized, {
      receivedAt,
      minidumpBytes,
      attachments,
      waitUntil: meta.waitUntil,
    });
  } else if (minidumpBytes) {
    const serverEventId = crypto.randomUUID();
    const synthesized: NormalizedSentryEvent = {
      eventId: serverEventId,
      externalId: normalizeSentryExternalId(parsed.header.event_id, serverEventId),
      externalRevision: 1,
      occurrences: 1,
      engine: "custom",
      engineVersion: "",
      gameVersion: "",
      environment: "production",
      level: "fatal",
      handled: false,
      errorName: "NativeCrash",
      message: "Minidump crash report received (pending symbolication)",
      stack: "",
      frames: [],
      threads: [],
      context: {},
      breadcrumbs: [],
      fullBreadcrumbs: [],
      tags: {},
      contexts: {},
      customContexts: {},
      debugMetaImages: [],
      debugIdByFilename: new Map(),
      missingDebugIds: [],
      symbolicationStatus: "pending",
      crashCategory: "native_crash",
      osName: "",
      osVersion: "",
      gpuName: "",
      platform: "",
      userAgent: meta.fallbackUserAgent ?? "",
      occurredAt: receivedAt,
      hasMinidump: true,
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
      if (t === "event") {
        if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
          throw new ApiError(413, "EVENT_TOO_LARGE", "event アイテムが 1MiB の上限を超えています。");
        }
        hasEvent = true;
      } else if (t === "feedback") {
        if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
          throw new ApiError(413, "EVENT_TOO_LARGE", "feedback アイテムが 1MiB の上限を超えています。");
        }
        hasFeedback = true;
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

  const isSessionOnly = kind === "sentry_envelope"
    && hasSession
    && !hasEvent
    && !hasFeedback
    && !hasMinidump
    && !hasUnrealReport
    && !hasAttachment;

  const isFeedbackOnly = kind === "sentry_envelope"
    && hasFeedback
    && !hasEvent
    && !hasSession
    && !hasMinidump
    && !hasUnrealReport
    && !hasAttachment
    && bytes.byteLength <= INLINE_JSON_MAX_BYTES;

  if (isSessionOnly && parsedEnvelope) {
    let sampleScale = 1;
    let skipMetrics = false;
    if (env.DB) {
      const leaseOk = await acquireIsolateLease(env.DB, {
        metric: "stored_events",
        limit: storedEventLimit,
        blockSize: 500,
        nowMs: receivedAt,
      });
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
    let sessionsRecorded = 0;
    for (const item of parsedEnvelope.items) {
      const itemType = item.header.type.toLowerCase();
      if (itemType === "session") {
        const delta = parseSentrySessionItem(item.payload);
        if (delta) {
          await recordReleaseSessionDelta(env, scope, delta, receivedAt, { skipMetrics, scale: sampleScale });
          sessionsRecorded += 1;
        }
      } else if (itemType === "sessions") {
        const delta = parseSentrySessionsAggregateItem(item.payload);
        if (delta) {
          await recordReleaseSessionDelta(env, scope, delta, receivedAt, { skipMetrics, scale: sampleScale });
          sessionsRecorded += 1;
        }
      }
    }
    const responseId = normalizeSentryExternalId(parsedEnvelope.header.event_id, crypto.randomUUID());
    return { id: responseId, queued: false, sessionsRecorded };
  }

  if (isFeedbackOnly) {
    return processSentryEnvelopeBytes(env, scope, bytes, {
      receivedAt,
      fallbackUserAgent: meta.userAgent,
      waitUntil: meta.waitUntil,
    });
  }

  const isHeavyPayload = hasMinidump
    || hasUnrealReport
    || hasAttachment
    || bytes.byteLength > INLINE_JSON_MAX_BYTES;

  if (isHeavyPayload && env.CLIP_INGEST_RAW && env.CLIP_INGEST_QUEUE) {
    let reservedRawBytes = 0;
    if (env.DB) {
      const projectQueueAllowed = await acquireIsolateLease(env.DB, {
        metric: `queue_msgs:${scope.projectId}`,
        limit: projectQueueLimit,
        blockSize: 25,
        nowMs: receivedAt,
      });
      const queueAllowed = projectQueueAllowed && await acquireIsolateLease(env.DB, {
        metric: "queue_msgs",
        limit: queueLimit,
        blockSize: 50,
        nowMs: receivedAt,
      });
      const r2PutAllowed = queueAllowed && await acquireIsolateLease(env.DB, {
        metric: "r2_puts",
        limit: r2PutLimit,
        blockSize: 100,
        nowMs: receivedAt,
      });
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
    const storedAllowed = await acquireIsolateLease(env.DB, {
      metric: "stored_events",
      limit: storedEventLimit,
      blockSize: 500,
      nowMs: receivedAt,
    });
    if (!storedAllowed) {
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "本日のエラー受付上限に達しました。しばらくしてから再送してください。",
        { sentryRateLimits: "600:default", retryAfter: "60" },
      );
    }
  }

  if (kind === "sentry_envelope") {
    return processSentryEnvelopeBytes(env, scope, bytes, {
      receivedAt,
      fallbackUserAgent: meta.userAgent,
      waitUntil: meta.waitUntil,
    });
  }
  return processSentryStoreBytes(env, scope, bytes, {
    receivedAt,
    fallbackUserAgent: meta.userAgent,
    waitUntil: meta.waitUntil,
  });
}

const QUEUE_MAX_RETRIES = 1; // Matches wrangler.jsonc queues.consumers[0].max_retries
const QUEUE_MAX_ATTEMPTS = QUEUE_MAX_RETRIES + 1;

async function deleteRawEnvelopeBestEffort(
  env: Pick<ClipEnv, "DB" | "CLIP_INGEST_RAW">,
  rawKey: string,
  sizeBytes = 0,
): Promise<void> {
  if (!env.CLIP_INGEST_RAW || !rawKey) return;
  try {
    let releaseBytes = Math.max(0, Math.floor(sizeBytes));
    if (releaseBytes === 0 && typeof env.CLIP_INGEST_RAW.head === "function") {
      const head = await env.CLIP_INGEST_RAW.head(rawKey).catch(() => null);
      if (head && typeof head.size === "number" && head.size > 0) {
        releaseBytes = head.size;
      }
    }
    await env.CLIP_INGEST_RAW.delete(rawKey);
    if (releaseBytes > 0 && env.DB) {
      await releaseR2Bytes(env.DB, "ingest_raw", releaseBytes);
    }
  } catch {
  }
}

export async function handleIngestQueueBatch(
  batch: MessageBatch<IngestQueueMessage>,
  env: ClipEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise);
  for (const message of batch.messages) {
    const payload = message.body;
    let objSizeBytes = 0;
    try {
      if (!env.CLIP_INGEST_RAW) {
        message.ack();
        continue;
      }
      const obj = await env.CLIP_INGEST_RAW.get(payload.rawKey);
      if (!obj) {
        message.ack();
        continue;
      }
      objSizeBytes = typeof obj.size === "number" ? obj.size : 0;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (objSizeBytes === 0) objSizeBytes = bytes.byteLength;
      const scope: ProjectScope = { circleId: payload.circleId, projectId: payload.projectId };
      if (payload.kind === "sentry_envelope") {
        await processSentryEnvelopeBytes(env, scope, bytes, {
          receivedAt: payload.receivedAt,
          fallbackUserAgent: payload.userAgent,
          waitUntil,
        });
      } else {
        await processSentryStoreBytes(env, scope, bytes, {
          receivedAt: payload.receivedAt,
          fallbackUserAgent: payload.userAgent,
          waitUntil,
        });
      }
      await deleteRawEnvelopeBestEffort(env, payload.rawKey, objSizeBytes);
      message.ack();
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        await deleteRawEnvelopeBestEffort(env, payload?.rawKey, objSizeBytes);
        message.ack();
      } else {
        const attempts = typeof message.attempts === "number" ? message.attempts : 1;
        if (attempts >= QUEUE_MAX_ATTEMPTS) {
          await deleteRawEnvelopeBestEffort(env, payload?.rawKey, objSizeBytes);
        }
        message.retry();
      }
    }
  }
}

function buildTestErrorSample(engine: EngineId, t: number): IngestEventInput {
  switch (engine) {
    case "tyrano":
      return {
        engine: "tyrano",
        engineVersion: "520",
        gameVersion: "1.0.0",
        error: {
          name: "ReferenceError",
          message: "sampleFlag is not defined (Clip テスト送信)",
          stack: "ReferenceError: sampleFlag is not defined (Clip テスト送信)\n    at eval (data/scenario/chapter01.ks:42:5)\n    at Object.start (tyrano/libs/kag.tag.js:812:14)",
        },
        context: {
          scenario: "chapter01.ks",
          label: "opening",
          tagName: "eval",
          tagIndex: 18,
          line: 42,
        },
        breadcrumbs: [
          { t: t - 4000, category: "tag", message: "[jump] chapter01.ks *opening", data: { scenario: "first.ks", storage: "chapter01.ks" } },
          { t: t - 1500, category: "tag", message: "[bg] room_night.jpg", data: { scenario: "chapter01.ks" } },
          { t: t - 200, category: "tag", message: "[eval]", data: { scenario: "chapter01.ks" } },
        ],
        environment: { platform: "Windows", userAgent: "Clip Test Sender (TyranoScript)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
    case "unity":
      return {
        engine: "unity",
        engineVersion: "2022.3.40f1",
        gameVersion: "1.0.0",
        error: {
          name: "NullReferenceException",
          message: "Object reference not set to an instance of an object (Clip テスト送信)",
          stack: "PlayerController.TakeDamage () (at Assets/Scripts/PlayerController.cs:42)\nEnemyHitbox.OnTriggerEnter2D () (at Assets/Scripts/EnemyHitbox.cs:27)",
        },
        context: {
          scene: "Stage01_Forest",
          object: "Player",
          script: "Assets/Scripts/PlayerController.cs",
        },
        breadcrumbs: [
          { t: t - 4000, category: "scene", message: "LoadScene Stage01_Forest" },
          { t: t - 500, category: "combat", message: "EnemyHitbox triggered on Player" },
        ],
        environment: { platform: "Windows", userAgent: "Clip Test Sender (Unity)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
    case "godot":
      return {
        engine: "godot",
        engineVersion: "4.3",
        gameVersion: "1.0.0",
        error: {
          name: "GDScriptError",
          message: "Invalid get index 'hp' (on base: 'null instance') (Clip テスト送信)",
          stack: "res://scripts/player.gd:42 - at function: _physics_process\nres://scenes/stage_01.gd:19 - at function: _on_enemy_hit",
        },
        context: {
          scene: "res://scenes/stage_01.tscn",
          node: "Player",
          script: "res://scripts/player.gd",
        },
        breadcrumbs: [
          { t: t - 3500, category: "scene", message: "change_scene_to_file res://scenes/stage_01.tscn" },
          { t: t - 400, category: "signal", message: "enemy_hit emitted" },
        ],
        environment: { platform: "Windows", userAgent: "Clip Test Sender (Godot)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
    case "unreal":
      return {
        engine: "unreal",
        engineVersion: "5.4",
        gameVersion: "1.0.0",
        error: {
          name: "EnsureFailed",
          message: "Ensure condition failed: TargetActor != nullptr (Clip テスト送信)",
          stack: "AMyHeroCharacter::Interact() [Source/MyGame/MyHeroCharacter.cpp:88]\nAMyPlayerController::InputInteract() [Source/MyGame/MyPlayerController.cpp:134]",
        },
        context: {
          level: "L_ForestEntrance",
          object: "BP_Hero",
          script: "Source/MyGame/MyHeroCharacter.cpp",
        },
        breadcrumbs: [
          { t: t - 4200, category: "level", message: "OpenLevel L_ForestEntrance" },
          { t: t - 300, category: "input", message: "Interact pressed" },
        ],
        environment: { platform: "Windows", userAgent: "Clip Test Sender (Unreal Engine)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
    case "web":
      return {
        engine: "web",
        engineVersion: "HTML5",
        gameVersion: "1.0.0",
        error: {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'score') (Clip テスト送信)",
          stack: "TypeError: Cannot read properties of undefined (reading 'score') (Clip テスト送信)\n    at renderHud (src/ui/hud.ts:29:14)\n    at tick (src/game/loop.ts:61:5)",
        },
        context: {
          route: "/play/stage-1",
          script: "src/ui/hud.ts",
        },
        breadcrumbs: [
          { t: t - 3000, category: "navigation", message: "enter /play/stage-1" },
          { t: t - 250, category: "ui", message: "renderHud" },
        ],
        environment: { platform: "Web", userAgent: "Clip Test Sender (Web)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
    case "custom":
      return {
        engine: "custom",
        engineVersion: "custom",
        gameVersion: "1.0.0",
        error: {
          name: "RuntimeError",
          message: "Unexpected state in battle loop (Clip テスト送信)",
          stack: "at update_battle (src/battle.py:64)",
        },
        context: {
          scene: "BattleLoop",
          script: "src/battle.py",
        },
        breadcrumbs: [
          { t: t - 1200, category: "state", message: "enter BattleLoop" },
        ],
        environment: { platform: "Windows", userAgent: "Clip Test Sender (Custom)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
    default:
      return {
        engine: "rpgmaker",
        engineVersion: "1.8.1",
        gameVersion: "1.0.0",
        error: {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'hp') (Clip テスト送信)",
          stack: "TypeError: Cannot read properties of undefined (reading 'hp') (Clip テスト送信)\n    at Game_Interpreter.command355 (js/plugins/SampleBattle.js:84:19)\n    at Game_Interpreter.executeCommand (js/rmmz_objects.js:9124:22)",
        },
        context: {
          makerName: "MZ",
          scene: "Scene_Map",
          mapId: 7,
          mapName: "森の入口",
          eventId: 4,
          commonEventId: 0,
        },
        breadcrumbs: [
          { t: t - 5000, category: "scene", message: "goto Scene_Map", data: { scene: "Scene_Map" } },
          { t: t - 3000, category: "map", message: "Map 7 (森の入口)", data: { mapId: 7 } },
          { t: t - 500, category: "event", message: "Event 4", data: { eventId: 4 } },
        ],
        environment: { platform: "Windows", userAgent: "Clip Test Sender (RPG Maker MZ)" },
        reporterId: "00000000000000000000000000000001",
        occurredAt: t,
      };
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

export async function listIssues(
  db: D1Database,
  scope: ProjectScope,
  options: ListIssuesOptions = {},
): Promise<ListIssuesResult> {
  const status = options.status ?? "open";
  const sort = options.sort ?? "last_seen";
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);

  const where: string[] = ["circle_id = ?", "project_id = ?"];
  const params: (string | number)[] = [scope.circleId, scope.projectId];

  if (status !== "all") {
    where.push("status = ?");
    params.push(status);
  }
  if (options.engine) {
    where.push("engine = ?");
    params.push(options.engine);
  }
  if (options.environment?.trim()) {
    where.push("environment = ?");
    params.push(options.environment.trim());
  }
  if (options.crashCategory) {
    where.push("crash_category = ?");
    params.push(options.crashCategory);
  }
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
  if (options.os?.trim()) {
    const osPattern = `%${escapeLikePattern(options.os.trim().toLowerCase())}%`;
    where.push(
      `EXISTS (
        SELECT 1 FROM issue_facets f
        WHERE f.project_id = error_issues.project_id
          AND f.issue_id = error_issues.id
          AND f.facet_type = 'os'
          AND LOWER(f.facet_value) LIKE ? ESCAPE '\\'
      )`,
    );
    params.push(osPattern);
  }
  if (options.gpu?.trim()) {
    const gpuPattern = `%${escapeLikePattern(options.gpu.trim().toLowerCase())}%`;
    where.push(
      `EXISTS (
        SELECT 1 FROM issue_facets f
        WHERE f.project_id = error_issues.project_id
          AND f.issue_id = error_issues.id
          AND f.facet_type = 'gpu'
          AND LOWER(f.facet_value) LIKE ? ESCAPE '\\'
      )`,
    );
    params.push(gpuPattern);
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
  if (options.query?.trim()) {
    const pattern = `%${escapeLikePattern(options.query.trim())}%`;
    where.push("(plain_title LIKE ? ESCAPE '\\' OR plain_summary LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\' OR culprit LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const orderBy = sort === "occurrences"
    ? "occurrence_count DESC, last_seen_at DESC, id DESC"
    : sort === "users"
      ? "affected_users_count DESC, last_seen_at DESC, id DESC"
      : sort === "first_seen"
        ? "first_seen_at DESC, id DESC"
        : "last_seen_at DESC, id DESC";

  const whereSql = where.join(" AND ");
  const [rowsResult, totalResult, countsResult, enginesResult, envsResult, catsResult, facetsSummaryResult] = await db.batch([
    db.prepare(
      `SELECT ${ISSUE_SELECT_COLUMNS}
       FROM error_issues
       WHERE ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    ).bind(...params, limit + 1, offset),
    db.prepare(`SELECT COUNT(*) AS total FROM error_issues WHERE ${whereSql}`).bind(...params),
    db.prepare(
      `SELECT status, COUNT(*) AS count FROM error_issues
       WHERE circle_id = ? AND project_id = ? GROUP BY status`,
    ).bind(scope.circleId, scope.projectId),
    db.prepare(
      `SELECT DISTINCT engine FROM error_issues
       WHERE circle_id = ? AND project_id = ?`,
    ).bind(scope.circleId, scope.projectId),
    db.prepare(
      `SELECT DISTINCT environment FROM error_issues
       WHERE circle_id = ? AND project_id = ?`,
    ).bind(scope.circleId, scope.projectId),
    db.prepare(
      `SELECT DISTINCT crash_category FROM error_issues
       WHERE circle_id = ? AND project_id = ?`,
    ).bind(scope.circleId, scope.projectId),
    db.prepare(
      `SELECT facet_type, facet_value, SUM(occurrence_count) AS total_count
       FROM issue_facets
       WHERE project_id = ?
       GROUP BY facet_type, facet_value
       ORDER BY total_count DESC, facet_value ASC
       LIMIT 90`,
    ).bind(scope.projectId),
  ]);

  const rawRows = (rowsResult?.results ?? []) as IssueRow[];
  const hasMore = rawRows.length > limit;
  const items = rawRows.slice(0, limit).map(mapIssue);
  const total = Number(((totalResult?.results ?? [])[0] as { total?: number } | undefined)?.total ?? 0);
  const counts: Record<IssueStatus, number> = { open: 0, resolved: 0, ignored: 0 };
  for (const row of (countsResult?.results ?? []) as Array<{ status: IssueStatus; count: number }>) {
    if (row.status in counts) counts[row.status] = Number(row.count);
  }
  const engines = ((enginesResult?.results ?? []) as Array<{ engine: string }>)
    .map((row) => row.engine)
    .filter((value): value is EngineId => (ENGINES as readonly string[]).includes(value));
  const environments = ((envsResult?.results ?? []) as Array<{ environment: string | null }>)
    .map((row) => (row.environment || "production").trim())
    .filter(Boolean);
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

async function readIssueBreakdowns(
  db: D1Database,
  issueId: string,
): Promise<{
  versions: BreakdownEntry[];
  platforms: BreakdownEntry[];
  osBreakdown: BreakdownEntry[];
  gpuBreakdown: BreakdownEntry[];
  facets: IssueFacetBreakdown;
}> {
  const [batchRes, facets] = await Promise.all([
    db.batch([
      db.prepare(
        `SELECT COALESCE(NULLIF(game_version, ''), 'unknown') AS value, SUM(occurrences) AS count
         FROM error_events WHERE issue_id = ?
         GROUP BY value ORDER BY count DESC LIMIT 10`,
      ).bind(issueId),
      db.prepare(
        `SELECT COALESCE(NULLIF(platform, ''), 'unknown') AS value, SUM(occurrences) AS count
         FROM error_events WHERE issue_id = ?
         GROUP BY value ORDER BY count DESC LIMIT 10`,
      ).bind(issueId),
      db.prepare(
        `SELECT COALESCE(NULLIF(TRIM(os_name || CASE WHEN os_version <> '' THEN ' ' || os_version ELSE '' END), ''), NULLIF(platform, ''), 'unknown') AS value,
                SUM(occurrences) AS count
         FROM error_events WHERE issue_id = ?
         GROUP BY value ORDER BY count DESC LIMIT 10`,
      ).bind(issueId),
      db.prepare(
        `SELECT gpu_name AS value, SUM(occurrences) AS count
         FROM error_events WHERE issue_id = ? AND gpu_name <> ''
         GROUP BY gpu_name ORDER BY count DESC LIMIT 10`,
      ).bind(issueId),
    ]),
    readIssueFacets(db, issueId),
  ]);
  const [versionsRes, platformsRes, osRes, gpuRes] = batchRes;
  const toEntries = (res: D1Result<unknown> | undefined) =>
    ((res?.results ?? []) as Array<{ value: string; count: number }>).map((r) => ({
      value: r.value,
      count: Number(r.count),
    }));
  const versions = facets.version.length > 0 ? [...facets.version] : toEntries(versionsRes);
  const osBreakdown = facets.os.length > 0 ? [...facets.os] : toEntries(osRes);
  const gpuBreakdown = facets.gpu.length > 0 ? [...facets.gpu] : toEntries(gpuRes);
  return {
    versions,
    platforms: toEntries(platformsRes),
    osBreakdown,
    gpuBreakdown,
    facets,
  };
}

async function readIssueHourlyStats(
  db: D1Database,
  issueId: string,
): Promise<{ hourlyTrend: HourlyTrendPoint[]; totalSampledDropped: number }> {
  const nowMs = now();
  const sinceHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
  const [trendRes, droppedRes] = await db.batch([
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
  ]);
  const rows = (trendRes?.results ?? []) as Array<{ bucket_hour: number; occurrences: number; sampled_dropped: number }>;
  const totalSampledDropped = Number(((droppedRes?.results ?? [])[0] as { total_dropped?: number } | undefined)?.total_dropped ?? 0);
  return {
    hourlyTrend: buildZeroFilledHourlyTrend(nowMs, rows, 24),
    totalSampledDropped,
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

export async function getIssueDetail(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  eventLimit = 10,
  eventsBucket?: R2Bucket,
): Promise<IssueDetail> {
  const clampedLimit = Math.min(Math.max(eventLimit, 1), 50);
  const row = await db.prepare(
    `SELECT ${ISSUE_SELECT_COLUMNS}
     FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(issueId, scope.circleId, scope.projectId).first<IssueRow>();

  if (!row) {
    throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  }

  const [eventsRes, breakdowns, hourlyStats] = await Promise.all([
    db.prepare(
      `SELECT ${EVENT_SELECT_COLUMNS}
       FROM error_events
       WHERE issue_id = ? AND project_id = ?
       ORDER BY received_at DESC, id DESC
       LIMIT ?`,
    ).bind(issueId, scope.projectId, clampedLimit).all<EventRow>(),
    readIssueBreakdowns(db, issueId),
    readIssueHourlyStats(db, issueId),
  ]);

  const issue = mapIssue(row);
  const rawEvents = eventsRes.results;
  const latestFullEvent = rawEvents[0]?.r2_event_key
    ? await loadFullEventFromR2(eventsBucket, rawEvents[0].r2_event_key)
    : null;
  const events = rawEvents.map((ev, index) => mapEvent(ev, index === 0 ? latestFullEvent : undefined));
  const aiContext = formatIssueForAi(issue, events[0] ?? null, breakdowns.versions, breakdowns.platforms);

  return {
    issue,
    events,
    versions: breakdowns.versions,
    platforms: breakdowns.platforms,
    osBreakdown: breakdowns.osBreakdown,
    gpuBreakdown: breakdowns.gpuBreakdown,
    facets: breakdowns.facets,
    hourlyTrend: hourlyStats.hourlyTrend,
    totalSampledDropped: hourlyStats.totalSampledDropped,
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
  const exists = await db.prepare(
    "SELECT 1 FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(issueId, scope.circleId, scope.projectId).first();
  if (!exists) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");

  const clamped = Math.min(Math.max(limit, 1), 50);
  const rows = (await db.prepare(
    `SELECT ${EVENT_SELECT_COLUMNS}
     FROM error_events
     WHERE issue_id = ? AND project_id = ?
     ORDER BY received_at DESC, id DESC
     LIMIT ? OFFSET ?`,
  ).bind(issueId, scope.projectId, clamped + 1, Math.max(offset, 0)).all<EventRow>()).results;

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

export async function getEventAttachmentPreview(
  env: StoreEnv,
  scope: ProjectScope,
  eventId: string,
  filename: string,
  maxBytes = ATTACHMENT_PREVIEW_MAX_BYTES,
): Promise<AttachmentPreviewResult> {
  const row = await env.DB.prepare(
    "SELECT attachments_json FROM error_events WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(eventId, scope.circleId, scope.projectId).first<{ attachments_json: string | null }>();
  if (!row) throw new ApiError(404, "EVENT_NOT_FOUND", "エラーイベントが見つかりません。");

  const attachments = parseJsonSafe<EventAttachmentMeta[]>(row.attachments_json, []);
  const target = attachments.find((att) => att.filename === filename);
  if (!target) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
  if (!isTextPreviewableAttachment(target)) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "テキスト形式の添付ファイルのみプレビューできます。バイナリファイルはダウンロードしてください。");
  }
  if (!env.CLIP_EVENTS) throw new ApiError(503, "ATTACHMENT_STORAGE_UNAVAILABLE", "添付ストレージが利用できません。");

  const obj = await env.CLIP_EVENTS.get(target.r2Key);
  if (!obj) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");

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
  if (detail.osBreakdown.length > 0) {
    mdLines.push(`- **OS Breakdown**: ${detail.osBreakdown.slice(0, 5).map((b) => `${b.value} (${b.count})`).join(", ")}`);
  }
  if (detail.gpuBreakdown.length > 0) {
    mdLines.push(`- **GPU Breakdown**: ${detail.gpuBreakdown.slice(0, 5).map((b) => `${b.value} (${b.count})`).join(", ")}`);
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
  if (Object.keys(tags).length > 0) {
    const tagsJson = JSON.stringify(tags, null, 2);
    const fence = markdownCodeFence(tagsJson);
    mdLines.push("", "## Tags", `${fence}json`, tagsJson, fence);
  }
  if (Object.keys(customContexts).length > 0) {
    const ctxJson = JSON.stringify(customContexts, null, 2);
    const fence = markdownCodeFence(ctxJson);
    mdLines.push("", "## Custom Contexts", `${fence}json`, ctxJson, fence);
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
  const row = await env.DB.prepare(
    "SELECT attachments_json FROM error_events WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(eventId, scope.circleId, scope.projectId).first<{ attachments_json: string | null }>();
  if (!row) throw new ApiError(404, "EVENT_NOT_FOUND", "エラーイベントが見つかりません。");

  const attachments = parseJsonSafe<EventAttachmentMeta[]>(row.attachments_json, []);
  const target = attachments.find((att) => att.filename === filename);
  if (!target) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
  if (!env.CLIP_EVENTS) throw new ApiError(503, "ATTACHMENT_STORAGE_UNAVAILABLE", "添付ストレージが利用できません。");

  const obj = await env.CLIP_EVENTS.get(target.r2Key);
  if (!obj) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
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
  ).bind(issueId, scope.projectId).all<{
    r2_event_key: string | null;
    r2_minidump_key: string | null;
    r2_event_bytes: number | null;
    r2_minidump_bytes: number | null;
    attachments_json: string | null;
  }>()).results;

  const stmts: D1PreparedStatement[] = [
    ...enqueueR2DeletionStatements(db, collectEventR2DeletionEntries(eventRows), now()),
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
  options: {
    status?: IssueStatus | "all";
    environment?: string;
    query?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<FeedbackListResponse> {
  const status = options.status ?? "open";
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);

  const filterWhere = ["circle_id = ?", "project_id = ?"];
  const filterParams: (string | number)[] = [scope.circleId, scope.projectId];
  if (options.environment?.trim()) {
    filterWhere.push("environment = ?");
    filterParams.push(options.environment.trim());
  }
  if (options.query?.trim()) {
    const pattern = `%${options.query.trim().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    filterWhere.push(
      "(message LIKE ? ESCAPE '\\' OR contact_name LIKE ? ESCAPE '\\' OR game_version LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\' OR contexts_json LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')",
    );
    filterParams.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const listWhere = [...filterWhere];
  const listParams: (string | number)[] = [...filterParams];
  if (status !== "all") {
    listWhere.push("status = ?");
    listParams.push(status);
  }

  const [rowsRes, totalRes, countsRes, envsRes] = await db.batch([
    db.prepare(
      `SELECT ${FEEDBACK_SELECT_COLUMNS}
       FROM feedback_reports
       WHERE ${listWhere.join(" AND ")}
       ORDER BY received_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    ).bind(...listParams, limit + 1, offset),
    db.prepare(
      `SELECT COUNT(*) AS total FROM feedback_reports WHERE ${listWhere.join(" AND ")}`,
    ).bind(...listParams),
    db.prepare(
      `SELECT status, COUNT(*) AS count
       FROM feedback_reports
       WHERE circle_id = ? AND project_id = ?
       GROUP BY status`,
    ).bind(scope.circleId, scope.projectId),
    db.prepare(
      `SELECT DISTINCT environment FROM feedback_reports
       WHERE circle_id = ? AND project_id = ?`,
    ).bind(scope.circleId, scope.projectId),
  ]);

  const rawRows = (rowsRes?.results ?? []) as FeedbackRow[];
  const hasMore = rawRows.length > limit;
  const items = rawRows.slice(0, limit).map(mapFeedback);
  const total = Number(((totalRes?.results ?? [])[0] as { total?: number } | undefined)?.total ?? 0);
  const counts: Record<IssueStatus, number> = { open: 0, resolved: 0, ignored: 0 };
  for (const row of (countsRes?.results ?? []) as Array<{ status: IssueStatus; count: number }>) {
    if (row.status in counts) counts[row.status] = Number(row.count);
  }
  const environments = ((envsRes?.results ?? []) as Array<{ environment: string | null }>)
    .map((r) => (r.environment || "production").trim())
    .filter(Boolean);

  return {
    items,
    total,
    counts,
    environments: [...new Set(environments)],
    hasMore,
    securityNote: UNTRUSTED_FEEDBACK_DATA_NOTE,
  };
}

export async function getFeedbackDetail(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
): Promise<FeedbackReportDetail> {
  const row = await db.prepare(
    `SELECT ${FEEDBACK_SELECT_COLUMNS}
     FROM feedback_reports
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow>();

  if (!row) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }

  const feedback = mapFeedback(row);
  let linkedIssue: FeedbackLinkedIssue | null = null;
  if (feedback.associatedEventId) {
    const issueRow = await db.prepare(
      `SELECT i.id, i.title, i.plain_title, i.status
       FROM error_events e
       JOIN error_issues i ON i.id = e.issue_id
       WHERE e.project_id = ? AND e.external_id = ?
       LIMIT 1`,
    ).bind(scope.projectId, feedback.associatedEventId).first<{
      id: string;
      title: string;
      plain_title: string | null;
      status: IssueStatus;
    }>();
    if (issueRow) {
      linkedIssue = {
        id: issueRow.id,
        title: issueRow.title,
        plainTitle: issueRow.plain_title?.trim() || issueRow.title,
        status: issueRow.status,
      };
    }
  }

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
  const existing = await db.prepare(
    `SELECT ${FEEDBACK_SELECT_COLUMNS}
     FROM feedback_reports
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow>();
  if (!existing) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }

  const nextStatus = patch.status ?? existing.status;
  const nextNote = patch.note !== undefined ? patch.note.slice(0, 4000) : existing.note;
  const at = now();

  await db.prepare(
    `UPDATE feedback_reports
     SET status = ?, note = ?, updated_at = ?
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(nextStatus, nextNote, at, feedbackId, scope.circleId, scope.projectId).run();

  const updated = await db.prepare(
    `SELECT ${FEEDBACK_SELECT_COLUMNS}
     FROM feedback_reports
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow>();
  if (!updated) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }
  return mapFeedback(updated);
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

export async function deleteAccountDeletedData(
  env: Pick<ClipEnv, "DB">,
  input: AccountDeletionEvent,
): Promise<AccountDeletionSummary> {
  const deletedAt = now();

  if (input.type === "work.deleted") {
    const mismatchRows = await env.DB.batch<{ circle_id: string }>([
      env.DB.prepare("SELECT circle_id FROM project_settings WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
      env.DB.prepare("SELECT circle_id FROM error_issues WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
      env.DB.prepare("SELECT circle_id FROM error_events WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
      env.DB.prepare("SELECT circle_id FROM debug_files WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
      env.DB.prepare("SELECT circle_id FROM feedback_reports WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
      env.DB.prepare("SELECT circle_id FROM project_keys WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
      env.DB.prepare("SELECT circle_id FROM releases WHERE project_id = ? AND circle_id <> ? LIMIT 1").bind(input.workId, input.circleId),
    ]);
    if (mismatchRows.some((res) => (res.results ?? []).length > 0)) {
      throw new ApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
    }

    const [eventRowsRes, debugFileRowsRes, chunkRowsRes, issueCountRes] = await Promise.all([
      env.DB.prepare(
        `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
         FROM error_events WHERE project_id = ? AND circle_id = ?`,
      ).bind(input.workId, input.circleId).all<{
        r2_event_key: string | null;
        r2_minidump_key: string | null;
        r2_event_bytes: number | null;
        r2_minidump_bytes: number | null;
        attachments_json: string | null;
      }>(),
      env.DB.prepare(
        "SELECT r2_key, size_bytes FROM debug_files WHERE project_id = ? AND circle_id = ?",
      ).bind(input.workId, input.circleId).all<{ r2_key: string; size_bytes: number }>(),
      env.DB.prepare(
        "SELECT r2_key, size_bytes FROM symbol_upload_chunks WHERE project_id = ?",
      ).bind(input.workId).all<{ r2_key: string; size_bytes: number }>(),
      env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM error_issues WHERE project_id = ? AND circle_id = ?",
      ).bind(input.workId, input.circleId).first<{ cnt: number }>(),
    ]);

    const r2Entries = [
      ...collectEventR2DeletionEntries(eventRowsRes.results),
      ...debugFileRowsRes.results.map((row) => ({
        bucket: "symbols" as const,
        r2Key: row.r2_key,
        sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)),
      })),
      ...chunkRowsRes.results.map((row) => ({
        bucket: "symbols" as const,
        r2Key: row.r2_key,
        sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)),
      })),
    ];

    const enqueueStmts = enqueueR2DeletionStatements(env.DB, r2Entries, deletedAt);
    await runDeletionBatch(env.DB, enqueueStmts);

    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM error_issue_reporters
         WHERE issue_id IN (SELECT id FROM error_issues WHERE project_id = ? AND circle_id = ?)`,
      ).bind(input.workId, input.circleId),
      env.DB.prepare(
        `DELETE FROM issue_facets
         WHERE project_id = ? OR issue_id IN (SELECT id FROM error_issues WHERE project_id = ? AND circle_id = ?)`,
      ).bind(input.workId, input.workId, input.circleId),
      env.DB.prepare(
        `DELETE FROM issue_hourly_buckets
         WHERE project_id = ? OR issue_id IN (SELECT id FROM error_issues WHERE project_id = ? AND circle_id = ?)`,
      ).bind(input.workId, input.workId, input.circleId),
      env.DB.prepare("DELETE FROM issue_spike_windows WHERE project_id = ?").bind(input.workId),
      env.DB.prepare("DELETE FROM error_events WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
      env.DB.prepare("DELETE FROM error_issues WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
      env.DB.prepare("DELETE FROM feedback_reports WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
      env.DB.prepare("DELETE FROM debug_files WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
      env.DB.prepare("DELETE FROM symbol_upload_chunks WHERE project_id = ?").bind(input.workId),
      env.DB.prepare("DELETE FROM releases WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
      env.DB.prepare("DELETE FROM session_dedup WHERE project_id = ?").bind(input.workId),
      env.DB.prepare("DELETE FROM project_keys WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
      env.DB.prepare("DELETE FROM project_settings WHERE project_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
    ]);

    return {
      deletedIssues: Number(issueCountRes?.cnt ?? 0),
      deletedEvents: eventRowsRes.results.length,
      deletedDebugFiles: debugFileRowsRes.results.length,
      queuedR2Deletions: enqueueStmts.length,
    };
  }

  const [projSettingsIds, issueProjIds, eventProjIds, feedbackProjIds, debugProjIds, releaseProjIds, keyProjIds] =
    await env.DB.batch<{ project_id: string }>([
      env.DB.prepare("SELECT DISTINCT project_id FROM project_settings WHERE circle_id = ?").bind(input.circleId),
      env.DB.prepare("SELECT DISTINCT project_id FROM error_issues WHERE circle_id = ?").bind(input.circleId),
      env.DB.prepare("SELECT DISTINCT project_id FROM error_events WHERE circle_id = ?").bind(input.circleId),
      env.DB.prepare("SELECT DISTINCT project_id FROM feedback_reports WHERE circle_id = ?").bind(input.circleId),
      env.DB.prepare("SELECT DISTINCT project_id FROM debug_files WHERE circle_id = ?").bind(input.circleId),
      env.DB.prepare("SELECT DISTINCT project_id FROM releases WHERE circle_id = ?").bind(input.circleId),
      env.DB.prepare("SELECT DISTINCT project_id FROM project_keys WHERE circle_id = ?").bind(input.circleId),
    ]);

  const ownerAndProjectIds = new Set<string>([input.circleId]);
  for (const res of [projSettingsIds, issueProjIds, eventProjIds, feedbackProjIds, debugProjIds, releaseProjIds, keyProjIds]) {
    if (!res) continue;
    for (const row of res.results ?? []) {
      if (row.project_id) ownerAndProjectIds.add(row.project_id);
    }
  }
  const projectIdList = [...ownerAndProjectIds];

  const [eventRowsRes, debugFileRowsRes, issueCountRes] = await Promise.all([
    env.DB.prepare(
      `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events WHERE circle_id = ?`,
    ).bind(input.circleId).all<{
      r2_event_key: string | null;
      r2_minidump_key: string | null;
      r2_event_bytes: number | null;
      r2_minidump_bytes: number | null;
      attachments_json: string | null;
    }>(),
    env.DB.prepare(
      "SELECT r2_key, size_bytes FROM debug_files WHERE circle_id = ?",
    ).bind(input.circleId).all<{ r2_key: string; size_bytes: number }>(),
    env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM error_issues WHERE circle_id = ?",
    ).bind(input.circleId).first<{ cnt: number }>(),
  ]);

  const chunkEntries: Array<{ bucket: BudgetR2Bucket; r2Key: string; sizeBytes: number }> = [];
  for (let i = 0; i < projectIdList.length; i += DELETION_BATCH_CHUNK) {
    const slice = projectIdList.slice(i, i + DELETION_BATCH_CHUNK);
    const placeholders = slice.map(() => "?").join(", ");
    const rows = (await env.DB.prepare(
      `SELECT r2_key, size_bytes FROM symbol_upload_chunks WHERE project_id IN (${placeholders})`,
    ).bind(...slice).all<{ r2_key: string; size_bytes: number }>()).results;
    for (const row of rows) {
      chunkEntries.push({
        bucket: "symbols",
        r2Key: row.r2_key,
        sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)),
      });
    }
  }

  const r2Entries = [
    ...collectEventR2DeletionEntries(eventRowsRes.results),
    ...debugFileRowsRes.results.map((row) => ({
      bucket: "symbols" as const,
      r2Key: row.r2_key,
      sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)),
    })),
    ...chunkEntries,
  ];
  const enqueueStmts = enqueueR2DeletionStatements(env.DB, r2Entries, deletedAt);
  await runDeletionBatch(env.DB, enqueueStmts);

  const deleteStmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `DELETE FROM error_issue_reporters
       WHERE issue_id IN (SELECT id FROM error_issues WHERE circle_id = ?)`,
    ).bind(input.circleId),
    env.DB.prepare(
      `DELETE FROM issue_facets
       WHERE issue_id IN (SELECT id FROM error_issues WHERE circle_id = ?)`,
    ).bind(input.circleId),
    env.DB.prepare(
      `DELETE FROM issue_hourly_buckets
       WHERE issue_id IN (SELECT id FROM error_issues WHERE circle_id = ?)`,
    ).bind(input.circleId),
  ];

  for (let i = 0; i < projectIdList.length; i += DELETION_BATCH_CHUNK) {
    const slice = projectIdList.slice(i, i + DELETION_BATCH_CHUNK);
    const placeholders = slice.map(() => "?").join(", ");
    deleteStmts.push(
      env.DB.prepare(`DELETE FROM issue_facets WHERE project_id IN (${placeholders})`).bind(...slice),
      env.DB.prepare(`DELETE FROM issue_hourly_buckets WHERE project_id IN (${placeholders})`).bind(...slice),
      env.DB.prepare(`DELETE FROM issue_spike_windows WHERE project_id IN (${placeholders})`).bind(...slice),
      env.DB.prepare(`DELETE FROM symbol_upload_chunks WHERE project_id IN (${placeholders})`).bind(...slice),
      env.DB.prepare(`DELETE FROM session_dedup WHERE project_id IN (${placeholders})`).bind(...slice),
    );
  }

  deleteStmts.push(
    env.DB.prepare("DELETE FROM error_events WHERE circle_id = ?").bind(input.circleId),
    env.DB.prepare("DELETE FROM error_issues WHERE circle_id = ?").bind(input.circleId),
    env.DB.prepare("DELETE FROM feedback_reports WHERE circle_id = ?").bind(input.circleId),
    env.DB.prepare("DELETE FROM debug_files WHERE circle_id = ?").bind(input.circleId),
    env.DB.prepare("DELETE FROM releases WHERE circle_id = ?").bind(input.circleId),
    env.DB.prepare("DELETE FROM project_keys WHERE circle_id = ?").bind(input.circleId),
    env.DB.prepare("DELETE FROM project_settings WHERE circle_id = ?").bind(input.circleId),
  );

  await runDeletionBatch(env.DB, deleteStmts);

  return {
    deletedIssues: Number(issueCountRes?.cnt ?? 0),
    deletedEvents: eventRowsRes.results.length,
    deletedDebugFiles: debugFileRowsRes.results.length,
    queuedR2Deletions: enqueueStmts.length,
  };
}
