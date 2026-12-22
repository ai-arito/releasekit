import {
  ClipApiError,
  type ClipEnv,
  type ClipIngestBridge,
  type ClipIngestRpcResult,
  type ClipPluginConfig,
  type ClipProjectScope,
  type ClipProjectSettingsPatch,
  type DsnSetupInfo,
  type EngineId,
  type ProjectSetup,
  type SymbolUploadTokenResult,
} from "@service-arito/clip-core/worker";
import type { Bindings } from "../types";
import { ApiError } from "./http";

const VALID_API_STATUSES: readonly ApiError["status"][] = [400, 401, 403, 404, 409, 410, 413, 415, 422, 429, 500, 503, 507];

export function toAccountClipStatus(status: number): ApiError["status"] {
  return VALID_API_STATUSES.find((code) => code === status) ?? (status >= 400 && status < 500 ? 400 : 503);
}

export function toAccountClipApiError(error: unknown): never {
  if (error instanceof ClipApiError) {
    const details = error.details && typeof error.details === "object" && !Array.isArray(error.details)
      ? (error.details as Record<string, unknown>)
      : undefined;
    throw new ApiError(toAccountClipStatus(error.status), error.code, error.message, details);
  }
  throw error;
}

async function callIngestRpc<T>(
  env: Bindings,
  invoke: (binding: NonNullable<Bindings["CLIP_INGEST"]>) => Promise<ClipIngestRpcResult<T>>,
): Promise<T> {
  const binding = env.CLIP_INGEST;
  if (!binding) {
    throw new ClipApiError(503, "CLIP_INGEST_UNAVAILABLE", "Clip 取り込みワーカーへ接続できませんでした。");
  }
  let result: ClipIngestRpcResult<T>;
  try {
    result = await invoke(binding);
  } catch (error) {
    console.error(JSON.stringify({
      message: "clip ingest rpc call failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    throw new ClipApiError(503, "CLIP_INGEST_UNAVAILABLE", "Clip 取り込みワーカーへの接続に失敗しました。");
  }
  if (!result.ok) {
    throw new ClipApiError(result.status, result.code, result.message, result.details);
  }
  return result.data;
}

export function createAccountClipIngestBridge(env: Bindings): ClipIngestBridge {
  return {
    getProjectSetup: (scope: ClipProjectScope): Promise<ProjectSetup> =>
      callIngestRpc(env, (b) => b.getProjectSetup(scope)),
    updateProjectSettings: (scope: ClipProjectScope, patch: ClipProjectSettingsPatch): Promise<ProjectSetup> =>
      callIngestRpc(env, (b) => b.updateProjectSettings(scope, patch)),
    rotateIngestToken: (scope: ClipProjectScope): Promise<ProjectSetup> =>
      callIngestRpc(env, (b) => b.rotateIngestToken(scope)),
    getProjectDsnSetup: (scope: ClipProjectScope): Promise<DsnSetupInfo> =>
      callIngestRpc(env, (b) => b.getProjectDsnSetup(scope)),
    rotateProjectDsnKey: (scope: ClipProjectScope): Promise<{ dsn: DsnSetupInfo; setup: ProjectSetup }> =>
      callIngestRpc(env, (b) => b.rotateProjectDsnKey(scope)),
    getProjectPluginConfig: (scope: ClipProjectScope): Promise<ClipPluginConfig> =>
      callIngestRpc(env, (b) => b.getProjectPluginConfig(scope)),
    sendTestError: (scope: ClipProjectScope, engine: EngineId) =>
      callIngestRpc(env, (b) => b.sendTestError(scope, engine)),
    resymbolicateIssue: (scope: ClipProjectScope, issueId: string): Promise<unknown> =>
      callIngestRpc(env, (b) => b.resymbolicateIssue(scope, issueId)),
    issueSymbolUploadToken: (scope: ClipProjectScope, ttlSeconds?: number): Promise<SymbolUploadTokenResult> =>
      callIngestRpc(env, (b) => b.issueSymbolUploadToken(scope, ttlSeconds)),
  };
}

export function createAccountClipEnv(env: Bindings): ClipEnv {
  return {
    DB: env.CLIP_DB,
    APP_ORIGIN: env.CLIP_PUBLIC_ORIGIN,
    LOGSET_PUBLIC_ORIGIN: env.LOGSET_PUBLIC_ORIGIN,
    ACCOUNT_ORIGIN: env.APP_ORIGIN,
    TOKEN_ENCRYPTION_KEY: "",
    CLIP_EVENTS: env.CLIP_EVENTS,
    CLIP_SYMBOLS: env.CLIP_SYMBOLS,
    SYMBOL_UPLOAD_LIMITER: env.CLIP_SYMBOL_UPLOAD_LIMITER,
    CLIP_MAX_SYMBOLS_BYTES: env.CLIP_MAX_SYMBOLS_BYTES,
    CLIP_PROJECT_SYMBOLS_MAX_BYTES: env.CLIP_PROJECT_SYMBOLS_MAX_BYTES,
    CLIP_DAILY_R2_PUT_LIMIT: env.CLIP_DAILY_R2_PUT_LIMIT,
    clipIngestBridge: createAccountClipIngestBridge(env),
  };
}
