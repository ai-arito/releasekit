import { isPublicUninstrumentedRequest } from "./request-telemetry";
import * as Sentry from "@sentry/cloudflare";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { ZodType } from "zod";
import { BannerApiError } from "@service-arito/banner-core/worker";
import { ClipApiError } from "@service-arito/clip-core/worker";
import { Li1ApiError } from "@service-arito/li1-core/worker";
import { LogsetApiError } from "@service-arito/logset-core/worker";
import { toAccountClipStatus } from "./clip-runtime";
import { isTheme, type Theme } from "../../shared/theme";
import type { AppEnv, AuthenticationMethod } from "../types";

export class ApiError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 422 | 429 | 500 | 503 | 507,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly headers?: HeadersInit,
  ) {
    super(message);
    this.name = "ApiError";
  }

  toResponse(requestId: string): Response {
    return Response.json({
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
        requestId,
      },
    }, { status: this.status, headers: this.headers });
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

export function jsonData<T>(c: Context<AppEnv>, data: T, status: 200 | 201 | 202 = 200): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json({ data }, status);
}

export function errorResponse(c: Context<AppEnv>, error: unknown): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  if (error instanceof ApiError) {
    const response = error.toResponse(c.get("requestId"));
    return c.newResponse(response.body, response);
  }
  if (error instanceof LogsetApiError || error instanceof BannerApiError) {
    const response = new ApiError(error.status, error.code, error.message, error.details).toResponse(c.get("requestId"));
    return c.newResponse(response.body, response);
  }
  if (error instanceof Li1ApiError) {
    const headers = error.retryAfter ? { "Retry-After": error.retryAfter } : undefined;
    const response = new ApiError(error.status, error.code, error.message, error.details, headers).toResponse(c.get("requestId"));
    return c.newResponse(response.body, response);
  }
  if (error instanceof ClipApiError) {
    const details = error.details && typeof error.details === "object" && !Array.isArray(error.details)
      ? (error.details as Record<string, unknown>)
      : undefined;
    const response = new ApiError(toAccountClipStatus(error.status), error.code, error.message, details).toResponse(c.get("requestId"));
    return c.newResponse(response.body, response);
  }

  if (!isPublicUninstrumentedRequest(c.req.raw)) Sentry.captureException(error);
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({
    message: "unhandled request error",
    error: message,
    requestId: c.get("requestId"),
    path: c.req.path,
  }));
  return c.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "処理中に問題が発生しました。",
        requestId: c.get("requestId"),
      },
    },
    500,
  );
}

export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    await next();
    return;
  }
  const origin = c.req.header("Origin");
  const requestOrigin = new URL(c.req.url).origin;
  if (!origin || origin !== requestOrigin) {
    throw new ApiError(403, "INVALID_ORIGIN", "この送信元からの操作は許可されていません。");
  }
  await next();
};

export const SESSION_COOKIE = "__Host-account_session";
export const BROWSER_RECOGNITION_COOKIE = "__Host-account_browser";
export const SIGNUP_COOKIE = "__Host-account_signup";
export const CHALLENGE_COOKIE = "__Host-account_challenge";
export const EMAIL_VERIFICATION_COOKIE = "__Host-account_email_verification";
export const REAUTHENTICATION_COOKIE = "__Host-account_reauthentication";
export const OAUTH_COOKIE = "__Host-account_oauth";
export const ACCOUNT_RESTORATION_COOKIE = "__Host-account_restoration";
export const LAST_AUTHENTICATION_METHOD_COOKIE = "__Host-account_last_auth";
export const THEME_COOKIE = "__Host-account_theme";

const lastAuthenticationMethodMaxAge = 180 * 24 * 60 * 60;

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

export function writeBrowserRecognitionCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, BROWSER_RECOGNITION_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, cookieBase);
  clearThemeCookie(c);
}

export function writeThemeCookie(c: Context<AppEnv>, theme: Theme, maxAgeSeconds: number): void {
  setCookie(c, THEME_COOKIE, theme, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearThemeCookie(c: Context<AppEnv>): void {
  if (getCookie(c, THEME_COOKIE) !== undefined) deleteCookie(c, THEME_COOKIE, cookieBase);
}

export function readThemeCookie(c: Context<AppEnv>): Theme | null {
  const value = getCookie(c, THEME_COOKIE);
  return isTheme(value) ? value : null;
}

export function writeSignupCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, SIGNUP_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearSignupCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SIGNUP_COOKIE, cookieBase);
}

export function writeChallengeCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, CHALLENGE_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearChallengeCookie(c: Context<AppEnv>): void {
  deleteCookie(c, CHALLENGE_COOKIE, cookieBase);
}

export function writeEmailVerificationCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, EMAIL_VERIFICATION_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearEmailVerificationCookie(c: Context<AppEnv>): void {
  deleteCookie(c, EMAIL_VERIFICATION_COOKIE, cookieBase);
}

export function writeReauthenticationCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, REAUTHENTICATION_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearReauthenticationCookie(c: Context<AppEnv>): void {
  deleteCookie(c, REAUTHENTICATION_COOKIE, cookieBase);
}

export function writeOAuthCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, OAUTH_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearOAuthCookie(c: Context<AppEnv>): void {
  deleteCookie(c, OAUTH_COOKIE, cookieBase);
}

export function writeAccountRestorationCookie(c: Context<AppEnv>, value: string, maxAgeSeconds: number): void {
  setCookie(c, ACCOUNT_RESTORATION_COOKIE, value, { ...cookieBase, maxAge: maxAgeSeconds });
}

export function clearAccountRestorationCookie(c: Context<AppEnv>): void {
  deleteCookie(c, ACCOUNT_RESTORATION_COOKIE, cookieBase);
}

export function redirectToErrorPage(c: Context<AppEnv>, error: unknown): Response {
  const code = error instanceof ApiError ? error.code : "INTERNAL_ERROR";
  if (!(error instanceof ApiError)) {
    console.error(JSON.stringify({
      message: "browser navigation error",
      error: error instanceof Error ? error.message : String(error),
      requestId: c.get("requestId"),
      path: c.req.path,
    }));
  }
  c.header("Cache-Control", "private, no-store");
  return c.redirect(`${c.env.APP_ORIGIN}/error?code=${encodeURIComponent(code)}`, 303);
}

export function readLastAuthenticationMethodCookie(c: Context<AppEnv>): AuthenticationMethod | null {
  const method = readCookie(c, LAST_AUTHENTICATION_METHOD_COOKIE);
  return method === "passkey" || method === "google" || method === "discord" || method === "github" || method === "email"
    ? method
    : null;
}

export function writeLastAuthenticationMethodCookie(
  c: Context<AppEnv>,
  method: AuthenticationMethod,
): void {
  setCookie(c, LAST_AUTHENTICATION_METHOD_COOKIE, method, {
    ...cookieBase,
    maxAge: lastAuthenticationMethodMaxAge,
  });
}

export function appAuthConfig(c: Context<AppEnv>): { origin: string; rpId: string; rpName: string } {
  const url = new URL(c.req.url);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return {
    origin: local ? url.origin : c.env.APP_ORIGIN,
    rpId: local ? url.hostname : c.env.RP_ID,
    rpName: c.env.RP_NAME,
  };
}
