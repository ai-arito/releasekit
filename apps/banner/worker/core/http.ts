import { transientD1Response } from "@service-arito/brand";
import * as Sentry from "@sentry/cloudflare";
import type { Context } from "hono";
import { BannerApiError } from "@service-arito/banner-core/worker";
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
  const overloaded = transientD1Response(error, c.req.path, { requestId: c.get("requestId") });
  if (overloaded) return overloaded;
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
