import { transientD1Response } from "@service-arito/brand";
import type { Bindings } from "../types";
import { ApiError } from "./http";
import { enforceBindingRateLimit, positiveIntegerEnv, requestNetworkKey, reserveDailyBudget } from "./db";

export async function limitClientRegistration(
  request: Request,
  env: Bindings,
  requestId: string,
  path: string,
): Promise<Response | null> {
  if (request.method !== "POST" || path !== "/oauth/register") return null;
  try {
    await enforceBindingRateLimit(
      env.OAUTH_REGISTER_IP_LIMITER,
      `oauth-register:ip:${requestNetworkKey(request)}`,
    );
    await enforceBindingRateLimit(
      env.OAUTH_REGISTER_GLOBAL_LIMITER,
      "oauth-register:global",
    );
    const dailyLimit = positiveIntegerEnv(env.DAILY_OAUTH_REGISTER_LIMIT, "DAILY_OAUTH_REGISTER_LIMIT");
    if (!await reserveDailyBudget(env.DB, "oauth_register", 1, dailyLimit)) {
      throw new ApiError(429, "RATE_LIMITED", "しばらく待ってからもう一度お試しください。", undefined, {
        "Retry-After": "3600",
      });
    }
    return null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) return error.toResponse(requestId);
    const overloaded = transientD1Response(error, path, { requestId });
    if (overloaded) return overloaded;
    throw error;
  }
}
