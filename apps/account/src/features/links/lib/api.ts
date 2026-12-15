export class ApiClientError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
    this.name = "ApiClientError";
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/li1${path}`, { credentials: "same-origin", ...init });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload ?? {}) as { error?: { code?: unknown; message?: unknown; details?: unknown } };
    throw new ApiClientError(
      response.status,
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
  const response = await fetch(`/api/v1/li1${path}`, { credentials: "same-origin" });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null) ?? {}) as { error?: { code?: unknown; message?: unknown } };
    throw new ApiClientError(
      response.status,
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
