import { ApiError } from "@service-arito/clip-core/worker";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

export { ApiError };

export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
  const origin = c.req.header("Origin");
  if (!origin || origin !== new URL(c.req.url).origin) {
    throw new ApiError(403, "ORIGIN_REQUIRED", "この操作を許可できませんでした。");
  }
  await next();
};
