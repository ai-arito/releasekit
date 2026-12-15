import type { ClipEnv } from "./types";

export type BudgetR2Bucket = "ingest_raw" | "events" | "symbols";

export const DEFAULT_DAILY_AI_NEURON_LIMIT = 3_800;
export const DEFAULT_DAILY_QUEUE_LIMIT = 6_500;
export const DEFAULT_PROJECT_DAILY_QUEUE_LIMIT = 3_250;
export const DEFAULT_DAILY_R2_PUT_LIMIT = 20_000;
export const DEFAULT_DAILY_STORED_EVENT_LIMIT = 200_000;
export const DEFAULT_DAILY_METRICS_LIMIT = 200_000;
export const DEFAULT_DAILY_CONTAINER_GIB_S_LIMIT = 1_080;
export const DEFAULT_MONTHLY_CONTAINER_GIB_S_LIMIT = 32_400;
export const DEFAULT_PROJECT_DAILY_AI_NEURON_LIMIT = 420;
export const DEFAULT_PROJECT_DAILY_CONTAINER_GIB_S_LIMIT = 720;
export const DEFAULT_DAILY_FEEDBACK_LIMIT = 2_000;
export const DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT = 500;
export const DEFAULT_MAX_SYMBOLS_BYTES = 1_288_490_188; // 1.2 GiB
export const DEFAULT_PROJECT_SYMBOLS_MAX_BYTES = 200 * 1024 * 1024; // 200 MiB
export const DEFAULT_MAX_EVENTS_BYTES = 643_825_664; // 614 MiB
export const DEFAULT_MAX_RAW_BYTES = 200 * 1024 * 1024; // 200 MiB
export const D1_PHYSICAL_STORAGE_LIMIT_BYTES = 2_100_000_000; // 2.1 GB

const EXHAUSTED_COOLDOWN_MS = 30_000;
const THROTTLE_CACHE_TTL_MS = 60_000;

type IsolateLease = {
  day: string;
  remaining: number;
  exhaustedUntil: number;
};

const isolateLeases = new Map<string, IsolateLease>();
let storageThrottleCache: { throttled: boolean; checkedAt: number } | null = null;

export function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function utcDayKey(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function utcMonthKey(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 7);
}

function isMissingBudgetTableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.includes("no such table: resource_daily_budgets")
    || msg.includes("no such table: resource_monthly_budgets")
    || msg.includes("no such table: r2_storage_usage")
    || msg.includes("no such table: r2_deletion_queue");
}

export async function reserveExactBudget(
  db: D1Database,
  options: {
    scope: "daily" | "monthly";
    metric: string;
    units: number;
    limit: number;
    nowMs?: number;
  },
): Promise<boolean> {
  const units = Math.max(0, Math.floor(options.units));
  const limit = Math.max(0, Math.floor(options.limit));
  if (units === 0) return true;
  if (units > limit) return false;

  const period = options.scope === "daily" ? utcDayKey(options.nowMs) : utcMonthKey(options.nowMs);
  const table = options.scope === "daily" ? "resource_daily_budgets" : "resource_monthly_budgets";
  const col = options.scope === "daily" ? "day" : "month";

  try {
    const row = await db.prepare(
      `INSERT INTO ${table} (${col}, metric, used_units)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(${col}, metric) DO UPDATE
         SET used_units = used_units + excluded.used_units
         WHERE used_units + excluded.used_units <= ?4
       RETURNING used_units`,
    ).bind(period, options.metric, units, limit).first<{ used_units: number }>();
    return row !== null && row !== undefined;
  } catch (error) {
    if (isMissingBudgetTableError(error)) return true;
    throw error;
  }
}

export async function releaseExactBudget(
  db: D1Database,
  options: {
    scope: "daily" | "monthly";
    metric: string;
    units: number;
    nowMs?: number;
  },
): Promise<void> {
  const units = Math.max(0, Math.floor(options.units));
  if (units === 0) return;
  const period = options.scope === "daily" ? utcDayKey(options.nowMs) : utcMonthKey(options.nowMs);
  const table = options.scope === "daily" ? "resource_daily_budgets" : "resource_monthly_budgets";
  const col = options.scope === "daily" ? "day" : "month";
  try {
    await db.prepare(
      `UPDATE ${table}
       SET used_units = MAX(0, used_units - ?3)
       WHERE ${col} = ?1 AND metric = ?2`,
    ).bind(period, options.metric, units).run();
  } catch (error) {
    if (!isMissingBudgetTableError(error)) throw error;
  }
}

