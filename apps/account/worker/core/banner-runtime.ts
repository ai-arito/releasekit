import { waitUntil } from "cloudflare:workers";
import {
  BannerApiError,
  flushCachePurgesWithPurger,
  type BannerCacheFlushOptions,
  type BannerFlushResult,
  type BannerRuntime,
} from "@service-arito/banner-core/worker";
import type { Bindings } from "../types";
import { ApiError } from "./http";
import { readWorkLanguageCurrentInProcess } from "./work-language-sync";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function toAccountBannerApiError(error: unknown): never {
  if (error instanceof BannerApiError) {
    throw new ApiError(error.status, error.code, error.message, error.details);
  }
  throw error;
}

function flushBannerPublicCacheSync(env: Bindings): Promise<BannerFlushResult> {
  const edge = env.BANNER_PUBLIC;
  if (!edge) return Promise.resolve({ outcome: "idle" });
  if (typeof edge.flushPublicCachePurges === "function") {
    return edge.flushPublicCachePurges();
  }
  if (typeof edge.purgeTags !== "function") {
    return Promise.resolve({ outcome: "idle" });
  }
  return flushCachePurgesWithPurger(env.BANNER_DB, (tags) => edge.purgeTags(tags));
}

function flushBannerPublicCacheInBackground(env: Bindings, options?: BannerCacheFlushOptions): void {
  const edge = env.BANNER_PUBLIC;
  const runPromise: Promise<BannerFlushResult> | null = options?.purgeTags
    ? flushCachePurgesWithPurger(env.BANNER_DB, options.purgeTags)
    : edge && typeof edge.flushPublicCachePurges === "function"
      ? edge.flushPublicCachePurges()
      : edge && typeof edge.purgeTags === "function"
        ? flushCachePurgesWithPurger(env.BANNER_DB, (tags) => edge.purgeTags(tags))
        : null;
  if (!runPromise) return;
  const run = runPromise.then(
    (result) => {
      if (result.outcome !== "idle") {
        console.log(JSON.stringify({ message: "banner public cache purge flushed from account", ...result }));
      }
    },
    (error: unknown) => {
      console.error(JSON.stringify({
        message: "banner public cache purge from account threw",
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

export function createAccountBannerRuntime(env: Bindings): BannerRuntime {
  return {
    db: env.BANNER_DB,
    media: env.BANNER_MEDIA,
    publicOrigin: env.BANNER_PUBLIC_ORIGIN,
    publicMediaOrigin: env.BANNER_PUBLIC_MEDIA_ORIGIN,
    previewPathPrefix: "/api/v1/banner",
    maxMediaBytes: parsePositiveInt(env.BANNER_MAX_MEDIA_BYTES, 5 * 1024 * 1024),
    maxCircleMediaBytes: parsePositiveInt(env.BANNER_MAX_CIRCLE_MEDIA_BYTES, 25 * 1024 * 1024),
    maxGlobalMediaBytes: parsePositiveInt(env.BANNER_MAX_GLOBAL_MEDIA_BYTES, 1_610_612_736),
    limitOperation: async (key: string) => {
      if (!(await env.BANNER_OPERATION_LIMITER.limit({ key })).success) {
        throw new BannerApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    flushPublicCachePurges: (options) => flushBannerPublicCacheInBackground(env, options),
    flushPublicCachePurgesSync: () => flushBannerPublicCacheSync(env),
    currentAccountWorkLanguages: (scope, window) => readWorkLanguageCurrentInProcess(env, scope, window),
  };
}
