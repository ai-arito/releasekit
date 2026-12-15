export class ApiClientError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
    this.name = "ApiClientError";
  }
}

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

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  setActiveRequests(activeRequests + 1);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { credentials: "same-origin", ...init });
  } finally {
    setActiveRequests(activeRequests - 1);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload ?? {}) as { error?: { code?: unknown; message?: unknown; details?: unknown } };
    throw new ApiClientError(response.status,
      typeof error.error?.code === "string" ? error.error.code : "REQUEST_FAILED",
      typeof error.error?.message === "string" ? error.error.message : "処理を完了できませんでした。",
      error.error?.details,
    );
  }
  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    throw new ApiClientError(502, "INVALID_RESPONSE", "応答を確認できませんでした。再試行してください。");
  }
  return (payload as { data: T }).data;
}

export async function download(path: string, filename: string): Promise<void> {
  setActiveRequests(activeRequests + 1);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { credentials: "same-origin" });
  } finally {
    setActiveRequests(activeRequests - 1);
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null) ?? {}) as { error?: { code?: unknown; message?: unknown } };
    throw new ApiClientError(response.status,
      typeof payload.error?.code === "string" ? payload.error.code : "REQUEST_FAILED",
      typeof payload.error?.message === "string" ? payload.error.message : "処理を完了できませんでした。",
    );
  }
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "処理を完了できませんでした。";
}
