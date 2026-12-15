import { waitUntil } from "cloudflare:workers";
import {
  flushCachePurgesWithPurger,
  LogsetApiError,
  type LogsetRuntime,
} from "@service-arito/logset-core/worker";
import { issueLogsetLi1Link } from "../internal/logset";
import type { Bindings } from "../types";
import { ApiError } from "./http";
import { readWorkLanguageCurrentInProcess } from "./work-language-sync";

export function toAccountApiError(error: unknown): never {
  if (error instanceof LogsetApiError) {
    throw new ApiError(error.status, error.code, error.message, error.details);
  }
  throw error;
}

function flushLogsetPublicCacheInBackground(env: Bindings): void {
  const edge = env.BANNER_PUBLIC;
  if (!edge) return;
  const runPromise = typeof edge.flushPublicCachePurges === "function"
    ? edge.flushPublicCachePurges()
    : typeof edge.purgeTags === "function"
      ? flushCachePurgesWithPurger(env.LOGSET_DB, (tags) => edge.purgeTags(tags))
      : null;
  if (!runPromise) return;
  waitUntil(
    runPromise.then(
      (result) => {
        if (result.outcome !== "idle") {
          console.log(JSON.stringify({ message: "logset public cache purge flushed from account", ...result }));
        }
      },
      (error: unknown) => {
        console.error(JSON.stringify({
          message: "logset public cache purge from account threw",
          error: error instanceof Error ? error.message : String(error),
        }));
      },
    ),
  );
}

export function createAccountLogsetRuntime(env: Bindings): LogsetRuntime {
  return {
    db: env.LOGSET_DB,
    publicOrigin: env.LOGSET_PUBLIC_ORIGIN,
    limitOperation: async (key: string) => {
      if (!(await env.LOGSET_OPERATION_LIMITER.limit({ key })).success) {
        throw new LogsetApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    flushPublicCachePurges: () => flushLogsetPublicCacheInBackground(env),
    currentAccountWorkLanguages: (scope, deadline) => readWorkLanguageCurrentInProcess(env, scope, deadline),
    issueLi1Link: async (input) => {
      const issued = await issueLogsetLi1Link(env, {
        userId: input.userId,
        accountSessionId: input.accountSessionId,
        circleId: input.circleId,
        workId: input.workId,
        outputId: input.publicOutputId,
        destinationUrl: input.destinationUrl,
      });
      if (issued.source !== "logset") {
        throw new LogsetApiError(503, "INVALID_ACCOUNT_RESPONSE", "発行したリンクのソースを確認できませんでした。");
      }
      return {
        id: issued.id,
        code: issued.code,
        fixedUrl: issued.fixedUrl,
        destinationUrl: issued.destinationUrl,
        workId: issued.workId,
        source: "logset",
      };
    },
  };
}
