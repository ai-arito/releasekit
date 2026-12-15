export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly requestId: string | null,
    public readonly details?: Record<string, unknown>,
    public readonly retryAfter?: string | null,
  ) {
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
    response = await fetch(`/api/v1${path}`, {
      credentials: "same-origin",
      ...init,
    });
  } finally {
    setActiveRequests(activeRequests - 1);
  }
  const payload: unknown = await response.json();
  if (!response.ok) {
    if (response.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event('banner:session-expired'));
    const error = payload as { error?: { code?: unknown; message?: unknown; requestId?: unknown; details?: unknown } };
    throw new ApiClientError(
      response.status,
      typeof error.error?.code === "string" ? error.error.code : "REQUEST_FAILED",
      typeof error.error?.message === "string" ? error.error.message : "処理を完了できませんでした。",
      typeof error.error?.requestId === "string" ? error.error.requestId : null,
      error.error?.details !== null && typeof error.error?.details === "object" && !Array.isArray(error.error.details)
        ? error.error.details as Record<string, unknown> : undefined,
      response.headers.get('Retry-After'),
    );
  }
  const wrapped = payload as { data?: T };
  return wrapped.data as T;
}

export function apiWithProgress<T>(
  path: string,
  options: {
    method: "POST" | "PATCH";
    body: FormData;
    signal?: AbortSignal;
    onProgress?: (progress: { loaded: number; total: number; percent: number }) => void;
  },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    let counted = false;
    const finishCount = () => {
      if (!counted) return;
      counted = false;
      setActiveRequests(Math.max(0, activeRequests - 1));
    };
    const cleanup = () => {
      finishCount();
      options.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      xhr.abort();
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    if (options.signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    xhr.open(options.method, `/api/v1${path}`, true);
    xhr.withCredentials = false;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)));
      options.onProgress?.({ loaded: event.loaded, total: event.total, percent });
    };
    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      let payload: unknown = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        reject(new ApiClientError(xhr.status || 502, "INVALID_RESPONSE", "応答を確認できませんでした。", null));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        if (xhr.status === 401 && typeof window !== "undefined") {
          window.dispatchEvent(new Event("banner:session-expired"));
        }
        const error = payload as { error?: { code?: unknown; message?: unknown; requestId?: unknown; details?: unknown } };
        reject(new ApiClientError(
          xhr.status,
          typeof error.error?.code === "string" ? error.error.code : "REQUEST_FAILED",
          typeof error.error?.message === "string" ? error.error.message : "処理を完了できませんでした。",
          typeof error.error?.requestId === "string" ? error.error.requestId : null,
          error.error?.details !== null && typeof error.error?.details === "object" && !Array.isArray(error.error?.details)
            ? error.error.details as Record<string, unknown>
            : undefined,
          xhr.getResponseHeader("Retry-After"),
        ));
        return;
      }
      const wrapped = payload as { data?: T };
      resolve(wrapped.data as T);
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("通信エラーが発生しました。もう一度お試しください。"));
    };
    xhr.onabort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    counted = true;
    setActiveRequests(activeRequests + 1);
    xhr.send(options.body);
  });
}

export function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError && error.status >= 500 && error.requestId) {
    return `${error.message}（requestId: ${error.requestId}）`;
  }
  return error instanceof Error ? error.message : "処理を完了できませんでした。";
}
