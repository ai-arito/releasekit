import { DEFAULT_DAILY_METRICS_LIMIT, acquireIsolateLease, type BudgetR2Bucket } from "./budget-governor";
import {
  ENGINES,
  buildPlainIssuePresentation,
  type Breadcrumb,
  type CrashCategory,
  type EngineContext,
  type EngineId,
  type ErrorEventRecord,
  type EventAttachmentMeta,
  type EventLevel,
  type FeedbackReportSummary,
  type FullEventPayload,
  type IssueStatus,
  type IssueSummary,
  type IssueSummarySource,
  type StackFrame,
  type SymbolicationStatus,
} from "./clip-sentry";
import { type ClipEnv } from "./types";
import { extractCustomContexts } from "./sentry-envelope";

export type ProjectScope = Readonly<{ circleId: string; projectId: string }>;

export const TOKEN_PREFIX = "clip_tok_";
export const TOKEN_DIGEST_CONTEXT = "clip-v2:ingest-token-digest";
export const DSN_KEY_DIGEST_CONTEXT = "clip-v3:dsn-key-digest";
export const REPORTER_HASH_CONTEXT = "clip-v2:reporter";
export const SESSION_DEDUP_HASH_CONTEXT = "clip-v3:session-dedup";
export const SESSION_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
export const tokenEncContext = (projectId: string) => `clip-v2:ingest-token:${projectId}`;
export const dsnKeyEncContext = (projectId: string) => `clip-v3:dsn-public-key:${projectId}`;

export const SOURCEMAP_MAX_BYTES = 20 * 1024 * 1024;
export const INLINE_JSON_MAX_BYTES = 131_072; // 128 KiB

export type EventDeletionRow = {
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

export type StoreEnv = Pick<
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

export type IngestEnv = Omit<StoreEnv, "ACCOUNT_ORIGIN">;

export type WaitUntilFn = (promise: Promise<unknown>) => void;

export type ProjectSettingsRow = {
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

export type ProjectKeyRow = {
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

export type ReleaseRow = {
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

export type IssueRow = {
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

export const ISSUE_SELECT_COLUMNS = `id, circle_id, project_id, engine, status, error_name, message, title,
  plain_title, plain_summary, ai_explained_at, ai_summary_source,
  culprit, sample_frames_json, sample_context_json, occurrence_count, event_count, affected_users_count,
  first_version, latest_version, first_seen_at, last_seen_at, resolved_at, note,
  grouping_version, crash_category, level, handled, environment,
  resolved_in_release, regressed_at, symbolication_status, missing_debug_ids_json`;

export type EventRow = {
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

export const EVENT_SELECT_COLUMNS = `id, issue_id, engine, engine_version, error_name, message, stack, frames_json,
  game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
  occurrences, occurred_at, received_at,
  environment, os_name, os_version, gpu_name, crash_category, level, handled,
  has_minidump, has_attachments, symbolication_status, r2_event_key, r2_minidump_key, attachments_json,
  tags_json, custom_contexts_json`;

export type FeedbackRow = {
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

export const FEEDBACK_SELECT_COLUMNS = `id, circle_id, project_id, external_id, associated_event_id,
  message, contact_name, contact_email, game_version, environment, engine,
  contexts_json, tags_json, status, note, occurred_at, received_at, created_at, updated_at`;

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapIssue(row: IssueRow): IssueSummary {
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

export function mapEvent(row: EventRow, fullEvent?: FullEventPayload | null): ErrorEventRecord {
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

export function mapFeedback(row: FeedbackRow): FeedbackReportSummary {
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

export async function recordMetric(env: IngestEnv, scope: ProjectScope, blobs: string[], doubles: number[]) {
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

export const HOUR_MS = 3_600_000;

export function escapeLikePattern(raw: string): string {
  return raw.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export type ListOptions = { status?: IssueStatus | "all"; environment?: string; query?: string; limit?: number; offset?: number };

export function projectList(db: D1Database, scope: ProjectScope, table: "error_issues" | "feedback_reports", options: ListOptions) {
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

export function summarizePage<Row, Item>(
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
