import * as Sentry from "@sentry/cloudflare";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { ZodType } from "zod";
import { BannerApiError } from "@service-arito/banner-core/worker";
import { sha256 } from "./crypto";
import type { AppEnv } from "../types";

export class ApiError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500 | 503,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly retryAfter?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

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
    if (error.retryAfter) c.header('Retry-After', error.retryAfter);
    return c.json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
        requestId: c.get("requestId"),
      },
    }, error.status);
  }
  if (error instanceof BannerApiError) {
    return c.json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
        requestId: c.get("requestId"),
      },
    }, error.status);
  }
  // 想定外のエラーは応答を返してしまうと Sentry が拾えないため、ここで送る。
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

export const SESSION_COOKIE = "__Host-banner_session";
const SSO_COOKIE_PREFIX = "__Host-banner_sso_";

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

async function ssoCookieName(state: string): Promise<string> {
  return SSO_COOKIE_PREFIX + (await sha256(state)).slice(0, 16);
}

export async function writeSsoCookie(c: Context<AppEnv>, state: string): Promise<void> {
  setCookie(c, await ssoCookieName(state), state, { ...cookieBase, maxAge: 10 * 60 });
}

export async function readSsoCookie(c: Context<AppEnv>, state: string): Promise<string | undefined> {
  return getCookie(c, await ssoCookieName(state));
}

export async function clearSsoCookie(c: Context<AppEnv>, state: string): Promise<void> {
  deleteCookie(c, await ssoCookieName(state), cookieBase);
}
