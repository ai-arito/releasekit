import {
  HOUR_MS,
  SESSION_DEDUP_HASH_CONTEXT,
  SESSION_DEDUP_TTL_MS,
  recordMetric,
  type IngestEnv,
  type ProjectScope,
  type ReleaseRow,
  type WaitUntilFn,
} from "./sentry-store-shared";
import { type SessionReleaseDelta } from "./sentry-envelope";
import { hmacSha256, now, sha256Hex } from "./crypto";
import { scrubPiiText, type HourlyTrendPoint, type ReleaseHealthSummary } from "./clip-sentry";
import { ApiError } from "./http";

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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function buildZeroFilledHourlyTrend(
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
  environment?: string,
): Promise<HourlyTrendPoint[]> {
  const nowMs = now();
  const rows = await projectTrendStatement(db, projectId, nowMs, hours, environment).all<TrendRow>();
  return buildZeroFilledHourlyTrend(nowMs, rows.results, hours);
}

export type TrendRow = { bucket_hour: number; occurrences: number; sampled_dropped: number };

function projectTrendStatement(db: D1Database, projectId: string, nowMs: number, hours: number, environment?: string) {
  const sinceHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS - (hours - 1) * HOUR_MS;
  if (environment?.trim()) {
    return db.prepare(
      `SELECT b.bucket_hour, SUM(b.occurrence_count) AS occurrences,
              SUM(b.sampled_dropped_count) AS sampled_dropped
       FROM issue_hourly_buckets b
       JOIN error_issues i ON i.id = b.issue_id AND i.project_id = b.project_id
       WHERE b.project_id = ? AND b.bucket_hour >= ?
         AND COALESCE(NULLIF(i.environment, ''), 'production') = ?
       GROUP BY b.bucket_hour ORDER BY b.bucket_hour ASC`,
    ).bind(projectId, sinceHour, environment.trim());
  }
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
         ${options.environment?.trim() ? "AND COALESCE(NULLIF(environment, ''), 'production') = ?" : ""}
       GROUP BY latest_version, COALESCE(NULLIF(environment, ''), 'production')`,
    ).bind(...params),
    ...(options.hourlyTrend ? [] : [projectTrendStatement(db, scope.projectId, nowMs, 24, options.environment)]),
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
