import { exports } from "cloudflare:workers";
import { flushCachePurgesOnScheduleWithPurger } from "@service-arito/li1-core/worker";
import type { Bindings } from "../types";

export { circleCacheTag, LINK_EDGE_TTL_SECONDS, linkCacheTag } from "@service-arito/li1-core/worker";

export function flushCachePurgesOnSchedule(env: Bindings, cache?: CacheContext): Promise<void> {
  const purger = cache
    ? (tags: string[]) => cache.purge({ tags })
    : (tags: string[]) => exports.default({}).purgeTags(tags);
  return flushCachePurgesOnScheduleWithPurger(env.DB, purger);
}
