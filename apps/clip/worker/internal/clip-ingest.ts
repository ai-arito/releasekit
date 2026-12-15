import { WorkerEntrypoint } from "cloudflare:workers";
import {
  ApiError,
  SYMBOL_UPLOAD_TOKEN_TTL_SEC,
  ensureProjectSettings,
  getProjectDsnSetup,
  getProjectPluginConfig,
  getProjectSetup,
  issueSymbolUploadToken,
  resymbolicateIssue,
  rotateIngestToken,
  rotateProjectDsnKey,
  sendTestError,
  updateProjectSettings,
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

function assertNotStopped(env: Bindings): void {
  if (env.SERVICE_EMERGENCY_STOP === "true") {
    throw new ApiError(503, "SERVICE_STOPPED", "サービスを緊急停止しています。");
  }
}

async function runRpc<T>(fn: () => Promise<T>): Promise<ClipIngestRpcResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ok: false,
        status: error.status,
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      };
    }
    console.error(JSON.stringify({
      event: "clip_ingest_rpc_failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      message: "処理中に問題が発生しました。",
    };
  }
}

export class ClipIngestInternalApi extends WorkerEntrypoint<Bindings> {
  async getProjectSetup(scope: ClipProjectScope): Promise<ClipIngestRpcResult<ProjectSetup>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      return getProjectSetup(this.env, scope);
    });
  }

  async updateProjectSettings(
    scope: ClipProjectScope,
    patch: ClipProjectSettingsPatch,
  ): Promise<ClipIngestRpcResult<ProjectSetup>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      return updateProjectSettings(this.env, scope, patch);
    });
  }

  async rotateIngestToken(scope: ClipProjectScope): Promise<ClipIngestRpcResult<ProjectSetup>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      return rotateIngestToken(this.env, scope);
    });
  }

  async getProjectDsnSetup(scope: ClipProjectScope): Promise<ClipIngestRpcResult<DsnSetupInfo>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      return getProjectDsnSetup(this.env, scope);
    });
  }

  async rotateProjectDsnKey(
    scope: ClipProjectScope,
  ): Promise<ClipIngestRpcResult<{ dsn: DsnSetupInfo; setup: ProjectSetup }>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      const dsn = await rotateProjectDsnKey(this.env, scope);
      const setup = await getProjectSetup(this.env, scope);
      return { dsn, setup };
    });
  }

  async getProjectPluginConfig(scope: ClipProjectScope): Promise<ClipIngestRpcResult<ClipPluginConfig>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      return getProjectPluginConfig(this.env, scope);
    });
  }

  async sendTestError(
    scope: ClipProjectScope,
    engine: EngineId,
  ): Promise<ClipIngestRpcResult<Readonly<{
    issueId: string;
    eventId: string;
    externalId: string;
    acceptance: "duplicate" | "sampled_out" | "stored" | "updated";
  }>>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      const waitUntil = (promise: Promise<unknown>) => {
        try {
          this.ctx.waitUntil(promise);
        } catch {
        }
      };
      return sendTestError(this.env, scope, engine, waitUntil);
    });
  }

  async resymbolicateIssue(
    scope: ClipProjectScope,
    issueId: string,
  ): Promise<ClipIngestRpcResult<unknown>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      return resymbolicateIssue(this.env, scope, issueId);
    });
  }

  async issueSymbolUploadToken(
    scope: ClipProjectScope,
    ttlSeconds?: number,
  ): Promise<ClipIngestRpcResult<SymbolUploadTokenResult>> {
    return runRpc(async () => {
      assertNotStopped(this.env);
      const settings = await ensureProjectSettings(this.env, scope);
      const issued = await issueSymbolUploadToken(
        this.env,
        {
          circleId: scope.circleId,
          projectId: scope.projectId,
          tokenRotatedAt: settings.token_rotated_at,
        },
        ttlSeconds ?? SYMBOL_UPLOAD_TOKEN_TTL_SEC,
      );
      const origin = this.env.APP_ORIGIN.replace(/\/+$/u, "");
      return {
        token: issued.token,
        expiresAt: issued.expiresAt,
        ttlSeconds: ttlSeconds ?? SYMBOL_UPLOAD_TOKEN_TTL_SEC,
        commandExample: `SENTRY_AUTH_TOKEN=${issued.token} sentry-cli --url ${origin} debug-files upload --org ${scope.circleId} --project ${scope.projectId} ./symbols`,
        directUploadEndpoint: `${origin}/api/v1/projects/${encodeURIComponent(scope.projectId)}/symbols/dif`,
      };
    });
  }
}
