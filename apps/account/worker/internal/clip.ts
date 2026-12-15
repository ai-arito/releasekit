import { integrationServicePermissions } from "../core/service-access";
import { handleSharedInternalRequest, INTERNAL_NO_STORE_HEADERS } from "./shared";
import { revokeOwnedSession } from "../core/session-revocation";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { authenticateIntegrationAccessToken } from "../core/integration-access";
import {
  authorizeClipSession,
  CLIP_SERVICE_PERMISSIONS,
  consumeInternalSsoCode,
  type ClipPermission,
} from "../core/internal-sso";
import { ApiError } from "../core/http";
import { permissionsForUser } from "../core/permissions";
import type { Bindings } from "../types";
import { touchSession } from "../core/auth";

const consumeSchema = z.object({
  clientId: z.literal("clip"),
  redirectUri: z.literal("https://clip.releasekit.example.com/api/v3/auth/callback"),
  code: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  codeVerifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u),
}).strict();

const authorizationSchema = z.object({
  userId: z.uuid(),
  accountSessionId: z.uuid(),
}).strict();

const integrationAuthorizationSchema = z.object({
  accessToken: z.string().min(20).max(512).regex(/^[A-Za-z0-9_-]+$/u),
}).strict();

type CircleRow = { id: string; name: string };
type WorkRow = { id: string; name: string };

async function authorizeIntegration(env: Bindings, accessToken: string) {
  const actor = await authenticateIntegrationAccessToken(env, accessToken);
  if (actor.kind !== "integration") {
    throw new ApiError(403, "INTEGRATION_REQUIRED", "外部連携を確認できませんでした。");
  }
  if (actor.allowedCircleIds === null || actor.allowedCircleIds.length !== 1) {
    throw new ApiError(403, "INTEGRATION_CIRCLE_REQUIRED", "対象サークルを確認できませんでした。");
  }
  const circleId = actor.allowedCircleIds[0];
  if (!circleId) throw new ApiError(403, "INTEGRATION_CIRCLE_REQUIRED", "対象サークルを確認できませんでした。");

  const [circle, integration, workRows] = await Promise.all([
    env.DB.prepare("SELECT id, name FROM circles WHERE id = ? AND status = 'active'")
      .bind(circleId).first<CircleRow>(),
    env.DB.prepare("SELECT name FROM circle_integrations WHERE id = ? AND status = 'active'")
      .bind(actor.integrationId).first<{ name: string }>(),
    env.DB.prepare("SELECT id, name FROM works WHERE circle_id = ? AND status = 'active' ORDER BY name COLLATE NOCASE")
      .bind(circleId).all<WorkRow>(),
  ]);
  if (!circle || !integration) throw new ApiError(403, "INTEGRATION_UNAVAILABLE", "外部連携を利用できません。");

  let permissions = integrationServicePermissions(CLIP_SERVICE_PERMISSIONS.filter((permission) => actor.allowedPermissions.has(permission)), actor.allowedWorkIds);
  let canViewWorks = actor.allowedPermissions.has("work.view");
  if (actor.requireUserPermissions) {
    if (!actor.userId) throw new ApiError(403, "INTEGRATION_USER_REQUIRED", "利用者を確認できませんでした。");
    const userAuthorization = await permissionsForUser(env.DB, actor.userId, circleId);
    permissions = permissions.filter((permission) => userAuthorization.permissions.has(permission));
    canViewWorks = canViewWorks && userAuthorization.permissions.has("work.view");
  }

  const permittedWorks = actor.allowedWorkIds === null
    ? workRows.results
    : workRows.results.filter((work) => actor.allowedWorkIds?.includes(work.id));
  const visible = permissions.length > 0 && canViewWorks;
  return {
    actor: { id: actor.integrationId, userId: actor.userId, name: integration.name },
    circles: visible ? [{
      id: circle.id,
      name: circle.name,
      role: "integration" as const,
      permissions: permissions as ClipPermission[],
      works: permittedWorks,
    }] : [],
  };
}

function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json({ error: { code: error.code, message: error.message, details: error.details } }, { status: error.status, headers: INTERNAL_NO_STORE_HEADERS });
  }
  console.error(JSON.stringify({
    message: "clip internal request failed",
    error: error instanceof Error ? error.message : String(error),
  }));
  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" } },
    { status: 500, headers: INTERNAL_NO_STORE_HEADERS },
  );
}

async function jsonInput(request: Request, maxBytes = 16 * 1024): Promise<unknown> {
  const contentLength = Number.parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (contentLength > maxBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > maxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(422, "INVALID_REQUEST", "リクエストを確認できませんでした。");
  }
}

export async function handleClipInternalRequest(
  env: Bindings,
  request: Request,
  defer?: (operation: Promise<unknown>) => void,
): Promise<Response> {
  try {
    if (request.method !== "POST") {
      return Response.json({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } }, {
        status: 405,
        headers: { Allow: "POST" },
      });
    }
    const shared = await handleSharedInternalRequest(env, request, defer);
    if (shared) return shared;
    const path = new URL(request.url).pathname;
    if (path === "/sso/consume") {
      const input = consumeSchema.parse(await jsonInput(request));
      return Response.json({ data: await consumeInternalSsoCode(env.DB, input) });
    }
    if (path === "/sessions/revoke") {
      const input = z.object({ userId: z.uuid(), accountSessionId: z.uuid() }).strict().parse(await jsonInput(request));
      return Response.json({ data: await revokeOwnedSession(env.DB, input.userId, input.accountSessionId) });
    }
    if (path === "/authorization") {
      const input = authorizationSchema.parse(await jsonInput(request));
      const touch = touchSession(env, { userId: input.userId, sessionId: input.accountSessionId });
      if (defer) defer(touch);
      else await touch;
      return Response.json({ data: await authorizeClipSession(env, input) }, { headers: INTERNAL_NO_STORE_HEADERS });
    }
    if (path === "/integration/authorization") {
      const input = integrationAuthorizationSchema.parse(await jsonInput(request));
      return Response.json({ data: await authorizeIntegration(env, input.accessToken) });
    }
    return Response.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, { status: 404, headers: INTERNAL_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, { status: 422, headers: INTERNAL_NO_STORE_HEADERS });
    }
    return errorResponse(error);
  }
}

export class ClipInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    return handleClipInternalRequest(this.env, request, (operation) => this.ctx.waitUntil(operation));
  }
}
