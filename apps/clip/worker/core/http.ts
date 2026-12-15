import * as Sentry from "@sentry/cloudflare";
import { ApiError } from "@service-arito/clip-core/worker";
import type { Context, MiddlewareHandler } from "hono";
import type { ZodType } from "zod";
import type { AppEnv } from "../types";

export { ApiError };
export const SESSION_COOKIE = "__Host-clip_session";
export const SSO_COOKIE = "__Host-clip_sso";

export function jsonData<T>(c: Context<AppEnv>, data: T, status: 200 | 201 = 200): Response {
  return c.json({ data }, status);
}

export async function parseJson<T>(c: Context<AppEnv>, schema: ZodType<T>): Promise<T> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "JSONを確認してください。");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", parsed.error.flatten());
  }
  return parsed.data;
}

export function readCookie(c: Context<AppEnv>, name: string): string | null {
  const header = c.req.header("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}

export function writeSessionCookie(c: Context<AppEnv>, token: string, maxAge: number): void {
  c.header("Set-Cookie", cookie(SESSION_COOKIE, token, maxAge), { append: true });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  c.header("Set-Cookie", cookie(SESSION_COOKIE, "", 0), { append: true });
}

export function writeSsoCookie(c: Context<AppEnv>, token: string): void {
  c.header("Set-Cookie", cookie(SSO_COOKIE, token, 10 * 60), { append: true });
}

export function clearSsoCookie(c: Context<AppEnv>): void {
  c.header("Set-Cookie", cookie(SSO_COOKIE, "", 0), { append: true });
}

export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
  const origin = c.req.header("Origin");
  if (!origin || origin !== new URL(c.req.url).origin) {
    throw new ApiError(403, "ORIGIN_REQUIRED", "この操作を許可できませんでした。");
  }
  await next();
};

export function errorResponse(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof ApiError) {
    return new Response(JSON.stringify({
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
        requestId: c.get("requestId"),
      },
    }), {
      status: error.status,
      headers: { "Content-Type": "application/json; charset=UTF-8" },
    });
  }
  Sentry.captureException(error);
  console.error(JSON.stringify({
    message: "clip request failed",
    requestId: c.get("requestId"),
    error: error instanceof Error ? error.message : String(error),
  }));
  return c.json({
    error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。", requestId: c.get("requestId") },
  }, 500);
}
