import { LINK_CODE_PATTERN } from "./link-code";
import { now } from "./crypto";
import { retryIdempotentD1Operation } from "./d1-retry";
import type { Li1FlushResult, Li1PurgeTags } from "./runtime";

export const LINK_EDGE_TTL_SECONDS = 60 * 60;

/**
 * Workers Cache purges always get the Free-tier purge limit (5 calls per minute, burst 25), shared by every Worker
 * and zone of the Cloudflare account. li1 starts at most one purge call per slot and sends every queued tag in it.
 */
export const PURGE_SLOT_MS = 60_000;
const PURGE_MAX_TAGS = 100;
const PURGE_STALE_MS = 10 * 60 * 1000;

const circleIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Tag matching at purge time is case-insensitive, so the code's characters are spelled as hex. */
export function linkCacheTag(code: string): string {
  if (!LINK_CODE_PATTERN.test(code)) throw new Error("Invalid fixed-link code for cache operation.");
  const caseSensitiveCode = Array.from(code, (character) => character.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return `li1-link-${caseSensitiveCode}`;
}

export function circleCacheTag(circleId: string): string {
  const normalized = circleId.toLowerCase();
  if (!circleIdPattern.test(normalized)) throw new Error("Invalid circle id for cache operation.");
  return `li1-circle-${normalized}`;
}

export function queuePurge(db: D1Database, tags: string[]): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO cache_purges (tag, requested_at) SELECT value, ?2 FROM json_each(?1) WHERE true
     ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`,
  ).bind(JSON.stringify(tags), now());
}

type QueuedPurge = { tag: string; requested_at: number };

export async function flushCachePurgesWithPurger(db: D1Database, purgeTags: Li1PurgeTags): Promise<Li1FlushResult> {
  const startedAt = now();
  const claimed = await db.prepare(
    `UPDATE cache_purge_slot SET attempted_at = ?1
     WHERE id = 1 AND attempted_at <= ?2 AND EXISTS (SELECT 1 FROM cache_purges)`,
  ).bind(startedAt, startedAt - PURGE_SLOT_MS).run();
  if (claimed.meta.changes === 0) return { outcome: "idle" };
  const queued = await retryIdempotentD1Operation("read queued cache purge tags", () => db
    .prepare("SELECT tag, requested_at FROM cache_purges ORDER BY requested_at LIMIT ?")
    .bind(PURGE_MAX_TAGS).all<QueuedPurge>());
  if (queued.results.length === 0) return { outcome: "idle" };
  const tags = queued.results.map((row) => row.tag);
  const result = await purgeTags(tags);
  if (!result.success) {
    console.error(JSON.stringify({ message: "public cache purge failed", tags: queued.results.length, errors: result.errors }));
    return { outcome: "failed", tags: queued.results.length };
  }
  await db.prepare(
    `DELETE FROM cache_purges WHERE (tag, requested_at) IN
       (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`,
  ).bind(JSON.stringify(queued.results.map((row) => [row.tag, row.requested_at]))).run();
  return { outcome: "purged", tags: queued.results.length };
}

export async function flushCachePurgesOnScheduleWithPurger(db: D1Database, purgeTags: Li1PurgeTags): Promise<void> {
  const result = await flushCachePurgesWithPurger(db, purgeTags);
  if (result.outcome !== "idle") console.log(JSON.stringify({ message: "scheduled public cache purge", ...result }));
  const oldest = await retryIdempotentD1Operation("read oldest cache purge tag", () => db
    .prepare("SELECT MIN(requested_at) AS requested_at FROM cache_purges").first<{ requested_at: number | null }>());
  if (oldest?.requested_at != null && now() - oldest.requested_at > PURGE_STALE_MS) {
    throw new Error(`Public cache purge queue has waited ${Math.round((now() - oldest.requested_at) / 1000)}s.`);
  }
}
