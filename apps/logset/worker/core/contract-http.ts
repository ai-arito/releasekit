import { z } from "zod";
import { CROSS_SERVICE_LIMITS, CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { workContextRevisionSchema, workContextSnapshotSchema } from "../../shared/cross-service";
import type { Bindings } from "../types";
import { ApiError } from "./http";

export async function readBoundedJson(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<unknown> {
  if (!body) throw new SyntaxError("JSON body is required");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, "VALIDATION_ERROR", "入力のサイズが上限を超えています。");
      }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

export class ContractError extends ApiError {
  constructor(status: ApiError["status"], code: string, message: string, details?: Record<string, unknown>, public readonly retryAfter?: string) {
    super(status, code, message, details);
  }
}

const messages: Record<string, string> = {
  VALIDATION_ERROR: "入力内容を確認してください。", UNAUTHORIZED: "ログインしてください。",
  FORBIDDEN: "この操作を行う権限がありません。", NOT_FOUND: "対象が見つかりません。",
  CONTEXT_CONFLICT: "別の画面で作業対象が変更されました。選び直してください。",
  SOURCE_CONFLICT: "リンクの発行元または作品が一致しません。", RATE_LIMITED: "操作が多すぎます。時間をおいて再試行してください。",
  SERVICE_UNAVAILABLE: "サービスに接続できませんでした。", INVALID_SERVICE_RESPONSE: "サービスの応答を確認できませんでした。",
  INTERNAL_ERROR: "処理中に問題が発生しました。",
};
const aiMessages: Record<string, string> = {
  INTENT_NAVIGATION_NOT_CONFIGURED: "AIによる案内は設定されていません。",
  INTENT_NAVIGATION_BUDGET_EXCEEDED: "今月のAI案内の利用上限に達しました。",
  INTENT_NAVIGATION_AI_BUSY: "AIが混み合っています。時間をおいて再試行してください。",
  INTENT_NAVIGATION_AI_UNAVAILABLE: "AIに接続できませんでした。",
  INTENT_REQUEST_NOT_FOUND: "候補が見つかりません。もう一度探してください。",
  INTENT_REQUEST_EXPIRED: "候補の有効期限が切れました。もう一度探してください。",
  INTENT_SCREEN_NOT_SUGGESTED: "表示した候補以外の画面は開けません。",
  INTENT_TARGET_CHANGED: "作業対象が変わりました。もう一度探してください。",
  INTENT_SCREEN_NOT_PERMITTED: "現在の権限ではこの画面を開けません。",
};

export function publicContractError(error: unknown): ApiError {
  if (!(error instanceof ApiError)) return new ApiError(500, "INTERNAL_ERROR", messages.INTERNAL_ERROR!);
  if (messages[error.code] || aiMessages[error.code]) return error;
  if (error.code === "INVALID_ACCOUNT_RESPONSE") return new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
  const code = error.status === 401 ? "UNAUTHORIZED" : error.status === 403 ? "FORBIDDEN" : error.status === 404 ? "NOT_FOUND"
    : error.status === 429 ? "RATE_LIMITED" : error.status === 400 || error.status === 413 || error.status === 422 ? "VALIDATION_ERROR"
    : error.status === 503 ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR";
  return new ApiError(error.status, code, messages[code]!);
}

export async function accountContractRequest<T>(env: Bindings, path: string, input: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const abort = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => { abort.abort(); reject(new ApiError(503, "SERVICE_UNAVAILABLE", messages.SERVICE_UNAVAILABLE!)); }, CROSS_SERVICE_LIMITS.timeoutMs);
  });
  try {
    return await Promise.race([timedOut, (async () => {
      const response = await env.ACCOUNT.fetch(`https://account.internal${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal: abort.signal,
      });
      if (!response.headers.get("Content-Type")?.includes("application/json")) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
      const payload = await readBoundedJson(response.body, CROSS_SERVICE_LIMITS.responseBytes);
      if (response.ok) {
        const parsed = z.object({ data: schema }).strict().safeParse(payload);
        if (!parsed.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
        return parsed.data.data;
      }
      const parsed = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }).strict() }).strict().safeParse(payload);
      if (!parsed.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
      const { code, details } = parsed.data.error;
      const validStatuses: Record<string, number> = {
        VALIDATION_ERROR: 422, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONTEXT_CONFLICT: 409, SOURCE_CONFLICT: 409,
        RATE_LIMITED: 429, SERVICE_UNAVAILABLE: 503, INVALID_SERVICE_RESPONSE: 503, INTERNAL_ERROR: 500,
        INTENT_NAVIGATION_NOT_CONFIGURED: 503, INTENT_NAVIGATION_BUDGET_EXCEEDED: 503,
        INTENT_NAVIGATION_AI_BUSY: 503, INTENT_NAVIGATION_AI_UNAVAILABLE: 503, INTENT_REQUEST_NOT_FOUND: 404,
        INTENT_REQUEST_EXPIRED: 410, INTENT_SCREEN_NOT_SUGGESTED: 422, INTENT_TARGET_CHANGED: 409, INTENT_SCREEN_NOT_PERMITTED: 403,
      };
      if (validStatuses[code] !== response.status) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
      let publicDetails: Record<string, unknown> | undefined;
      if (code === "CONTEXT_CONFLICT") {
        const latest = workContextSnapshotSchema.safeParse(details);
        if (!latest.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
        publicDetails = latest.data;
      }
      if (path === CROSS_SERVICE_PATHS.accountInternal.contextRead && (code === "FORBIDDEN" || code === "NOT_FOUND")) {
        const current = workContextRevisionSchema.safeParse(details);
        if (!current.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", messages.INVALID_SERVICE_RESPONSE!);
        publicDetails = current.data;
      }
      const retryAfter = response.headers.get("Retry-After");
      const safeRetryAfter = retryAfter && (/^\d{1,9}$/u.test(retryAfter) || /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u.test(retryAfter) && Number.isFinite(Date.parse(retryAfter))) ? retryAfter : undefined;
      throw new ContractError(response.status as ApiError["status"], code, messages[code] ?? aiMessages[code]!, publicDetails, safeRetryAfter);
    })()]);
  } catch (error) {
    if (error instanceof ApiError && error.status !== 413) throw error;
    throw new ApiError(503, error instanceof SyntaxError || error instanceof ApiError ? "INVALID_SERVICE_RESPONSE" : "SERVICE_UNAVAILABLE", "サービスの応答を確認できませんでした。");
  } finally { if (timeout !== undefined) clearTimeout(timeout); }
}
