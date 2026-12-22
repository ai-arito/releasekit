import { featureRequest, requestError } from "../../shared/api";
import { ApiClientError } from "../../../lib/api";

async function request(path: string, init?: RequestInit) {
  const response = await featureRequest("li1", path, init);
  if (response.ok) return response;
  const { code, message, details } = requestError(await response.json().catch(() => null) ?? {});
  throw new ApiClientError(response.status, code, message, init ? details : undefined);
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await request(path, init ?? {});
  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    throw new ApiClientError(502, "INVALID_RESPONSE", "応答を確認できませんでした。再試行してください。");
  }
  return (payload as { data: T }).data;
}

export async function download(path: string, filename: string): Promise<void> {
  const response = await request(path);
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
