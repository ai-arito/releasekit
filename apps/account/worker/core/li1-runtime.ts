import { waitUntil } from "cloudflare:workers";
import {
  flushCachePurgesWithPurger,
  Li1ApiError,
  type Li1CacheFlushOptions,
  type Li1FlushResult,
  type Li1Runtime,
} from "@service-arito/li1-core/worker";
import type { Bindings } from "../types";
import { ApiError } from "./http";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function toAccountLi1ApiError(error: unknown): never {
  if (error instanceof Li1ApiError) {
    const headers = error.retryAfter ? { "Retry-After": error.retryAfter } : undefined;
    throw new ApiError(error.status, error.code, error.message, error.details, headers);
  }
  throw error;
}

function flushLi1PublicCacheSync(env: Bindings): Promise<Li1FlushResult> {
  const edge = env.LI1_PUBLIC;
  if (!edge || typeof edge.purgeTags !== "function") {
    return Promise.resolve({ outcome: "idle" });
  }
  return flushCachePurgesWithPurger(env.LI1_DB, (tags) => edge.purgeTags(tags));
}

function flushLi1PublicCacheInBackground(env: Bindings, options?: Li1CacheFlushOptions): void {
  const edge = env.LI1_PUBLIC;
  const purger = options?.purgeTags ?? (edge && typeof edge.purgeTags === "function"
    ? (tags: string[]) => edge.purgeTags(tags)
    : null);
  if (!purger) return;
  const run = flushCachePurgesWithPurger(env.LI1_DB, purger).then(
    (result) => {
      if (result.outcome !== "idle") {
        console.log(JSON.stringify({ message: "li1 public cache purge flushed from account", ...result }));
      }
    },
    (error: unknown) => {
      console.error(JSON.stringify({
        message: "li1 public cache purge from account threw",
        error: error instanceof Error ? error.message : String(error),
      }));
    },
  );
  if (options?.waitUntil) {
    options.waitUntil(run);
    return;
  }
  waitUntil(run);
}

export function createAccountLi1Runtime(env: Bindings): Li1Runtime {
  return {
    db: env.LI1_DB,
    ai: env.AI,
    shortOrigin: env.LI1_SHORT_ORIGIN || "https://links.releasekit.example.com",
    aiSearchEnabled: String(env.LI1_AI_SEARCH_ENABLED) === "true",
    aiSearchMonthlyInputTokens: parsePositiveInt(env.LI1_AI_SEARCH_MONTHLY_INPUT_TOKENS, 3_000_000),
    aiSearchDailyInputTokens: parsePositiveInt(env.LI1_AI_SEARCH_DAILY_INPUT_TOKENS, 110_000),
    limitOperation: async (key: string) => {
      if (!(await env.LI1_OPERATION_LIMITER.limit({ key })).success) {
        throw new Li1ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    limitRead: async (key: string) => {
      if (!(await env.LI1_READ_LIMITER.limit({ key })).success) {
        throw new Li1ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    limitAiSearch: async (key: string) => {
      if (!(await env.LI1_AI_SEARCH_LIMITER.limit({ key })).success) {
        throw new Li1ApiError(429, "RATE_LIMITED", "AI検索は少し時間をおいてからお試しください。");
      }
    },
    flushPublicCachePurges: (options) => flushLi1PublicCacheInBackground(env, options),
    flushPublicCachePurgesSync: () => flushLi1PublicCacheSync(env),
  };
}
