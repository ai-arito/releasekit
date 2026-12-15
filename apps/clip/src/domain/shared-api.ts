import { z } from "zod";
import { CROSS_SERVICE_PATHS, type SaveWorkContextRequest, type PaletteSearchRequest, type WorkTarget, type ThemeSaveRequest, type IntentNavigationRequest, type IntentNavigationSelectionRequest, type WorkContextSnapshot, type WorkSummaryResponse } from "@service-arito/brand/contracts";
import { contextSnapshotSchema, intentResponseSchema, intentSelectionSchema, intentStatusSchema, searchResponseSchema, summaryResponseSchema, themeResponseSchema } from "../../shared/unified-ui-api";
import { notifySessionExpired } from "./api";
import { apiFetch } from "./api-activity";

export class SharedApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}
async function call<T>(
  path: string,
  schema: z.ZodType<T>,
  method: string,
  input?: unknown,
  signal?: AbortSignal,
  notifyOn401 = true,
): Promise<T> {
  const response = await apiFetch(path, { method, credentials: "same-origin", signal, ...(input === undefined ? {} : {
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  }) });
  if (response.status === 401 && notifyOn401) notifySessionExpired();
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new SharedApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。"); }
  if (!response.ok) {
    const parsed = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) }).safeParse(payload);
    if (!parsed.success) throw new SharedApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
    throw new SharedApiError(response.status, parsed.data.error.code, parsed.data.error.message, parsed.data.error.details);
  }
  const parsed = z.object({ data: schema }).strict().safeParse(payload);
  if (!parsed.success) throw new SharedApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
  return parsed.data.data;
}
const paths = CROSS_SERVICE_PATHS.serviceBrowser;

const SWR_TTL_MS = 30_000;
let cacheEpoch = 0;
let prefetchedContext: Promise<WorkContextSnapshot> | null = null;
let cachedContext: { data: WorkContextSnapshot; at: number } | null = null;
const summaryCache = new Map<string, { data: WorkSummaryResponse; at: number }>();

export function clearSharedCaches(): void {
  cacheEpoch += 1;
  prefetchedContext = null;
  cachedContext = null;
  summaryCache.clear();
}

export function prefetchSharedContext(): void {
  if (prefetchedContext || (cachedContext && Date.now() - cachedContext.at < SWR_TTL_MS)) return;
  const epoch = cacheEpoch;
  const promise = call(paths.context, contextSnapshotSchema, "GET", undefined, undefined, false)
    .then((data) => {
      if (epoch === cacheEpoch) {
        cachedContext = { data, at: Date.now() };
      }
      return data;
    })
    .finally(() => {
      if (prefetchedContext === promise) prefetchedContext = null;
    });
  prefetchedContext = promise;
  void promise.catch(() => undefined);
}

export function peekSharedContext(): WorkContextSnapshot | null {
  if (cachedContext && Date.now() - cachedContext.at < SWR_TTL_MS) return cachedContext.data;
  return null;
}

export async function readSharedContext(signal?: AbortSignal): Promise<WorkContextSnapshot> {
  const epoch = cacheEpoch;
  if (prefetchedContext) {
    try {
      return await prefetchedContext;
    } catch {
    }
  }
  const data = await call(paths.context, contextSnapshotSchema, "GET", undefined, signal);
  if (epoch === cacheEpoch) {
    cachedContext = { data, at: Date.now() };
  }
  return data;
}

export async function saveSharedContext(input: SaveWorkContextRequest): Promise<WorkContextSnapshot> {
  const epoch = cacheEpoch;
  const data = await call(paths.context, contextSnapshotSchema, "PUT", input);
  if (epoch === cacheEpoch) {
    cachedContext = { data, at: Date.now() };
  }
  return data;
}

export function peekSharedSummary(targets: readonly WorkTarget[]): WorkSummaryResponse | null {
  const key = targets.map((t) => `${t.circleId}:${t.workId}`).join(",");
  const hit = summaryCache.get(key);
  if (hit && Date.now() - hit.at < SWR_TTL_MS) return hit.data;
  return null;
}

export async function readSharedSummary(targets: readonly WorkTarget[], signal?: AbortSignal): Promise<WorkSummaryResponse> {
  const epoch = cacheEpoch;
  const key = targets.map((t) => `${t.circleId}:${t.workId}`).join(",");
  const data = await call(paths.summary, summaryResponseSchema, "POST", { targets }, signal);
  if (epoch === cacheEpoch) {
    summaryCache.set(key, { data, at: Date.now() });
  }
  return data;
}

export const searchShared = (input: PaletteSearchRequest, signal: AbortSignal) => call(paths.search, searchResponseSchema, "POST", input, signal);
export const saveSharedTheme = (input: ThemeSaveRequest) => call(paths.theme, themeResponseSchema, "PUT", input);
export const readIntentStatus = (signal?: AbortSignal) => call(paths.ai, intentStatusSchema, "GET", undefined, signal);
export const searchIntent = (input: IntentNavigationRequest, signal: AbortSignal) => call(paths.ai, intentResponseSchema, "POST", input, signal);
export const selectIntent = ({ requestId, ...input }: IntentNavigationSelectionRequest) => call(`${paths.ai}/${requestId}/select`, intentSelectionSchema, "POST", input);
