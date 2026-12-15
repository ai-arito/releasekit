import { exports } from "cloudflare:workers";
import {
  circleCacheTag,
  flushCachePurgesOnScheduleWithPurger,
  flushCachePurgesWithPurger,
  LINK_EDGE_TTL_SECONDS,
  linkCacheTag,
  PURGE_SLOT_MS,
  queuePurge as queuePurgeCore,
  type Li1FlushResult as FlushResult,
} from "@service-arito/li1-core/worker";
import { flushLi1PublicCacheInBackground } from "./runtime";
import type { Bindings } from "../types";

export { circleCacheTag, LINK_EDGE_TTL_SECONDS, linkCacheTag, PURGE_SLOT_MS, type FlushResult };

export function queuePurge(env: Bindings, tags: string[]): D1PreparedStatement {
  return queuePurgeCore(env.DB, tags);
}

export function flushCachePurges(env: Bindings, cache?: CacheContext): Promise<FlushResult> {
  const purger = cache
    ? (tags: string[]) => cache.purge({ tags })
    : (tags: string[]) => exports.default({}).purgeTags(tags);
  return flushCachePurgesWithPurger(env.DB, purger);
}

export function flushCachePurgesInBackground(env: Bindings): void {
  flushLi1PublicCacheInBackground(env);
}

export function flushCachePurgesOnSchedule(env: Bindings, cache?: CacheContext): Promise<void> {
  const purger = cache
    ? (tags: string[]) => cache.purge({ tags })
    : (tags: string[]) => exports.default({}).purgeTags(tags);
  return flushCachePurgesOnScheduleWithPurger(env.DB, purger);
}
