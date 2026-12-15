import { handleSharedInternalRequest, INTERNAL_NO_STORE_HEADERS } from "./shared";
import { revokeOwnedSession } from "../core/session-revocation";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { authorizeLogsetSession, consumeInternalSsoCode } from "../core/internal-sso";
import { issueServiceLink, verifyInternalSession } from "../core/shared-account";
import type { IssuedServiceLink } from "@service-arito/brand/contracts";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";
import { touchSession } from "../core/auth";
import { handleWorkLanguageCurrentRequest, handleWorkLanguageInitializeRequest } from "../core/work-language-sync";

const consumeSchema = z.object({
  clientId: z.literal("logset"),
  redirectUri: z.literal("https://logset.releasekit.example.com/api/v1/auth/callback"),
  code: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  codeVerifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u),
}).strict();

const authorizationSchema = z.object({
  userId: z.uuid(),
  accountSessionId: z.uuid(),
}).strict();

const issueLi1LinkSchema = authorizationSchema.extend({
  circleId: z.uuid(),
  workId: z.uuid(),
  outputId: z.string().regex(/^[A-Za-z0-9_-]{16}$/u),
  destinationUrl: z.url(),
}).strict();

export async function issueLogsetLi1Link(
  env: Bindings,
  input: z.infer<typeof issueLi1LinkSchema>,
  defer?: (operation: Promise<unknown>) => void,
): Promise<IssuedServiceLink> {
  await verifyInternalSession(env, input, defer);
  const logsetAuthorization = await authorizeLogsetSession(env, input);
  const circle = logsetAuthorization.circles.find((item) => item.id === input.circleId);
  if (!circle?.permissions.includes("logset.create")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この更新履歴のリンクを発行する権限がありません。");
  }
  if (!circle.works.some(work => work.id === input.workId)) throw new ApiError(404, "NOT_FOUND", "作品が見つかりません。");
  const destination = new URL(input.destinationUrl);
  const allowedPathnames = new Set([
    `/p/${input.outputId}`,
    `/o/${input.outputId}.json`,
  ]);
  if (
    destination.origin !== "https://logset.releasekit.example.com"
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
    destinationUrl: input.destinationUrl, issuanceId: input.outputId,
  });
}

function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: INTERNAL_NO_STORE_HEADERS });
  }
  console.error(JSON.stringify({
    message: "logset internal request failed",
    error: error instanceof Error ? error.message : String(error),
  }));
  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" } },
    { status: 500, headers: INTERNAL_NO_STORE_HEADERS },
  );
}

async function jsonInput(request: Request): Promise<unknown> {
  const contentLength = Number.parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (contentLength > 16 * 1024) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > 16 * 1024) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(422, "INVALID_REQUEST", "リクエストを確認できませんでした。");
  }
}

export async function handleLogsetInternalRequest(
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
    if (path === "/work-languages/v2/current") return handleWorkLanguageCurrentRequest(env, request);
    if (path === "/work-languages/v2/initialize") return handleWorkLanguageInitializeRequest(env, request, "logset", defer);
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
      return Response.json({ data: await authorizeLogsetSession(env, input) }, { headers: INTERNAL_NO_STORE_HEADERS });
    }
    if (path === "/li1/links/issue") {
      const input = issueLi1LinkSchema.parse(await jsonInput(request));
      return Response.json({ data: await issueLogsetLi1Link(env, input, defer) });
    }
    return Response.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, { status: 404, headers: INTERNAL_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, { status: 422, headers: INTERNAL_NO_STORE_HEADERS });
    }
    return errorResponse(error);
  }
}

export class LogsetInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    return handleLogsetInternalRequest(this.env, request, (operation) => this.ctx.waitUntil(operation));
  }
}
