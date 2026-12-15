import type { Bindings } from "../types";
import { ApiError } from "./http";

export async function limitSsoStart(env: Bindings, request: Request): Promise<void> {
  const network = request.headers.get("CF-Connecting-IP");
  if (!network) throw new ApiError(429, "NETWORK_REQUIRED", "接続元を確認できませんでした。");
  for (const [limiter, key] of [[env.SSO_IP_LIMITER, network], [env.SSO_TOTAL_LIMITER, "all"]] as const) {
    if (!(await limiter.limit({ key })).success) {
      throw new ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
    }
  }
}

export async function limitOperation(env: Bindings, key: string): Promise<void> {
  if (!(await env.OPERATION_LIMITER.limit({ key })).success) {
    throw new ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
  }
}

export async function limitRead(env: Bindings, key: string): Promise<void> {
  if (!(await env.READ_LIMITER.limit({ key })).success) {
    throw new ApiError(429, "RATE_LIMITED", "しばらくしてからもう一度お試しください。");
  }
}

export async function limitAiSearch(env: Bindings, key: string): Promise<void> {
  if (!(await env.AI_SEARCH_LIMITER.limit({ key })).success) {
    throw new ApiError(429, "RATE_LIMITED", "AI検索は少し時間をおいてからお試しください。");
  }
}
