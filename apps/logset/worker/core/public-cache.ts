import { exports, waitUntil } from "cloudflare:workers";
import type { Bindings } from "../types";
import { now } from "./crypto";

export const PURGE_SLOT_MS = 60_000;
const PURGE_MAX_TAGS = 100;
const PURGE_STALE_MS = 10 * 60 * 1000;

type QueuedPurge = { tag: string; requested_at: number };

export type FlushResult =
  | { outcome: "idle" }
  | { outcome: "purged"; tags: number }
  | { outcome: "failed"; tags: number };

export function queuePublicCachePurge(db: D1Database, tags: string[]): D1PreparedStatement {
  const unique = [...new Set(tags.filter((tag) => tag.length > 0))];
  return db.prepare(
    `INSERT INTO cache_purges (tag, requested_at) SELECT value, ?2 FROM json_each(?1) WHERE true
     ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`,
  ).bind(JSON.stringify(unique), now());
}

export async function flushCachePurges(env: Bindings): Promise<FlushResult> {
  const startedAt = now();
  const claimed = await env.DB.prepare(
    `UPDATE cache_purge_slot SET attempted_at = ?1
     WHERE id = 1 AND attempted_at <= ?2 AND EXISTS (SELECT 1 FROM cache_purges)`,
  ).bind(startedAt, startedAt - PURGE_SLOT_MS).run();
  if (claimed.meta.changes === 0) return { outcome: "idle" };

  const queued = await env.DB
    .prepare("SELECT tag, requested_at FROM cache_purges ORDER BY requested_at ASC LIMIT ?")
    .bind(PURGE_MAX_TAGS)
    .all<QueuedPurge>();
  if (queued.results.length === 0) return { outcome: "idle" };

  const tags = queued.results.map((row) => row.tag);
  const result = await exports.default.purgeTags(tags);
  if (!result.success) {
    console.error(JSON.stringify({ message: "public cache purge failed", tags: tags.length, errors: result.errors }));
    return { outcome: "failed", tags: tags.length };
  }

  await env.DB.prepare(
    `DELETE FROM cache_purges WHERE (tag, requested_at) IN
       (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`,
  ).bind(JSON.stringify(queued.results.map((row) => [row.tag, row.requested_at]))).run();
  return { outcome: "purged", tags: tags.length };
}

export function flushCachePurgesInBackground(env: Bindings): void {
  waitUntil(flushCachePurges(env).then((result) => {
    if (result.outcome !== "idle") console.log(JSON.stringify({ message: "public cache purge flushed", ...result }));
  }, (error: unknown) => {
    console.error(JSON.stringify({
      message: "public cache purge threw",
      error: error instanceof Error ? error.message : String(error),
    }));
  }));
}

export async function flushCachePurgesOnSchedule(env: Bindings): Promise<void> {
  const result = await flushCachePurges(env);
  if (result.outcome !== "idle") console.log(JSON.stringify({ message: "scheduled public cache purge", ...result }));
  const oldest = await env.DB
    .prepare("SELECT MIN(requested_at) AS requested_at FROM cache_purges")
    .first<{ requested_at: number | null }>();
  if (oldest?.requested_at != null && now() - oldest.requested_at > PURGE_STALE_MS) {
    console.error(JSON.stringify({
      message: "public cache purge queue delayed",
      ageSeconds: Math.round((now() - oldest.requested_at) / 1000),
    }));
  }
}
