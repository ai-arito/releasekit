import * as Sentry from "@sentry/cloudflare";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { ZodType } from "zod";
import { LogsetApiError as ApiError } from "@service-arito/logset-core/worker";
import type { AppEnv } from "../types";

export { ApiError };

export async function parseJson<T>(c: Context<AppEnv>, schema: ZodType<T>): Promise<T> {
  let input: unknown;
  try {
    input = await c.req.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "JSON形式のリクエストが必要です。");
  }
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", {
      fields: result.error.flatten().fieldErrors,
    });
  }
  return result.data;
}

export function jsonData<T>(c: Context<AppEnv>, data: T, status: 200 | 201 = 200): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json({ data }, status);
}

export function errorResponse(c: Context<AppEnv>, error: unknown): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  if (error instanceof ApiError) {
    return c.json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
        requestId: c.get("requestId"),
      },
    }, error.status);
  }
  Sentry.captureException(error);
  console.error(JSON.stringify({
    message: "unhandled request error",
    error: error instanceof Error ? error.message : String(error),
    requestId: c.get("requestId"),
    path: c.req.path,
  }));
  return c.json({
    error: {
      code: "INTERNAL_ERROR",
      message: "処理中に問題が発生しました。",
      requestId: c.get("requestId"),
    },
  }, 500);
}

export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    await next();
    return;
  }
  const origin = c.req.header("Origin");
  if (!origin || origin !== new URL(c.req.url).origin) {
    throw new ApiError(403, "INVALID_ORIGIN", "この送信元からの操作は許可されていません。");
  }
  await next();
};

export const SESSION_COOKIE = "__Host-logset_session";
const SSO_COOKIE_PREFIX = "__Host-logset_sso_";

const cookieBase = {
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "Lax" as const,
};

export function readCookie(c: Context<AppEnv>, name: string): string | undefined {
  return getCookie(c, name);
}

export function writeSessionCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, SESSION_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, cookieBase);
}

export function ssoCookieName(stateHash: string): string {
  return `${SSO_COOKIE_PREFIX}${stateHash.slice(0, 16)}`;
}

export function writeSsoCookie(c: Context<AppEnv>, stateHash: string, value: string): void {
  setCookie(c, ssoCookieName(stateHash), value, { ...cookieBase, maxAge: 10 * 60 });
}

export function clearSsoCookie(c: Context<AppEnv>, stateHash: string): void {
  deleteCookie(c, ssoCookieName(stateHash), cookieBase);
}
