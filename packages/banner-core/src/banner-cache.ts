import { z } from "zod";
import { now } from "./crypto";
import type { BannerFlushResult } from "./runtime";

export const BANNER_EDGE_TTL_SECONDS = 4 * 60 * 60;
export const BANNER_BROWSER_TTL_SECONDS = 15 * 60;
export const BANNER_STALE_WHILE_REVALIDATE_SECONDS = 60 * 60;
export const MEDIA_TTL_SECONDS = 7 * 24 * 60 * 60;
export const PUBLIC_NOT_FOUND_TTL_SECONDS = 60;
export const BANNER_POST_COMMIT_TIMEOUT_MS = 5_000;

/**
 * Workers Cache purges share the account-wide 5 calls/min limit across all services.
 * banner claims at most one purge slot every 60s and flushes up to 100 tags per call.
 */
export const PURGE_SLOT_MS = 60_000;
const PURGE_MAX_TAGS = 100;
const PURGE_STALE_MS = 10 * 60 * 1_000;
const DELETED_BANNER_RETRY_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

export type BannerCacheMutation = {
  banner_id: string;
  scope: "circle" | "work";
  circle_id: string;
  work_id: string | null;
  mutation_version: number;
  expected_updated_at: number;
  deleted: 0 | 1;
  pending: 0 | 1;
};

