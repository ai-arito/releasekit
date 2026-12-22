import { z } from "zod";
import { CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";
import type { Bindings } from "../types";
import { ApiError } from "./http";
import { resolveBannerCircle, resolveBannerWork } from "../../../account/worker/core/banner-public";

type ResolvedPublicWork = Awaited<ReturnType<typeof resolveBannerWork>>;
type ResolvedPublicCircle = Awaited<ReturnType<typeof resolveBannerCircle>>;
const uuid = z.uuid();

async function readAccount<T extends ResolvedPublicWork | ResolvedPublicCircle>(query: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(
      503, "ACCOUNT_UNAVAILABLE", "ReleaseKitへ接続できませんでした。",
    )), CROSS_SERVICE_LIMITS.timeoutMs);
  });
  try {
    const data = await Promise.race([query, deadline]);
    if (!data) return data;
    const validIds = uuid.safeParse(data.id).success && ("works" in data
      ? data.works.every(work => uuid.safeParse(work.id).success)
      : uuid.safeParse(data.circleId).success);
    if (!validIds || new TextEncoder().encode(JSON.stringify({ data })).length > CROSS_SERVICE_LIMITS.responseBytes) {
      throw new ApiError(503, "INVALID_ACCOUNT_RESPONSE", "ReleaseKitからの応答を確認できませんでした。");
    }
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "INTERNAL_ERROR", "処理中に問題が発生しました。");
  } finally {
    clearTimeout(timer!);
  }
}

const PUBLIC_WORK_CACHE_TTL_MS = 5 * 60 * 1_000;
const PUBLIC_WORK_CACHE_MAX_ENTRIES = 2_000;
const publicWorkCache = new Map<string, { value: ResolvedPublicWork; expiresAt: number }>();

let purgeGeneration = 0;

export function clearPublicWorkCache() {
  purgeGeneration++;
  publicWorkCache.clear();
}

export function cachedPublicWork(workId: string) {
  const current = Date.now();
  const cached = publicWorkCache.get(workId);
  if (cached) {
    if (cached.expiresAt > current) {
      // Refresh insertion order for LRU eviction.
      publicWorkCache.delete(workId);
      publicWorkCache.set(workId, cached);
      return cached.value;
    }
    publicWorkCache.delete(workId);
  }
  return undefined;
}

export async function resolvePublicWork(
  env: Bindings,
  workId: string,
): Promise<ResolvedPublicWork> {
  const cached = cachedPublicWork(workId);
  if (cached !== undefined) return cached;
  const generation = purgeGeneration;
  const resolved = await readAccount(resolveBannerWork(env.ACCOUNT_DB, workId));
  if (generation !== purgeGeneration) return resolved;
  if (publicWorkCache.size >= PUBLIC_WORK_CACHE_MAX_ENTRIES) {
    const oldestKey = publicWorkCache.keys().next().value;
    if (oldestKey !== undefined) publicWorkCache.delete(oldestKey);
  }
  publicWorkCache.set(workId, {
    value: resolved,
    expiresAt: Date.now() + PUBLIC_WORK_CACHE_TTL_MS,
  });
  return resolved;
}

export async function resolvePublicCircle(
  env: Bindings,
  circleId: string,
) {
  return readAccount(resolveBannerCircle(env.ACCOUNT_DB, circleId));
}
