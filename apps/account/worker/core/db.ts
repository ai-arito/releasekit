import { ApiError } from "./http";
import { now, sha256 } from "./crypto";

export function isMissingRememberedBrowsersTable(error: unknown): boolean {
  return error instanceof Error
    && /(?:^|:\s*)no such table: remembered_browsers(?:$|:)/u.test(error.message);
}

export function positiveIntegerEnv(raw: string | undefined, name: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

export async function enforceBindingRateLimit(
  limiter: RateLimit,
  key: string,
  retryAfterSeconds = 60,
): Promise<void> {
  const { success } = await limiter.limit({ key });
  if (!success) {
    throw new ApiError(429, "RATE_LIMITED", "しばらく待ってからもう一度お試しください。", undefined, {
      "Retry-After": String(retryAfterSeconds),
    });
  }
}

export function utcDayKey(timestampMs = now()): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export async function reserveDailyBudget(
  db: D1Database,
  metric: string,
  units: number,
  limit: number,
  current = now(),
): Promise<boolean> {
  if (!Number.isSafeInteger(units) || units <= 0 || !Number.isSafeInteger(limit) || limit <= 0 || units > limit) {
    return false;
  }
  const day = utcDayKey(current);
  const result = await db.prepare(
    `INSERT INTO resource_daily_budgets (day, metric, used_units)
     VALUES (?, ?, ?)
     ON CONFLICT (day, metric)
     DO UPDATE SET used_units = used_units + excluded.used_units
     WHERE used_units + excluded.used_units <= ?`,
  ).bind(day, metric, units, limit).run();
  return result.meta.changes === 1;
}

export async function adjustDailyBudget(
  db: D1Database,
  metric: string,
  delta: number,
  current = now(),
): Promise<void> {
  await dailyBudgetAdjustment(db, metric, delta, current)?.run();
}

export function dailyBudgetAdjustment(db: D1Database, metric: string, delta: number, current: number) {
  if (!Number.isSafeInteger(delta) || delta === 0) return;
  const day = utcDayKey(current);
  return db.prepare(
    `UPDATE resource_daily_budgets
     SET used_units = MAX(used_units + ?, 0)
     WHERE day = ? AND metric = ?`,
  ).bind(delta, day, metric);
}

const AUDIT_LOG_RETENTION_MS = 180 * 24 * 60 * 60_000;
const DAILY_BUDGET_RETENTION_MS = 35 * 24 * 60 * 60_000;
const PRUNE_BATCH_LIMIT = 5_000;

export async function purgeExpiredAuditLogs(db: D1Database, current = now()): Promise<number> {
  const cutoff = current - AUDIT_LOG_RETENTION_MS;
  const result = await db.prepare(
    `DELETE FROM audit_logs
     WHERE id IN (
       SELECT id FROM audit_logs WHERE created_at < ? ORDER BY created_at LIMIT ?
     )`,
  ).bind(cutoff, PRUNE_BATCH_LIMIT).run();
  return result.meta.changes;
}

export async function purgeExpiredApiMcpUsage(db: D1Database, current = now()): Promise<number> {
  const jst = new Date(current + 9 * 60 * 60_000);
  const cutoffDate = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() - 13, 1));
  const cutoffPeriod = cutoffDate.toISOString().slice(0, 7);
  const result = await db.prepare(
    `DELETE FROM circle_api_mcp_usage
     WHERE rowid IN (
       SELECT rowid FROM circle_api_mcp_usage WHERE period < ? ORDER BY period LIMIT ?
     )`,
  ).bind(cutoffPeriod, PRUNE_BATCH_LIMIT).run();
  return result.meta.changes;
}

export async function purgeExpiredDailyBudgets(db: D1Database, current = now()): Promise<number> {
  const cutoffDay = utcDayKey(current - DAILY_BUDGET_RETENTION_MS);
  const result = await db.prepare(
    "DELETE FROM resource_daily_budgets WHERE day < ?",
  ).bind(cutoffDay).run();
  return result.meta.changes;
}

export async function enforceRateLimit(
  db: D1Database,
  rawKey: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  const current = now();
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(current / windowMs) * windowMs;
  const keyHash = await sha256(rawKey);
  const row = await db.prepare(
    `INSERT INTO rate_limits (key_hash, window_start, count, expires_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT (key_hash, window_start)
     DO UPDATE SET count = count + 1
     RETURNING count`,
  ).bind(keyHash, windowStart, windowStart + windowMs * 2).first<{ count: number }>();
  if (row && row.count > limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStart + windowMs - now()) / 1000));
    throw new ApiError(429, "RATE_LIMITED", "しばらく待ってからもう一度お試しください。", undefined, {
      "Retry-After": String(retryAfterSeconds),
    });
  }
}

function rateLimitWindow(windowSeconds: number): { windowStart: number; windowMs: number } {
  const windowMs = windowSeconds * 1000;
  return { windowStart: Math.floor(now() / windowMs) * windowMs, windowMs };
}

export async function consumeRateLimit(
  db: D1Database,
  rawKey: string,
  cost: number,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  const { windowStart, windowMs } = rateLimitWindow(windowSeconds);
  const result = await db.prepare(
    `INSERT INTO rate_limits (key_hash, window_start, count, expires_at)
     SELECT ?, ?, ?, ? WHERE ? <= ?
     ON CONFLICT (key_hash, window_start)
     DO UPDATE SET count = count + excluded.count WHERE count + excluded.count <= ?`,
  ).bind(await sha256(rawKey), windowStart, cost, windowStart + windowMs * 2, cost, limit, limit).run();
  return result.meta.changes === 1;
}

export async function releaseRateLimit(
  db: D1Database,
  rawKey: string,
  cost: number,
  windowSeconds: number,
): Promise<void> {
  const { windowStart } = rateLimitWindow(windowSeconds);
  await db.prepare(
    "UPDATE rate_limits SET count = MAX(count - ?, 0) WHERE key_hash = ? AND window_start = ?",
  ).bind(cost, await sha256(rawKey), windowStart).run();
}

export function requestNetworkKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}

export type AuditInput = {
  actorUserId?: string | null;
  circleId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
};

export function auditStatements(db: D1Database, inputs: readonly AuditInput[]): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  const current = now();
  for (let offset = 0; offset < inputs.length; offset += 12) {
    const chunk = inputs.slice(offset, offset + 12);
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const bindings = chunk.flatMap((input) => [
      crypto.randomUUID(),
      input.actorUserId ?? null,
      input.circleId ?? null,
      input.action,
      input.targetType,
      input.targetId ?? null,
      JSON.stringify(input.metadata ?? {}),
      current,
    ]);
    statements.push(db.prepare(
      `INSERT INTO audit_logs
        (id, actor_user_id, circle_id, action, target_type, target_id, metadata_json, created_at)
       VALUES ${placeholders}`,
    ).bind(...bindings));
  }
  return statements;
}

export async function audit(
  db: D1Database,
  input: AuditInput,
): Promise<void> {
  await db.prepare(
    `INSERT INTO audit_logs
      (id, actor_user_id, circle_id, action, target_type, target_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    input.actorUserId ?? null,
    input.circleId ?? null,
    input.action,
    input.targetType,
    input.targetId ?? null,
    JSON.stringify(input.metadata ?? {}),
    now(),
  ).run();
}
