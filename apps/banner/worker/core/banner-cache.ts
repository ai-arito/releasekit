import { exports, waitUntil } from "cloudflare:workers";
import {
  BANNER_BROWSER_TTL_SECONDS,
  BANNER_EDGE_TTL_SECONDS,
  BANNER_POST_COMMIT_TIMEOUT_MS,
  BANNER_STALE_WHILE_REVALIDATE_SECONDS,
  MEDIA_TTL_SECONDS,
  PUBLIC_NOT_FOUND_TTL_SECONDS,
  PURGE_SLOT_MS,
  bannerCacheTags,
  bannerMediaCacheTag,
  circleBannerCacheTag,
  circleMediaCacheTag,
  deletedBannerMutationStatement as coreDeletedBannerMutationStatement,
  drainLegacyBannerCacheMutations as coreDrainLegacyBannerCacheMutations,
  flushCachePurgesOnScheduleWithPurger,
  flushCachePurgesWithPurger,
  publicBannerCacheTags,
  publicMediaCacheTags,
  queuePurge as coreQueuePurge,
  secondsUntil,
  workBannerCacheTag,
  workMediaCacheTag,
  type BannerCacheMutation,
  type BannerFlushResult,
} from "@service-arito/banner-core/worker";
import type { Bindings } from "../types";

export {
  BANNER_BROWSER_TTL_SECONDS,
  BANNER_EDGE_TTL_SECONDS,
  BANNER_POST_COMMIT_TIMEOUT_MS,
  BANNER_STALE_WHILE_REVALIDATE_SECONDS,
  MEDIA_TTL_SECONDS,
  PUBLIC_NOT_FOUND_TTL_SECONDS,
  PURGE_SLOT_MS,
  bannerCacheTags,
  bannerMediaCacheTag,
  circleBannerCacheTag,
  circleMediaCacheTag,
  publicBannerCacheTags,
  publicMediaCacheTags,
  secondsUntil,
  workBannerCacheTag,
  workMediaCacheTag,
  type BannerCacheMutation,
};

export type FlushResult = BannerFlushResult;

export function deletedBannerMutationStatement(
  env: Bindings,
  mutation: Omit<BannerCacheMutation, "pending" | "deleted">,
): D1PreparedStatement {
  return coreDeletedBannerMutationStatement(env.DB, mutation);
}

export function queuePurge(env: Bindings, tags: string[], requestedAt?: number): D1PreparedStatement {
  return coreQueuePurge(env.DB, tags, requestedAt);
}

export function flushCachePurges(env: Bindings, cache?: CacheContext): Promise<FlushResult> {
  const purger = cache ? (tags: string[]) => cache.purge({ tags }) : (tags: string[]) => exports.default.purgeTags(tags);
  return flushCachePurgesWithPurger(env.DB, purger);
}

export function flushCachePurgesInBackground(
  env: Bindings,
  waitUntilFn?: (promise: Promise<unknown>) => void,
  cache?: CacheContext,
): void {
  const run = flushCachePurges(env, cache).then(
    (result) => {
      if (result.outcome !== "idle") {
        console.log(JSON.stringify({ message: "public banner cache purge flushed", ...result }));
      }
    },
    (error: unknown) => {
      console.error(JSON.stringify({
        message: "public banner cache purge threw",
        error: error instanceof Error ? error.message : String(error),
      }));
    },
  );
  if (waitUntilFn) {
    waitUntilFn(run);
    return;
  }
  waitUntil(run);
}

export function drainLegacyBannerCacheMutations(env: Bindings): Promise<void> {
  return coreDrainLegacyBannerCacheMutations(env.DB);
}

export function flushCachePurgesOnSchedule(env: Bindings, cache?: CacheContext): Promise<void> {
  const purger = cache ? (tags: string[]) => cache.purge({ tags }) : (tags: string[]) => exports.default.purgeTags(tags);
  return flushCachePurgesOnScheduleWithPurger(env.DB, purger);
}
