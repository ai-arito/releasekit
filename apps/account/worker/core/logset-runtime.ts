import { requirePermissionForUser } from "./permissions";
import { schedulePurge } from "./public-cache";
import {
  flushCachePurgesWithPurger,
  LogsetApiError,
  type LogsetRuntime,
} from "@service-arito/logset-core/worker";
import { authorizeLogsetSession } from "./internal-sso";
import { issueServiceLink, internalLinkSession } from "./shared-account";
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
  schedulePurge("logset", runPromise);
}

type LogsetAccess = Awaited<ReturnType<typeof authorizeLogsetSession>>;

export function createAccountLogsetRuntime(env: Bindings, access?: LogsetAccess): LogsetRuntime {
  return {
    db: env.LOGSET_DB,
    publicOrigin: new URL(env.LOGSET_PUBLIC_ORIGIN).origin,
    li1ShortOrigin: env.LI1_SHORT_ORIGIN,
    limitOperation: async (key: string) => {
      if (!(await env.LOGSET_OPERATION_LIMITER.limit({ key })).success) {
        throw new LogsetApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
      }
    },
    flushPublicCachePurges: () => flushLogsetPublicCacheInBackground(env),
    currentAccountWorkLanguages: (scope, deadline) => readWorkLanguageCurrentInProcess(env, scope, deadline),
    issueLi1Link: async (input) => {
      const issued = await issueLogsetLi1Link(env, input, access);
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

async function issueLogsetLi1Link(env: Bindings, input: Parameters<LogsetRuntime["issueLi1Link"]>[0], access?: LogsetAccess) {
  if (access?.account.id !== input.userId || access.accountSessionId !== input.accountSessionId) {
    access = await authorizeLogsetSession(env, await internalLinkSession(env, input));
  }
  const circle = access.circles.find((item) => item.id === input.circleId);
  if (!circle?.permissions.includes("logset.create")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この更新履歴のリンクを発行する権限がありません。");
  }
  if (!circle.works.some(work => work.id === input.workId)) throw new ApiError(404, "NOT_FOUND", "作品が見つかりません。");
  await requirePermissionForUser(env.DB, input.userId, input.circleId, "link.create");
  const destination = new URL(input.destinationUrl);
  const allowedPathnames = new Set([
    `/p/${input.publicOutputId}`,
    `/o/${input.publicOutputId}.json`,
  ]);
  if (
    destination.origin !== new URL(env.LOGSET_PUBLIC_ORIGIN).origin
    || !allowedPathnames.has(destination.pathname)
    || destination.username
    || destination.password
    || destination.search
    || destination.hash
  ) {
    throw new ApiError(422, "INVALID_LOGSET_URL", "更新履歴の公開URLを確認してください。");
  }

  return issueServiceLink(env, {
    source: "logset", userId: input.userId, circleId: input.circleId, workId: input.workId,
    destinationUrl: input.destinationUrl, issuanceId: input.publicOutputId,
  });
}
