import { handleSharedInternalRequest, INTERNAL_NO_STORE_HEADERS } from "./shared";
import { revokeOwnedSession } from "../core/session-revocation";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { authorizeLi1Session, consumeInternalSsoCode } from "../core/internal-sso";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";
import { touchSession } from "../core/auth";

const consumeSchema = z.object({
  clientId: z.literal("li1"),
  redirectUri: z.literal("https://li1.releasekit.example.com/api/v1/auth/callback"),
  code: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  codeVerifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u),
}).strict();

const authorizationSchema = z.object({
  userId: z.uuid(),
  accountSessionId: z.uuid(),
}).strict();

function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: INTERNAL_NO_STORE_HEADERS });
  }
  console.error(JSON.stringify({
    message: "li1 internal request failed",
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

export class Li1InternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    try {
      if (request.method !== "POST") {
        return Response.json({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } }, {
          status: 405,
          headers: { Allow: "POST" },
        });
      }
      const defer = (operation: Promise<unknown>) => this.ctx.waitUntil(operation);
      const shared = await handleSharedInternalRequest(this.env, request, defer);
      if (shared) return shared;
      const path = new URL(request.url).pathname;
      if (path === "/sso/consume") {
        const input = consumeSchema.parse(await jsonInput(request));
        return Response.json({ data: await consumeInternalSsoCode(this.env.DB, input) });
      }
      if (path === "/sessions/revoke") {
        const input = z.object({ userId: z.uuid(), accountSessionId: z.uuid() }).strict().parse(await jsonInput(request));
        return Response.json({ data: await revokeOwnedSession(this.env.DB, input.userId, input.accountSessionId) });
      }
      if (path === "/authorization") {
        const input = authorizationSchema.parse(await jsonInput(request));
        defer(touchSession(this.env, { userId: input.userId, sessionId: input.accountSessionId }));
        return Response.json({ data: await authorizeLi1Session(this.env, input) }, { headers: INTERNAL_NO_STORE_HEADERS });
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, { status: 404, headers: INTERNAL_NO_STORE_HEADERS });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return Response.json({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, { status: 422, headers: INTERNAL_NO_STORE_HEADERS });
      }
      return errorResponse(error);
    }
  }
}
