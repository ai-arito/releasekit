import { ApiError } from "./http";

export async function readBoundedText(message: Request | Response, maximumBytes: number, signal?: AbortSignal): Promise<string> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) throw new Error("Invalid JSON byte limit.");
  const declared = message.headers.get("Content-Length");
  if (declared !== null && /^\d+$/u.test(declared) && Number(declared) > maximumBytes) {
    if (message.body) void message.body.cancel().catch(() => undefined);
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  if (!message.body) throw new ApiError(422, "INVALID_JSON", "JSONを確認してください。");
  if (signal?.aborted) {
    void message.body.cancel().catch(() => undefined);
    throw new ApiError(503, "JSON_READ_ABORTED", "読み込みが中断されました。");
  }
  const reader = message.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  const buffer = new Uint8Array(maximumBytes);
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (signal?.aborted) throw new ApiError(503, "JSON_READ_ABORTED", "読み込みが中断されました。");
      if (chunk.done) break;
      if (chunk.value.byteLength > maximumBytes - bytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
      buffer.set(chunk.value, bytes);
      bytes += chunk.value.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytes));
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "INVALID_JSON", "JSONを確認してください。");
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export async function readBoundedJson(message: Request | Response, maximumBytes: number, signal?: AbortSignal): Promise<unknown> {
  const text=await readBoundedText(message,maximumBytes,signal);
  try { return JSON.parse(text) as unknown; }
  catch { throw new ApiError(422,"INVALID_JSON","JSONを確認してください。"); }
}