export async function reserveContainerBudget(
  env: Pick<ClipEnv, "DB" | "CLIP_DAILY_CONTAINER_GIB_S_LIMIT" | "CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT">,
  projectId: string,
  costGibS = 60,
): Promise<boolean> {
  const dailyLimit = parsePositiveIntEnv(env.CLIP_DAILY_CONTAINER_GIB_S_LIMIT, DEFAULT_DAILY_CONTAINER_GIB_S_LIMIT);
  const monthlyLimit = parsePositiveIntEnv(env.CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT, DEFAULT_MONTHLY_CONTAINER_GIB_S_LIMIT);
  const projectDailyLimit = Math.min(dailyLimit, DEFAULT_PROJECT_DAILY_CONTAINER_GIB_S_LIMIT);
  const projectMetric = `container_gib_s:${projectId}`;
  const nowMs = Date.now();

  const projectOk = await reserveExactBudget(env.DB, {
    scope: "daily",
    metric: projectMetric,
    units: costGibS,
    limit: projectDailyLimit,
    nowMs,
  });
  if (!projectOk) return false;

  const dailyOk = await reserveExactBudget(env.DB, {
    scope: "daily",
    metric: "container_gib_s",
    units: costGibS,
    limit: dailyLimit,
    nowMs,
  });
  if (!dailyOk) {
    await releaseExactBudget(env.DB, {
      scope: "daily",
      metric: projectMetric,
      units: costGibS,
      nowMs,
    }).catch(() => undefined);
    return false;
  }

  const monthlyOk = await reserveExactBudget(env.DB, {
    scope: "monthly",
    metric: "container_gib_s",
    units: costGibS,
    limit: monthlyLimit,
    nowMs,
  });
  if (!monthlyOk) {
    await Promise.allSettled([
      releaseExactBudget(env.DB, {
        scope: "daily",
        metric: "container_gib_s",
        units: costGibS,
        nowMs,
      }),
      releaseExactBudget(env.DB, {
        scope: "daily",
        metric: projectMetric,
        units: costGibS,
        nowMs,
      }),
    ]);
    return false;
  }
  return true;
}

export async function acquireIsolateLease(
  db: D1Database,
  options: {
    metric: string;
    units?: number;
    limit: number;
    blockSize: number;
    nowMs?: number;
  },
): Promise<boolean> {
  const units = Math.max(1, Math.floor(options.units ?? 1));
  const limit = Math.max(0, Math.floor(options.limit));
  if (units > limit) return false;

  const nowMs = options.nowMs ?? Date.now();
  const day = utcDayKey(nowMs);
  const cacheKey = `${options.metric}:${limit}`;
  let entry = isolateLeases.get(cacheKey);
  if (entry && entry.day !== day) {
    isolateLeases.delete(cacheKey);
    entry = undefined;
  }

  if (entry) {
    if (entry.remaining >= units) {
      entry.remaining -= units;
      return true;
    }
    if (entry.exhaustedUntil > nowMs) {
      return false;
    }
  }

  const grantSize = Math.max(units, Math.min(Math.max(1, Math.floor(options.blockSize)), limit));
  let granted = 0;
  if (await reserveExactBudget(db, { scope: "daily", metric: options.metric, units: grantSize, limit, nowMs })) {
    granted = grantSize;
  } else if (grantSize > units && await reserveExactBudget(db, { scope: "daily", metric: options.metric, units, limit, nowMs })) {
    granted = units;
  }

  let latest = isolateLeases.get(cacheKey);
  if (latest && latest.day !== day) {
    latest = undefined;
  }

  if (granted >= units) {
    isolateLeases.set(cacheKey, {
      day,
      remaining: (latest?.remaining ?? 0) + granted - units,
      exhaustedUntil: 0,
    });
    return true;
  }

  if (latest && latest.remaining >= units) {
    latest.remaining -= units;
    return true;
  }

  isolateLeases.set(cacheKey, {
    day,
    remaining: latest?.remaining ?? 0,
    exhaustedUntil: nowMs + EXHAUSTED_COOLDOWN_MS,
  });
  return false;
}

