import { CROSS_SERVICE_PATHS, safeSearchResultUrl } from "@service-arito/brand/contracts";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import { contextRevisionSchema, contextSnapshotSchema, intentRequestSchema, intentResultSchema, intentSelectionSchema, intentSelectRequestSchema,
  intentStatusSchema, saveContextSchema, searchRequestSchema, searchResponseSchema, summaryRequestSchema, summaryResponseSchema,
  themeRequestSchema, themeResponseSchema } from "../../shared/unified-contracts";
import { authorizationForSession, requireAuth } from "../core/auth";
import { accountJson } from "../core/account-transport";
import { ApiError, jsonData, parseJson } from "../core/http";
import { limitRead } from "../core/rate-limit";
import type { AppEnv, Bindings } from "../types";

const shared = new Hono<AppEnv>();
shared.use("*", requireAuth);

const internalErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }).strict() }).strict();
const commonErrors = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONTEXT_CONFLICT", "VALIDATION_ERROR", "RATE_LIMITED", "SERVICE_UNAVAILABLE", "INVALID_SERVICE_RESPONSE", "SOURCE_CONFLICT", "INTERNAL_ERROR"]);
const intentErrors = new Set(["INVALID_TARGET", "WORK_NOT_FOUND", "CIRCLE_NOT_FOUND", "INTENT_NAVIGATION_NOT_CONFIGURED", "INTENT_NAVIGATION_BUDGET_EXCEEDED", "INTENT_NAVIGATION_AI_BUSY", "INTENT_NAVIGATION_AI_UNAVAILABLE", "INTENT_REQUEST_NOT_FOUND", "INTENT_REQUEST_EXPIRED", "INTENT_SCREEN_NOT_SUGGESTED", "INTENT_TARGET_CHANGED", "INTENT_SCREEN_NOT_PERMITTED"]);

async function accountShared<T>(env: Bindings, path: string, input: object, schema: z.ZodType<T>): Promise<T> {
  let response: Response, payload: unknown;
  try {
    ({ response, payload } = await accountJson(env, path, input));
  } catch (error) {
    if (error instanceof ApiError && error.code === "INVALID_ACCOUNT_RESPONSE") throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
    throw new ApiError(503, "SERVICE_UNAVAILABLE", "account.aritoへ接続できませんでした。");
  }
  if (!response.ok) {
    const error = internalErrorSchema.safeParse(payload);
    if (!error.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
    const status = response.status;
    const isIntent = path.startsWith("/navigation/intent");
    if (![401, 403, 404, 409, 410, 422, 429, 500, 503].includes(status) || (!commonErrors.has(error.data.error.code) && !(isIntent && intentErrors.has(error.data.error.code)))) {
      throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
    }
    const conflict = error.data.error.code === "CONTEXT_CONFLICT";
    const unavailableContext = path === CROSS_SERVICE_PATHS.accountInternal.contextRead
      && ((status === 403 && error.data.error.code === "FORBIDDEN") || (status === 404 && error.data.error.code === "NOT_FOUND"));
    const details = conflict ? contextSnapshotSchema.safeParse(error.data.error.details)
      : unavailableContext ? contextRevisionSchema.safeParse(error.data.error.details) : null;
    if ((conflict || unavailableContext) && !details?.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "作業対象の保存結果を確認できませんでした。");
    const retryAfter = response.headers.get("Retry-After");
    throw new ApiError(status as 401 | 403 | 404 | 409 | 410 | 422 | 429 | 500 | 503, error.data.error.code,
      error.data.error.message, details?.success ? details.data : undefined, status === 429 && retryAfter && /^\d+$/u.test(retryAfter) ? retryAfter : undefined);
  }
  const wrapped = z.object({ data: schema }).strict().safeParse(payload);
  if (!wrapped.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
  return wrapped.data.data;
}

async function identity(c: Parameters<typeof authorizationForSession>[0]) {
  const authorization = await authorizationForSession(c);
  await limitRead(c.env, `actor:${authorization.account.id}`);
  return { userId: authorization.account.id, accountSessionId: authorization.accountSessionId };
}

shared.get("/work-context", async c => jsonData(c, await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.contextRead, await identity(c), contextSnapshotSchema)));
shared.put("/work-context", async c => {
  const input = await parseJson(c, saveContextSchema);
  return jsonData(c, await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.contextWrite, { ...input, ...await identity(c) }, contextSnapshotSchema));
});
shared.post("/work-summary", async c => {
  const input = await parseJson(c, summaryRequestSchema);
  const result = await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.summary, { ...input, ...await identity(c) }, summaryResponseSchema);
  if (result.works.length !== input.targets.length || result.works.some((work, index) => work.circleId !== input.targets[index]?.circleId || work.workId !== input.targets[index]?.workId)) {
    throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "作品の集計結果を確認できませんでした。");
  }
  return jsonData(c, result);
});
shared.post("/search", async c => {
  const input = await parseJson(c, searchRequestSchema);
  const result = await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.search, { ...input, ...await identity(c) }, searchResponseSchema);
  if (result.results.length > input.limit || new Set(result.results.map(r => r.id)).size !== result.results.length || result.results.some(r => {
    try { safeSearchResultUrl(r.service, r.href, r); return false; }
    catch { return true; }
  })) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "検索結果を確認できませんでした。");
  return jsonData(c, result);
});
shared.put("/theme", async c => {
  const input = await parseJson(c, themeRequestSchema);
  const result = await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.theme, { ...input, ...await identity(c) }, themeResponseSchema);
  if (result.theme !== input.theme) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "テーマの保存結果を確認できませんでした。");
  setCookie(c, "__Host-li1_theme", result.theme, { path: "/", secure: true, sameSite: "Lax", maxAge: 365 * 86400 });
  return jsonData(c, result);
});
shared.get("/intent", async c => jsonData(c, await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.aiStatus, await identity(c), intentStatusSchema)));
shared.post("/intent", async c => {
  const input = await parseJson(c, intentRequestSchema);
  return jsonData(c, await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.ai, { ...input, ...await identity(c) }, intentResultSchema));
});
shared.post("/intent/:requestId/select", async c => {
  const requestId = z.uuid().safeParse(c.req.param("requestId"));
  if (!requestId.success) throw new ApiError(422, "VALIDATION_ERROR", "検索結果を確認してください。");
  const input = await parseJson(c, intentSelectRequestSchema);
  return jsonData(c, await accountShared(c.env, CROSS_SERVICE_PATHS.accountInternal.aiSelect, { ...input, requestId: requestId.data, ...await identity(c) }, intentSelectionSchema));
});

export default shared;
