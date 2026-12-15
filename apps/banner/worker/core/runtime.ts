import { exports, waitUntil } from "cloudflare:workers";
import {
  BannerApiError,
  parseCurrentResponse,
  readLanguageJson,
  WireError,
  type BannerCacheFlushOptions,
  type BannerRuntime,
} from "@service-arito/banner-core/worker";
import { flushUnifiedEdgeCachePurges } from "../edge-purge";
import type { Bindings } from "../types";
import { invalidatePublicWorkCache, resolvePublicCircle, resolvePublicWork } from "./account";
import { limitOperation } from "./rate-limit";

function parsePositiveInt(value: string, name: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return parsed;
}

export function createBannerWorkerRuntime(env: Bindings): BannerRuntime {
  const defaultPurger = (tags: string[]) => exports.default.purgeTags(tags);
  return {
    db: env.DB,
    media: env.MEDIA,
    publicOrigin: env.APP_ORIGIN,
    publicMediaOrigin: env.PUBLIC_MEDIA_ORIGIN,
    previewPathPrefix: "/api/v1",
    maxMediaBytes: parsePositiveInt(env.MAX_MEDIA_BYTES, "MAX_MEDIA_BYTES"),
    maxCircleMediaBytes: parsePositiveInt(env.MAX_CIRCLE_MEDIA_BYTES, "MAX_CIRCLE_MEDIA_BYTES"),
    maxGlobalMediaBytes: parsePositiveInt(env.MAX_GLOBAL_MEDIA_BYTES, "MAX_GLOBAL_MEDIA_BYTES"),
    limitOperation: (key: string) => limitOperation(env, key),
    flushPublicCachePurges: (options?: BannerCacheFlushOptions) => {
      const purger = options?.purgeTags ?? defaultPurger;
      const run = flushUnifiedEdgeCachePurges(env.DB, env.LOGSET_DB, purger).then(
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
      if (options?.waitUntil) {
        options.waitUntil(run);
        return;
      }
      waitUntil(run);
    },
    flushPublicCachePurgesSync: () => flushUnifiedEdgeCachePurges(env.DB, env.LOGSET_DB, defaultPurger),
    resolvePublicWork: (workId: string) => resolvePublicWork(env, workId),
    resolvePublicCircle: (circleId: string) => resolvePublicCircle(env, circleId),
    invalidatePublicWorkCache: (target) => invalidatePublicWorkCache(target),
    currentAccountWorkLanguages: async (scope, window) => {
      const response = await env.ACCOUNT.fetch("https://account.internal/work-languages/v2/current", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: window.signal,
        body: JSON.stringify({ protocol: 2, circleId: scope.circleId, workId: scope.workId }),
      });
      window.check();
      if (response.status === 404) throw new BannerApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
      if (response.status !== 200) throw new WireError(response.status === 409 ? "CONFLICT" : "UNAVAILABLE");
      const parsed = await parseCurrentResponse(await readLanguageJson(response, window), scope);
      window.check();
      return parsed;
    },
  };
}
