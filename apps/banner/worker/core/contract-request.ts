import {
  CROSS_SERVICE_LIMITS,
  CROSS_SERVICE_PATHS,
} from "@service-arito/brand/contracts";
import { z } from "zod";
import {
  contextRevisionSchema,
  contextSnapshotSchema,
} from "../../shared/unified-contracts";
import { ApiError } from "./http";
import type { Bindings } from "../types";

export async function readBoundedJson(
  response: Request | Response,
  limit: number,
  signal?: AbortSignal,
): Promise<unknown> {
  if (Number(response.headers.get("Content-Length")) > limit)
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  if (!response.body)
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      "JSON形式のリクエストが必要です。",
    );
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw new Error("Request timed out.");
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new ApiError(
          413,
          "PAYLOAD_TOO_LARGE",
          "リクエストが大きすぎます。",
        );
      }
      chunks.push(next.value);
    }
    if (signal?.aborted) throw new Error("Request timed out.");
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      "JSON形式のリクエストが必要です。",
    );
  }
}

const messages: Record<number, string> = {
  401: "ログインが必要です。",
  403: "この操作の権限がありません。",
  404: "対象が見つかりません。",
  409: "別の操作で更新されています。再確認してください。",
  410: "候補の有効期限が切れました。もう一度探してください。",
  422: "入力内容を確認してください。",
  429: "時間をおいて再試行してください。",
  500: "処理を完了できませんでした。",
  503: "account.aritoへ接続できませんでした。",
};
const commonErrorStatuses: Readonly<Record<string, ApiError["status"]>> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONTEXT_CONFLICT: 409,
  SOURCE_CONFLICT: 409,
  VALIDATION_ERROR: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
  INVALID_SERVICE_RESPONSE: 503,
};
const intentErrorStatuses: Readonly<Record<string, ApiError["status"]>> = {
  INTENT_NAVIGATION_NOT_CONFIGURED: 503,
  INTENT_NAVIGATION_BUDGET_EXCEEDED: 503,
  INTENT_NAVIGATION_AI_BUSY: 503,
  INTENT_NAVIGATION_AI_UNAVAILABLE: 503,
  INTENT_REQUEST_NOT_FOUND: 404,
  INTENT_REQUEST_EXPIRED: 410,
  INTENT_SCREEN_NOT_SUGGESTED: 422,
  INTENT_TARGET_CHANGED: 409,
  INTENT_SCREEN_NOT_PERMITTED: 403,
};
const intentErrorMessages: Readonly<Record<string, string>> = {
  INTENT_NAVIGATION_NOT_CONFIGURED:
    "「やりたいこと」からの案内は設定されていないため使えません。メニューから設定画面を開いてください。",
  INTENT_NAVIGATION_BUDGET_EXCEEDED:
    "今月の利用上限に達したため、「やりたいこと」からの案内を一時停止しています。メニューから設定画面を開いてください。",
  INTENT_NAVIGATION_AI_BUSY:
    "AIが混み合っているため判定できませんでした。少し待ってからもう一度お試しいただくか、メニューから設定画面を開いてください。",
  INTENT_NAVIGATION_AI_UNAVAILABLE:
    "AIに接続できなかったため判定できませんでした。メニューから設定画面を開いてください。",
  INTENT_REQUEST_NOT_FOUND: "候補が見つかりません。もう一度探してください。",
  INTENT_REQUEST_EXPIRED:
    "候補の有効期限が切れました。もう一度探してください。",
  INTENT_SCREEN_NOT_SUGGESTED: "表示した候補以外の画面は開けません。",
  INTENT_TARGET_CHANGED: "作業対象が変わりました。もう一度探してください。",
  INTENT_SCREEN_NOT_PERMITTED:
    "現在の権限ではこの画面を開けません。権限が変わった可能性があります。",
};
export async function contractRequest<T>(
  env: Bindings,
  path: string,
  input: unknown,
  schema: z.ZodType<T>,
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(
        new ApiError(
          503,
          "SERVICE_UNAVAILABLE",
          "account.aritoへ接続できませんでした。",
        ),
      );
    }, CROSS_SERVICE_LIMITS.timeoutMs);
  });
  try {
    return await Promise.race([
      deadline,
      (async () => {
        const response = await env.ACCOUNT.fetch(
          `https://account.internal${path}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
            signal: controller.signal,
          },
        );
        let payload: unknown;
        try {
          payload = await readBoundedJson(
            response,
            CROSS_SERVICE_LIMITS.responseBytes,
            controller.signal,
          );
        } catch {
          throw new ApiError(
            503,
            "INVALID_SERVICE_RESPONSE",
            "account.aritoからの応答を確認できませんでした。",
          );
        }
        if (!response.ok) {
          const wrapped = z
            .object({
              error: z
                .object({
                  code: z.string(),
                  message: z.string(),
                  details: z.unknown().optional(),
                })
                .passthrough(),
            })
            .safeParse(payload);
          if (!wrapped.success)
            throw new ApiError(
              503,
              "INVALID_SERVICE_RESPONSE",
              "account.aritoからの応答を確認できませんでした。",
            );
          const upstream = wrapped.data.error;
          const permitted = path.startsWith("/navigation/intent")
            ? { ...commonErrorStatuses, ...intentErrorStatuses }
            : commonErrorStatuses;
          const status = permitted[upstream.code];
          if (status === undefined || status !== response.status)
            throw new ApiError(
              503,
              "INVALID_SERVICE_RESPONSE",
              "account.aritoからの応答を確認できませんでした。",
            );
          const code = upstream.code;
          const conflict =
            code === "CONTEXT_CONFLICT" && status === 409
              ? contextSnapshotSchema.safeParse(upstream.details)
              : null;
          if (conflict && !conflict.success)
            throw new ApiError(
              503,
              "INVALID_SERVICE_RESPONSE",
              "作業対象の応答を確認できませんでした。",
            );
          const deniedContext =
            path === CROSS_SERVICE_PATHS.accountInternal.contextRead &&
            (status === 403 || status === 404)
              ? contextRevisionSchema.safeParse(upstream.details)
              : null;
          if (deniedContext && !deniedContext.success)
            throw new ApiError(
              503,
              "INVALID_SERVICE_RESPONSE",
              "作業対象の応答を確認できませんでした。",
            );
          const details = conflict?.success
            ? conflict.data
            : deniedContext?.success ? deniedContext.data : undefined;
          const retry = response.headers.get("Retry-After");
          throw new ApiError(
            status,
            code,
            code in intentErrorStatuses
              ? intentErrorMessages[code]!
              : messages[status]!,
            details,
            status === 429 && retry && /^\d{1,6}$/.test(retry)
              ? retry
              : undefined,
          );
        }
        const parsed = z.object({ data: schema }).strict().safeParse(payload);
        if (!parsed.success)
          throw new ApiError(
            503,
            "INVALID_SERVICE_RESPONSE",
            "account.aritoからの応答を確認できませんでした。",
          );
        return parsed.data.data;
      })(),
    ]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      "SERVICE_UNAVAILABLE",
      "account.aritoへ接続できませんでした。",
    );
  } finally {
    clearTimeout(timeout!);
  }
}
