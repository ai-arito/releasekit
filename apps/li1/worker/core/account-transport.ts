import { CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";
import { ApiError } from "./http";
import type { Bindings } from "../types";

export async function accountJson(env: Bindings, path: string, input: object): Promise<{ response: Response; payload: unknown }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unavailable = () => new ApiError(503, "ACCOUNT_UNAVAILABLE", "account.aritoへ接続できませんでした。");
  const invalid = () => new ApiError(503, "INVALID_ACCOUNT_RESPONSE", "account.aritoからの応答を確認できませんでした。");
  try {
    return await Promise.race([
      (async () => {
        let response: Response;
        try {
          response = await env.ACCOUNT.fetch(`https://account.internal${path}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal: controller.signal,
          });
        } catch { throw unavailable(); }
        if (!response.body) throw invalid();
        const reader = response.body.getReader();
        const cancel = () => { void reader.cancel().catch(() => {}); };
        controller.signal.addEventListener("abort", cancel, { once: true });
        try {
          const decoder = new TextDecoder();
          let text = "", size = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > CROSS_SERVICE_LIMITS.responseBytes) { cancel(); throw invalid(); }
            text += decoder.decode(value, { stream: true });
          }
          return { response, payload: JSON.parse(text + decoder.decode()) as unknown };
        } catch (error) {
          if (controller.signal.aborted) throw unavailable();
          if (error instanceof ApiError) throw error;
          throw invalid();
        } finally {
          controller.signal.removeEventListener("abort", cancel);
          reader.releaseLock();
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(unavailable()); }, CROSS_SERVICE_LIMITS.timeoutMs);
      }),
    ]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
