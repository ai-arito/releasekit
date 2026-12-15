import { exports, waitUntil } from "cloudflare:workers";
import {
  flushCachePurgesWithPurger,
  Li1ApiError,
  type Li1CacheFlushOptions,
  type Li1FlushResult,
  type Li1Runtime,
} from "@service-arito/li1-core/worker";
import type { Bindings } from "../types";

function parsePositiveInt(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function flushLi1PublicCacheInBackground(env: Bindings, options?: Li1CacheFlushOptions): void {
  const purger = options?.purgeTags ?? ((tags: string[]) => exports.default({}).purgeTags(tags));
  const run = flushCachePurgesWithPurger(env.DB, purger).then((result) => {
    if (result.outcome !== "idle") console.log(JSON.stringify({ message: "public cache purge flushed", ...result }));
  }, (error: unknown) => {
    console.error(JSON.stringify({ message: "public cache purge threw", error: error instanceof Error ? error.message : String(error) }));
  });
  if (options?.waitUntil) {
    options.waitUntil(run);
    return;
  }
  waitUntil(run);
}

export function createLi1Runtime(env: Bindings): Li1Runtime {
  return {
    db: env.DB,
    ai: env.AI,
    shortOrigin: env.SHORT_ORIGIN,
    aiSearchEnabled: String(env.AI_SEARCH_ENABLED) === "true",
    aiSearchMonthlyInputTokens: parsePositiveInt(env.AI_SEARCH_MONTHLY_INPUT_TOKENS),
    aiSearchDailyInputTokens: parsePositiveInt(env.AI_SEARCH_DAILY_INPUT_TOKENS),
    limitOperation: async (key: string) => {
      if (!(await env.OPERATION_LIMITER.limit({ key })).success) {
        throw new Li1ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    limitRead: async (key: string) => {
      if (!(await env.READ_LIMITER.limit({ key })).success) {
        throw new Li1ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    limitAiSearch: async (key: string) => {
      if (!(await env.AI_SEARCH_LIMITER.limit({ key })).success) {
        throw new Li1ApiError(429, "RATE_LIMITED", "AI検索は少し時間をおいてからお試しください。");
      }
    },
    flushPublicCachePurges: (options) => flushLi1PublicCacheInBackground(env, options),
    flushPublicCachePurgesSync: (): Promise<Li1FlushResult> =>
      flushCachePurgesWithPurger(env.DB, (tags) => exports.default({}).purgeTags(tags)),
  };
}
