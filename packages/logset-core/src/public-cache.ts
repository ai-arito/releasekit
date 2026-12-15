import { now } from "./crypto";

export const PURGE_SLOT_MS = 60_000;
const PURGE_MAX_TAGS = 100;
export const PURGE_STALE_MS = 10 * 60 * 1000;

type QueuedPurge = { tag: string; requested_at: number };

export type FlushResult =
  | { outcome: "idle" }
  | { outcome: "purged"; tags: number }
  | { outcome: "failed"; tags: number };

export type TagPurger = (tags: string[]) => Promise<{ success: boolean; errors?: unknown }>;

export function queuePublicCachePurge(db: D1Database, tags: string[]): D1PreparedStatement {
  const unique = [...new Set(tags.filter((tag) => tag.length > 0))];
  return db.prepare(
    `INSERT INTO cache_purges (tag, requested_at) SELECT value, ?2 FROM json_each(?1) WHERE true
     ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`,
  ).bind(JSON.stringify(unique), now());
}

export async function flushCachePurgesWithPurger(db: D1Database, purgeTags: TagPurger): Promise<FlushResult> {
  const startedAt = now();
  const claimed = await db.prepare(
    `UPDATE cache_purge_slot SET attempted_at = ?1
     WHERE id = 1 AND attempted_at <= ?2 AND EXISTS (SELECT 1 FROM cache_purges)`,
  ).bind(startedAt, startedAt - PURGE_SLOT_MS).run();
  if (claimed.meta.changes === 0) return { outcome: "idle" };

  const queued = await db
    .prepare("SELECT tag, requested_at FROM cache_purges ORDER BY requested_at ASC LIMIT ?")
    .bind(PURGE_MAX_TAGS)
    .all<QueuedPurge>();
  if (queued.results.length === 0) return { outcome: "idle" };

  const tags = queued.results.map((row) => row.tag);
  const result = await purgeTags(tags);
  if (!result.success) {
    console.error(JSON.stringify({ message: "public cache purge failed", tags: tags.length, errors: result.errors }));
    return { outcome: "failed", tags: tags.length };
  }

  await db.prepare(
    `DELETE FROM cache_purges WHERE (tag, requested_at) IN
       (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`,
  ).bind(JSON.stringify(queued.results.map((row) => [row.tag, row.requested_at]))).run();
  return { outcome: "purged", tags: tags.length };
}
