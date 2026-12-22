import { cachedData, cacheGeneration, clearCache, loadCached, rememberRevision, setCacheUser } from "./api-cache";

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

type ApiEnvelope<T> = { data: T };
type ErrorEnvelope = { error?: { code?: string; message?: string; details?: Record<string, unknown> } };

let sessionExpiredHandler: (() => void) | null = null;

let activeRequests = 0;
const activityListeners = new Set<(active: number) => void>();

export function subscribeToApiActivity(listener: (active: number) => void): () => void {
  activityListeners.add(listener);
  listener(activeRequests);
  return () => { activityListeners.delete(listener); };
}

function setActiveRequests(next: number) {
  if (next === activeRequests) return;
  activeRequests = next;
  for (const listener of activityListeners) listener(next);
}

export function onSessionExpired(handler: () => void): () => void {
  sessionExpiredHandler = handler;
  return () => {
    if (sessionExpiredHandler === handler) sessionExpiredHandler = null;
  };
}

function endsSession(path: string, method?: string) {
  if (method === "DELETE") return path === "/account/me";
  return method === "POST" && (path === "/auth/logout" ||
    path === "/account/me/revoke-all-access" || path === "/auth/email-change/cancel");
}

export async function trackedFetch(path: string, init?: RequestInit) {
  const generation = cacheGeneration();
  setActiveRequests(activeRequests + 1);
  try {
    const response = await fetch("/api/v1" + path, { credentials: "same-origin", ...init });
    if (path === "/auth/providers" && (init?.method ?? "GET") === "GET") return response;
    if (generation !== cacheGeneration()) throw new DOMException("Session changed", "AbortError");
    if (response.ok && endsSession(path, init?.method)) {
      setCacheUser(null);
    } else if (response.status === 401) {
      setCacheUser(null);
      if (/^\/(li1|banner|clip|logset)\//.test(path)) sessionExpiredHandler?.();
    } else if (response.status === 403 || response.status === 404 ||
        (response.ok && init?.method && init.method !== "GET" && path !== "/account/work-summary" && path !== "/account/work-context")) {
      clearCache();
    }
    return response;
  } finally {
    setActiveRequests(activeRequests - 1);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  if ((!init?.method || init.method === "GET") && /^\/(account\/bootstrap|navigation\/intent|logset\/bootstrap|circles\/[^/?]+(?:\/works|\/overview)?)(?:\?|$)/.test(path)) {
    if (path === "/navigation/intent") {
      const hit = cachedData<T>(path);
      if (hit !== undefined) return hit;
    }
    return loadCached(path, () => request<T>(path, { ...init, signal: null }), init?.signal);
  }
  return request<T>(path, init);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await trackedFetch(path, { ...init, headers });
  const contentType = response.headers.get("Content-Type") ?? "";
  const payload: unknown = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) {
    const errorPayload = isErrorEnvelope(payload) ? payload.error : undefined;
    const error = new ApiClientError(
      response.status,
      errorPayload?.code ?? "REQUEST_FAILED",
      errorPayload?.message ?? "リクエストを完了できませんでした。",
      errorPayload?.details,
    );
    if (error.status === 401 && ["AUTHENTICATION_REQUIRED", "UNAUTHORIZED"].includes(error.code)) sessionExpiredHandler?.();
    throw error;
  }
  if (!isApiEnvelope<T>(payload)) throw new ApiClientError(500, "INVALID_RESPONSE", "サーバーの応答を確認できませんでした。");
  if (path === "/account/work-context" && typeof payload.data === "object" && payload.data &&
      "revision" in payload.data && typeof payload.data.revision === "number") rememberRevision(payload.data.revision);
  return payload.data;
}

function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  return typeof value === "object" && value !== null && "error" in value;
}

function isApiEnvelope<T>(value: unknown): value is ApiEnvelope<T> {
  return typeof value === "object" && value !== null && "data" in value;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "処理を完了できませんでした。";
}

export function jsonBody(value: unknown): Pick<RequestInit, "body" | "headers"> {
  return {
    body: JSON.stringify(value),
    headers: { "Content-Type": "application/json" },
  };
}
