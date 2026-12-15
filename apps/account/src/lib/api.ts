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

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  setActiveRequests(activeRequests + 1);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      credentials: "same-origin",
      ...init,
      headers,
    });
  } finally {
    setActiveRequests(activeRequests - 1);
  }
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
