import { z } from "zod";
import type { Bindings } from "../types";
import { ApiError } from "./http";

const MAX_BODY_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const RPC_TIMEOUT_MS = 5_000;

const scopeShape = { circleId: z.uuid(), workId: z.uuid() };
const operationId = z.uuid().refine((value) => value === value.toLowerCase());
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const payloadHash = z.string().regex(/^[0-9a-f]{64}$/u);
const locale = z.string().min(1).max(63).refine((value) => {
  try {
    const canonical = Intl.getCanonicalLocales(value);
    return canonical.length === 1 && canonical[0] === value;
  } catch {
    return false;
  }
});
const settingsShape = { primaryLocale: locale, locales: z.array(locale).min(1).max(20) };

function checkSettings(value: { primaryLocale: string; locales: string[] }, context: z.RefinementCtx): void {
  if (new Set(value.locales).size !== value.locales.length) {
    context.addIssue({ code: "custom", path: ["locales"], message: "同じ言語を重複して設定できません。" });
  }
  if (!value.locales.includes(value.primaryLocale)) {
    context.addIssue({ code: "custom", path: ["primaryLocale"], message: "基準言語を使用する言語に含めてください。" });
  }
}

const settingsFrameShape = { protocol: z.literal(2), ...scopeShape, ...settingsShape, payloadHash };
const validateSchema = z.object(settingsFrameShape).strict().superRefine(checkSettings);
const applySchema = z.object({ ...settingsFrameShape, revision, operationId }).strict().superRefine(checkSettings);
const currentSchema = z.object({
  data: z.union([
    z.object({ protocol: z.literal(2), ...scopeShape, configured: z.literal(false) }).strict(),
    z.object({ ...settingsFrameShape, configured: z.literal(true), revision: z.literal(0), operationId: z.null() })
      .strict().superRefine(checkSettings),
    z.object({ ...settingsFrameShape, configured: z.literal(true), revision, operationId })
      .strict().superRefine(checkSettings),
  ]),
}).strict();

export type WorkLanguageSettingsFrame = z.infer<typeof validateSchema>;
export type WorkLanguageApplyFrame = z.infer<typeof applySchema>;
export type WorkLanguageCurrent = z.infer<typeof currentSchema>["data"];
export type WorkLanguageSnapshot = Extract<WorkLanguageCurrent, { configured: true }>;
export type WorkLanguageReceipt = WorkLanguageApplyFrame & {
  result: "applied" | "duplicate" | "superseded";
  cachePending: false;
};

export async function workLanguageHash(value: {
  circleId: string; workId: string; primaryLocale: string; locales: string[];
}): Promise<string> {
  const payload = JSON.stringify({
    circleId: value.circleId,
    workId: value.workId,
    primaryLocale: value.primaryLocale,
    locales: value.locales,
  });
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyHash<T extends WorkLanguageSettingsFrame>(value: T): Promise<T> {
  if (await workLanguageHash(value) !== value.payloadHash) {
    throw new ApiError(422, "VALIDATION_ERROR", "言語設定の内容を確認してください。");
  }
  return value;
}

export async function parseWorkLanguageValidate(value: unknown): Promise<WorkLanguageSettingsFrame> {
  return verifyHash(validateSchema.parse(value));
}

export async function parseWorkLanguageApply(value: unknown): Promise<WorkLanguageApplyFrame> {
  return verifyHash(applySchema.parse(value));
}

export function sameWorkLanguageOperation(
  left: { circleId: string; workId: string; revision: number; operationId: string | null; primaryLocale: string; locales: string[]; payloadHash: string },
  right: { circleId: string; workId: string; revision: number; operationId: string | null; primaryLocale: string; locales: string[]; payloadHash: string },
): boolean {
  return left.circleId === right.circleId && left.workId === right.workId
    && left.revision === right.revision && left.operationId === right.operationId
    && left.primaryLocale === right.primaryLocale && JSON.stringify(left.locales) === JSON.stringify(right.locales)
    && left.payloadHash === right.payloadHash;
}

export type WorkLanguageDeadline = {
  signal: AbortSignal;
  check(): void;
  remaining(): number;
};

function timeoutError(): ApiError {
  return new ApiError(503, "WORK_LANGUAGE_TIMEOUT", "言語設定を確認できませんでした。もう一度お試しください。");
}

export async function withWorkLanguageDeadline<T>(operation: (deadline: WorkLanguageDeadline) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const end = Date.now() + REQUEST_TIMEOUT_MS;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      controller.abort();
      reject(timeoutError());
    }, REQUEST_TIMEOUT_MS);
  });
  const deadline: WorkLanguageDeadline = {
    signal: controller.signal,
    check() {
      if (expired || Date.now() >= end) {
        expired = true;
        controller.abort();
        throw timeoutError();
      }
    },
    remaining() {
      deadline.check();
      const remaining = end - Date.now();
      if (remaining <= 0) throw timeoutError();
      return remaining;
    },
  };
  try {
    return await Promise.race([operation(deadline).then((result) => { deadline.check(); return result; }), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function workLanguageJson(
  message: Request | Response,
  deadline: Pick<WorkLanguageDeadline, "signal" | "check">,
): Promise<unknown> {
  deadline.check();
  const type = message.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    throw new ApiError(422, "VALIDATION_ERROR", "JSON形式の言語設定が必要です。");
  }
  const length = message.headers.get("Content-Length");
  if (length !== null && /^\d+$/u.test(length) && Number(length) > MAX_BODY_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  if (!message.body) throw new ApiError(422, "VALIDATION_ERROR", "JSON形式の言語設定が必要です。");
  const reader = message.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  deadline.signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      deadline.check();
      const chunk = await reader.read();
      deadline.check();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        cancel();
        throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
      }
      chunks.push(chunk.value);
    }
  } finally {
    deadline.signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    deadline.check();
    return value;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "VALIDATION_ERROR", "JSON形式の言語設定が必要です。");
  }
}

