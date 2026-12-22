import { cacheGeneration, clearCache, setCacheUser } from "../../../lib/api-cache";
import { featureRequest, featureUrl, requestError } from "../../shared/api";
import { ApiClientError as AccountError, errorMessage as accountErrorMessage } from "../../../lib/api";
export { jsonBody } from "../../../lib/api";

export class ApiClientError extends AccountError {
  constructor(status: number, code: string, message: string, public readonly requestId: string | null,
    details?: Record<string, unknown>, public readonly retryAfter?: string | null) {
    super(status, code, message, details);
  }
}

function unwrap<T>(payload: unknown, status: number, retryAfter: string | null): T {
  if (status >= 200 && status < 300) return (payload as { data: T }).data;
  if (status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event("banner:session-expired"));
  const { code, message, requestId, details } = requestError(payload);
  throw new ApiClientError(
    status, code, message, requestId,
    details && typeof details === "object" && !Array.isArray(details) ? details : undefined,
    retryAfter,
  );
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await featureRequest("banner", path, init);
  return unwrap<T>(await response.json(), response.status, response.headers.get("Retry-After"));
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
    const generation = cacheGeneration();
    const xhr = new XMLHttpRequest();
    function abort() {
      xhr.abort();
      reject(new DOMException("Aborted", "AbortError"));
    }
    if (options.signal?.aborted) return abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => options.signal?.removeEventListener("abort", abort);
    xhr.open(options.method, featureUrl("banner", path), true);
    xhr.withCredentials = false;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)));
      options.onProgress?.({ loaded: event.loaded, total: event.total, percent });
    };
    xhr.onload = () => {
      try {
        if (generation !== cacheGeneration()) return abort();
        if (xhr.status === 401) setCacheUser(null);
        else if (xhr.status === 403 || xhr.status === 404 || xhr.status === 409 || (xhr.status >= 200 && xhr.status < 300)) clearCache();
        resolve(unwrap<T>(JSON.parse(xhr.responseText), xhr.status, xhr.getResponseHeader("Retry-After")));
      } catch (error) {
        reject(error instanceof SyntaxError
          ? new ApiClientError(xhr.status || 502, "INVALID_RESPONSE", "応答を確認できませんでした。", null)
          : error);
      }
    };
    xhr.onerror = () => reject(new Error("通信エラーが発生しました。もう一度お試しください。"));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    xhr.send(options.body);
  });
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiClientError && error.status >= 500 && error.requestId
    ? `${error.message}（requestId: ${error.requestId}）`
    : accountErrorMessage(error);
}