export async function reserveR2Bytes(
  db: D1Database,
  bucket: BudgetR2Bucket,
  bytes: number,
  maxBytes: number,
): Promise<boolean> {
  const safeBytes = Math.max(0, Math.floor(bytes));
  const safeMax = Math.max(0, Math.floor(maxBytes));
  if (safeBytes === 0) return true;
  if (safeBytes > safeMax) return false;

  try {
    const row = await db.prepare(
      `INSERT INTO r2_storage_usage (bucket, total_bytes)
       VALUES (?1, ?2)
       ON CONFLICT(bucket) DO UPDATE
         SET total_bytes = total_bytes + excluded.total_bytes
         WHERE total_bytes + excluded.total_bytes <= ?3
       RETURNING total_bytes`,
    ).bind(bucket, safeBytes, safeMax).first<{ total_bytes: number }>();
    return row !== null && row !== undefined;
  } catch (error) {
    if (isMissingBudgetTableError(error)) return true;
    throw error;
  }
}

export async function releaseR2Bytes(
  db: D1Database,
  bucket: BudgetR2Bucket,
  bytes: number,
): Promise<void> {
  const safeBytes = Math.max(0, Math.floor(bytes));
  if (safeBytes === 0) return;
  try {
    await db.prepare(
      `UPDATE r2_storage_usage
       SET total_bytes = MAX(0, total_bytes - ?2)
       WHERE bucket = ?1`,
    ).bind(bucket, safeBytes).run();
  } catch (error) {
    if (!isMissingBudgetTableError(error)) throw error;
  }
}

export function enqueueR2DeletionStatements(
  db: D1Database,
  entries: readonly { bucket: BudgetR2Bucket; r2Key: string; sizeBytes?: number }[],
  enqueuedAt = Date.now(),
): D1PreparedStatement[] {
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  for (const entry of entries) {
    if (!entry.r2Key) continue;
    const dedupKey = `${entry.bucket}\u0000${entry.r2Key}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const safeBytes = Math.max(0, Math.floor(entry.sizeBytes ?? 0));
    stmts.push(
      db.prepare(
        "INSERT OR IGNORE INTO r2_deletion_queue (bucket, r2_key, enqueued_at, size_bytes) VALUES (?, ?, ?, ?)",
      ).bind(entry.bucket, entry.r2Key, enqueuedAt, safeBytes),
    );
  }
  return stmts;
}

export async function isD1StorageThrottled(db: D1Database, nowMs = Date.now()): Promise<boolean> {
  if (storageThrottleCache && nowMs - storageThrottleCache.checkedAt < THROTTLE_CACHE_TTL_MS) {
    return storageThrottleCache.throttled;
  }
  try {
    const row = await db.prepare(
      "SELECT used_units FROM resource_daily_budgets WHERE day = 'global' AND metric = 'd1_storage_throttled'",
    ).first<{ used_units: number }>();
    const throttled = Number(row?.used_units ?? 0) > 0;
    storageThrottleCache = { throttled, checkedAt: nowMs };
    return throttled;
  } catch (error) {
    if (isMissingBudgetTableError(error)) return false;
    throw error;
  }
}

export async function setD1StorageThrottled(db: D1Database, throttled: boolean): Promise<void> {
  const value = throttled ? 1 : 0;
  try {
    await db.prepare(
      `INSERT INTO resource_daily_budgets (day, metric, used_units)
       VALUES ('global', 'd1_storage_throttled', ?1)
       ON CONFLICT(day, metric) DO UPDATE SET used_units = excluded.used_units`,
    ).bind(value).run();
    storageThrottleCache = { throttled, checkedAt: Date.now() };
  } catch (error) {
    if (!isMissingBudgetTableError(error)) throw error;
  }
}

export function resetBudgetGovernorCachesForTests(): void {
  isolateLeases.clear();
  storageThrottleCache = null;
}