function unavailableError(): ApiError {
  return new ApiError(503, "INVALID_ACCOUNT_RESPONSE", "アカウントの言語設定を確認できませんでした。");
}

export async function parseWorkLanguageCurrent(
  payload: unknown,
  scope: { circleId: string; workId: string },
): Promise<WorkLanguageCurrent> {
  const parsed = currentSchema.safeParse(payload);
  if (!parsed.success) throw unavailableError();
  const value = parsed.data.data;
  if (value.circleId !== scope.circleId || value.workId !== scope.workId) throw unavailableError();
  if (value.configured && await workLanguageHash(value) !== value.payloadHash) throw unavailableError();
  return value;
}

const accountErrorSchema = z.object({ error: z.object({
  code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional(),
}).strict() }).strict();
const resourceErrors = new Set(["WORK_NOT_FOUND", "CIRCLE_NOT_FOUND", "WORK_CIRCLE_MISMATCH", "PERMISSION_DENIED"]);

export async function currentAccountWorkLanguages(
  env: Bindings,
  scope: { circleId: string; workId: string },
  deadline: WorkLanguageDeadline,
): Promise<WorkLanguageCurrent> {
  deadline.check();
  const controller = new AbortController();
  const abort = () => controller.abort();
  deadline.signal.addEventListener("abort", abort, { once: true });
  const milliseconds = Math.min(RPC_TIMEOUT_MS, deadline.remaining());
  const end = Date.now() + milliseconds;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    deadline.check();
    if (expired || Date.now() >= end) {
      expired = true;
      controller.abort();
      throw timeoutError();
    }
  };
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; controller.abort(); reject(timeoutError()); },
      milliseconds);
  });
  const request = (async () => {
    check();
    let response: Response;
    try {
      response = await env.ACCOUNT.fetch("https://account.internal/work-languages/v2/current", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: 2, circleId: scope.circleId, workId: scope.workId }),
        signal: controller.signal,
      });
    } catch {
      check();
      throw new ApiError(503, "ACCOUNT_UNAVAILABLE", "アカウントへ接続できませんでした。");
    }
    check();
    let payload: unknown;
    try {
      payload = await workLanguageJson(response, { signal: controller.signal, check });
    } catch (error) {
      check();
      if (error instanceof ApiError && error.code === "WORK_LANGUAGE_TIMEOUT") throw error;
      throw unavailableError();
    }
    if (response.status !== 200) {
      const parsed = accountErrorSchema.safeParse(payload);
      if (parsed.success && resourceErrors.has(parsed.data.error.code)
        && (response.status === 403 || response.status === 404 || response.status === 409)) {
        throw new ApiError(response.status, parsed.data.error.code, "作品とサークルの設定を確認できませんでした。");
      }
      throw unavailableError();
    }
    const value = await parseWorkLanguageCurrent(payload, scope);
    check();
    return value;
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    deadline.signal.removeEventListener("abort", abort);
  }
}