export function deletedBannerMutationStatement(
  db: D1Database,
  mutation: Omit<BannerCacheMutation, "pending" | "deleted">,
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO banner_cache_mutations
       (banner_id, scope, circle_id, work_id, mutation_version, expected_updated_at, deleted, pending, last_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)
     ON CONFLICT(banner_id) DO UPDATE SET
       scope = excluded.scope, circle_id = excluded.circle_id, work_id = excluded.work_id,
       mutation_version = excluded.mutation_version, expected_updated_at = excluded.expected_updated_at,
       deleted = 1, pending = 0, last_attempt_at = excluded.last_attempt_at`,
  ).bind(
    mutation.banner_id,
    mutation.scope,
    mutation.circle_id,
    mutation.work_id,
    mutation.mutation_version,
    mutation.expected_updated_at,
    now(),
  );
}

function uuidTagPart(value: string): string {
  if (!z.uuid().safeParse(value).success) {
    throw new Error("Invalid banner cache identifier.");
  }
  return value.replaceAll("-", "").toLowerCase();
}

export function circleBannerCacheTag(circleId: string): string {
  return `banner-circle-${uuidTagPart(circleId)}`;
}

export function workBannerCacheTag(workId: string): string {
  return `banner-work-${uuidTagPart(workId)}`;
}

export function bannerMediaCacheTag(bannerId: string): string {
  return `banner-${uuidTagPart(bannerId)}`;
}

export function circleMediaCacheTag(circleId: string): string {
  return `banner-media-circle-${uuidTagPart(circleId)}`;
}

export function workMediaCacheTag(workId: string): string {
  return `banner-media-work-${uuidTagPart(workId)}`;
}

export function publicMediaCacheTags(media: { bannerId: string; circleId: string; workId: string | null }): string {
  return [
    bannerMediaCacheTag(media.bannerId),
    circleMediaCacheTag(media.circleId),
    ...(media.workId === null ? [] : [workMediaCacheTag(media.workId)]),
  ].join(",");
}

export function publicBannerCacheTags(circleId: string, workId: string): string {
  return `${circleBannerCacheTag(circleId)},${workBannerCacheTag(workId)}`;
}

export function bannerCacheTags(banner: { id: string; circleId: string; workId: string | null }): string[] {
  return [
    banner.workId === null ? circleBannerCacheTag(banner.circleId) : workBannerCacheTag(banner.workId),
    bannerMediaCacheTag(banner.id),
  ];
}

export function secondsUntil(timestamp: number | null, current: number, max: number): number {
  if (timestamp === null) return max;
  return Math.min(max, Math.max(1, Math.ceil((timestamp - current) / 1_000)));
}

export function queuePurge(db: D1Database, tags: string[], requestedAt = now()): D1PreparedStatement {
  const unique = [...new Set(tags)];
  return db.prepare(
    `INSERT INTO cache_purges (tag, requested_at) SELECT value, ?2 FROM json_each(?1) WHERE true
     ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`,
  ).bind(JSON.stringify(unique), requestedAt);
}

type QueuedPurge = { tag: string; requested_at: number };

export type BannerTagPurger = (tags: string[]) => Promise<{ success: boolean; errors?: unknown }>;

export async function flushCachePurgesWithPurger(
  db: D1Database,
  purgeTags: BannerTagPurger,
): Promise<BannerFlushResult> {
  const startedAt = now();
  const claimed = await db.prepare(
    `UPDATE cache_purge_slot SET attempted_at = ?1
     WHERE id = 1 AND attempted_at <= ?2 AND EXISTS (SELECT 1 FROM cache_purges)`,
  ).bind(startedAt, startedAt - PURGE_SLOT_MS).run();
  if (claimed.meta.changes === 0) return { outcome: "idle" };

  const queued = await db
    .prepare("SELECT tag, requested_at FROM cache_purges ORDER BY requested_at LIMIT ?")
    .bind(PURGE_MAX_TAGS)
    .all<QueuedPurge>();
  if (queued.results.length === 0) return { outcome: "idle" };

  const tags = queued.results.map((row) => row.tag);
  const result = await purgeTags(tags);
  if (!result.success) {
    console.error(JSON.stringify({
      message: "public banner cache purge failed",
      tags: queued.results.length,
      errors: result.errors,
    }));
    return { outcome: "failed", tags: queued.results.length };
  }

  await db.prepare(
    `DELETE FROM cache_purges WHERE (tag, requested_at) IN
       (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`,
  ).bind(JSON.stringify(queued.results.map((row) => [row.tag, row.requested_at]))).run();
  return { outcome: "purged", tags: queued.results.length };
}

export async function drainLegacyBannerCacheMutations(db: D1Database): Promise<void> {
  const pending = await db.prepare(
    "SELECT * FROM banner_cache_mutations WHERE pending = 1 ORDER BY last_attempt_at, mutation_version LIMIT 50",
  ).all<BannerCacheMutation>();
  if (pending.results.length > 0) {
    const tags = pending.results.flatMap((mutation) => bannerCacheTags({
      id: mutation.banner_id,
      circleId: mutation.circle_id,
      workId: mutation.work_id,
    }));
    const statements: D1PreparedStatement[] = [queuePurge(db, tags)];
    for (const mutation of pending.results) {
      if (mutation.deleted === 1) {
        statements.push(db.prepare(
          "UPDATE banner_cache_mutations SET pending = 0, last_attempt_at = ? WHERE banner_id = ? AND mutation_version = ? AND deleted = 1",
        ).bind(now(), mutation.banner_id, mutation.mutation_version));
      } else {
        statements.push(db.prepare(
          "DELETE FROM banner_cache_mutations WHERE banner_id = ? AND mutation_version = ? AND deleted = 0",
        ).bind(mutation.banner_id, mutation.mutation_version));
      }
    }
    await db.batch(statements);
  }
  await db.prepare(
    "DELETE FROM banner_cache_mutations WHERE deleted = 1 AND pending = 0 AND mutation_version < ?",
  ).bind(now() - DELETED_BANNER_RETRY_RETENTION_MS).run();
}

export async function flushCachePurgesOnScheduleWithPurger(
  db: D1Database,
  purgeTags: BannerTagPurger,
): Promise<void> {
  await drainLegacyBannerCacheMutations(db);
  const result = await flushCachePurgesWithPurger(db, purgeTags);
  if (result.outcome !== "idle") {
    console.log(JSON.stringify({ message: "scheduled public banner cache purge", ...result }));
  }
  const oldest = await db
    .prepare("SELECT MIN(requested_at) AS requested_at FROM cache_purges")
    .first<{ requested_at: number | null }>();
  if (oldest?.requested_at != null && now() - oldest.requested_at > PURGE_STALE_MS) {
    console.error(JSON.stringify({
      event: "banner_cache_purge_stale",
      waitedSeconds: Math.round((now() - oldest.requested_at) / 1_000),
    }));
  }
}
