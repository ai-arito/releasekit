import { now } from "@service-arito/banner-core/worker";

export const UNIFIED_PURGE_SLOT_MS = 60_000;
const UNIFIED_PURGE_MAX_TAGS = 100;
const UNIFIED_PURGE_STALE_MS = 30 * 60 * 1000;

type QueuedPurgeRow = { tag: string; requested_at: number };

export type UnifiedEdgeFlushResult =
  | { outcome: "idle" }
  | { outcome: "purged"; tags: number; bannerTags: number; logsetTags: number }
  | { outcome: "failed"; tags: number };

export type EdgeTagPurger = (tags: string[]) => Promise<{ success: boolean; errors?: unknown }>;

async function hasQueuedPurges(db: D1Database): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS hit FROM cache_purges LIMIT 1").first<{ hit: number }>();
  return row !== null;
}

async function readOldestPurges(db: D1Database, limit: number): Promise<QueuedPurgeRow[]> {
  const res = await db
    .prepare("SELECT tag, requested_at FROM cache_purges ORDER BY requested_at ASC LIMIT ?")
    .bind(limit)
    .all<QueuedPurgeRow>();
  return res.results;
}

async function deletePurgedRows(db: D1Database, rows: readonly QueuedPurgeRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db
    .prepare(
      `DELETE FROM cache_purges WHERE (tag, requested_at) IN
         (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`,
    )
    .bind(JSON.stringify(rows.map((row) => [row.tag, row.requested_at])))
    .run();
}

/**
 * Single-slot Workers Cache tag purge across banner + logset D1 queues.
 * Uses releasekit-banner's `cache_purge_slot` (id = 1) so the combined public edge consumes at most 1 purge call/min.
 */
export async function flushUnifiedEdgeCachePurges(
  bannerDb: D1Database,
  logsetDb: D1Database | undefined,
  purgeTags: EdgeTagPurger,
): Promise<UnifiedEdgeFlushResult> {
  const [bannerHas, logsetHas] = await Promise.all([
    hasQueuedPurges(bannerDb),
    logsetDb ? hasQueuedPurges(logsetDb) : Promise.resolve(false),
  ]);
  if (!bannerHas && !logsetHas) return { outcome: "idle" };

  const startedAt = now();
  const claimed = await bannerDb
    .prepare("UPDATE cache_purge_slot SET attempted_at = ?1 WHERE id = 1 AND attempted_at <= ?2")
    .bind(startedAt, startedAt - UNIFIED_PURGE_SLOT_MS)
    .run();
  if (claimed.meta.changes === 0) return { outcome: "idle" };

  const [bannerRows, logsetRows] = await Promise.all([
    bannerHas ? readOldestPurges(bannerDb, UNIFIED_PURGE_MAX_TAGS) : Promise.resolve([]),
    logsetDb && logsetHas ? readOldestPurges(logsetDb, UNIFIED_PURGE_MAX_TAGS) : Promise.resolve([]),
  ]);

  const combined = [
    ...bannerRows.map((row) => ({ source: "banner" as const, row })),
    ...logsetRows.map((row) => ({ source: "logset" as const, row })),
  ].sort((a, b) => a.row.requested_at - b.row.requested_at);

  const selectedTags: string[] = [];
  const seenTags = new Set<string>();
  const selectedBanner: QueuedPurgeRow[] = [];
  const selectedLogset: QueuedPurgeRow[] = [];

  for (const item of combined) {
    const alreadyAdded = seenTags.has(item.row.tag);
    if (!alreadyAdded && selectedTags.length >= UNIFIED_PURGE_MAX_TAGS) {
      continue;
    }
    if (!alreadyAdded) {
      seenTags.add(item.row.tag);
      selectedTags.push(item.row.tag);
    }
    if (item.source === "banner") selectedBanner.push(item.row);
    else selectedLogset.push(item.row);
  }

  if (selectedTags.length === 0) return { outcome: "idle" };

  const result = await purgeTags(selectedTags);
  if (!result.success) {
    console.error(JSON.stringify({
      message: "unified edge cache purge failed",
      tags: selectedTags.length,
      errors: result.errors,
    }));
    return { outcome: "failed", tags: selectedTags.length };
  }

  await Promise.all([
    deletePurgedRows(bannerDb, selectedBanner),
    logsetDb ? deletePurgedRows(logsetDb, selectedLogset) : Promise.resolve(),
  ]);

  return {
    outcome: "purged",
    tags: selectedTags.length,
    bannerTags: selectedBanner.length,
    logsetTags: selectedLogset.length,
  };
}

export async function flushUnifiedEdgeCachePurgesOnSchedule(
  bannerDb: D1Database,
  logsetDb: D1Database | undefined,
  purgeTags: EdgeTagPurger,
): Promise<void> {
  const result = await flushUnifiedEdgeCachePurges(bannerDb, logsetDb, purgeTags);
  if (result.outcome !== "idle") {
    console.log(JSON.stringify({ message: "scheduled unified edge cache purge", ...result }));
  }
  const [bannerOldest, logsetOldest] = await Promise.all([
    bannerDb.prepare("SELECT MIN(requested_at) AS requested_at FROM cache_purges").first<{ requested_at: number | null }>(),
    logsetDb
      ? logsetDb.prepare("SELECT MIN(requested_at) AS requested_at FROM cache_purges").first<{ requested_at: number | null }>()
      : Promise.resolve(null),
  ]);
  const oldestValues = [bannerOldest?.requested_at, logsetOldest?.requested_at].filter(
    (value): value is number => typeof value === "number",
  );
  if (oldestValues.length === 0) return;
  const oldest = Math.min(...oldestValues);
  if (now() - oldest > UNIFIED_PURGE_STALE_MS) {
    throw new Error(`Unified edge cache purge queue has waited ${Math.round((now() - oldest) / 1000)}s.`);
  }
}
