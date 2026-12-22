import { revokeOwnedSession } from "../core/session-revocation";
import { touchSession } from "../core/auth";
import { authorizeBannerSession } from "../core/internal-sso";
import { handleWorkLanguageCurrentRequest, handleWorkLanguageInitializeRequest } from "../core/work-language-sync";
import { z } from "zod";
import { CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { identitySchema, saveContextSchema, summarySchema, searchSchema, themeSchema, verifyInternalSession, readContext, saveContext, workSummary, navigationSearch, saveTheme, internalJson } from "../core/shared-account";
import { intentSchema, selectSchema, intentStatus, requestIntent, selectIntent } from "../core/shared-intent";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";

const paths = CROSS_SERVICE_PATHS.accountInternal;
const sharedPaths = [paths.contextRead, paths.contextWrite, paths.summary, paths.search, paths.theme, paths.aiStatus, paths.ai, paths.aiSelect] as readonly string[];
export const INTERNAL_NO_STORE_HEADERS = { "Cache-Control": "private, no-store", "Cloudflare-CDN-Cache-Control": "no-store" } as const;
const headers = INTERNAL_NO_STORE_HEADERS;

export async function handleSharedInternalRequest(
  env: Bindings,
  request: Request,
  defer?: (operation: Promise<unknown>) => void,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!sharedPaths.includes(path)) return null;
  try {
    if (request.method !== "POST") throw new ApiError(422, "VALIDATION_ERROR", "POSTが必要です。");
    const schema = path === paths.contextWrite ? identitySchema.extend(saveContextSchema.shape)
      : path === paths.summary ? identitySchema.extend(summarySchema.shape)
      : path === paths.search ? identitySchema.extend(searchSchema.shape)
      : path === paths.theme ? identitySchema.extend(themeSchema.shape)
      : path === paths.ai ? identitySchema.extend(intentSchema.shape)
      : path === paths.aiSelect ? identitySchema.extend(selectSchema.shape).extend({ requestId: z.uuid() })
      : identitySchema;
    const input = schema.strict().parse(await internalJson(request));
    const developerMode = await verifyInternalSession(env, input, defer);
    let data: unknown;
    switch (path) {
      case paths.contextRead: data = await readContext(env.DB, input.userId); break;
      case paths.contextWrite: data = await saveContext(env.DB, input.userId, saveContextSchema.parse(inputFields(input, ["context", "expectedRevision"]))); break;
      case paths.summary: data = await workSummary(env, input.userId, summarySchema.parse(inputFields(input, ["targets"]))); break;
      case paths.search: data = await navigationSearch(env, input.userId, searchSchema.parse(inputFields(input, ["query", "context", "limit"]))); break;
      case paths.theme: data = await saveTheme(env, input.userId, themeSchema.parse(inputFields(input, ["theme"])).theme); break;
      case paths.aiStatus: data = intentStatus(env); break;
      case paths.ai: data = await requestIntent(env, input.userId, intentSchema.parse(inputFields(input, ["text", "circleId", "workId"])), crypto.randomUUID(), developerMode); break;
      case paths.aiSelect: data = await selectIntent(env, input.userId, z.string().parse(inputFields(input, ["requestId"]).requestId), selectSchema.parse(inputFields(input, ["screenId", "circleId", "workId"])), developerMode); break;
    }
    return Response.json({ data }, { headers });
  } catch (error) {
    const failure = internalFailure(error);
    if (!(error instanceof ApiError) && !(error instanceof z.ZodError)) console.error("shared account request failed", error);
    const responseHeaders = new Headers(headers);
    new Headers(failure.headers).forEach((value, name) => responseHeaders.set(name, value));
    return Response.json({ error: { code: failure.code, message: failure.message, ...(failure.details ? { details: failure.details } : {}) } }, { status: failure.status, headers: responseHeaders });
  }
}
function inputFields(input: object, fields: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([name]) => fields.includes(name)));
}

function internalFailure(error: unknown) {
  if (error instanceof ApiError) return error;
  if (error instanceof z.ZodError) return new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return new ApiError(500, "INTERNAL_ERROR", "処理中に問題が発生しました。");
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

type Defer = (operation: Promise<unknown>) => void;
type InternalRoute = (env: Bindings, body: unknown, defer?: Defer) => Promise<unknown>;

export function bannerInternalHandler(routes: Record<string, InternalRoute>) {
  return async (env: Bindings, request: Request, defer?: Defer): Promise<Response> => {
    try {
      if (request.method !== "POST") {
        return Response.json({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } }, {
          status: 405, headers: { Allow: "POST" },
        });
      }
      const shared = await handleSharedInternalRequest(env, request, defer);
      if (shared) return shared;
      const path = new URL(request.url).pathname;
      if (path === "/work-languages/v2/current") return handleWorkLanguageCurrentRequest(env, request);
      if (path === "/work-languages/v2/initialize") return handleWorkLanguageInitializeRequest(env, request, "banner", defer);
      if (path === "/sessions/revoke" || path === "/authorization") {
        const input = identitySchema.parse(await jsonInput(request));
        if (path === "/sessions/revoke") {
          return Response.json({ data: await revokeOwnedSession(env.DB, input.userId, input.accountSessionId) });
        }
        const touch = touchSession(env, { userId: input.userId, sessionId: input.accountSessionId });
        if (defer) defer(touch);
        else await touch;
        return Response.json({ data: await authorizeBannerSession(env, input) }, { headers });
      }
      const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
      if (!route) throw new ApiError(404, "NOT_FOUND", "処理が見つかりません。");
      return Response.json({ data: await route(env, await jsonInput(request), defer) });
    } catch (error) {
      const failure = internalFailure(error);
      if (!(error instanceof ApiError || error instanceof z.ZodError)) {
        console.error(JSON.stringify({
          message: "banner internal request failed",
          error: error instanceof Error ? error.message : String(error),
        }));
      }
      return Response.json({ error: { code: failure.code, message: failure.message } }, { status: failure.status, headers });
    }
  };
}
