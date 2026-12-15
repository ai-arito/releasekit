import { Hono } from "hono";
import { CROSS_SERVICE_PATHS, CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";
import {
  workContextSnapshotSchema, saveWorkContextSchema, workSummaryRequestSchema, workSummaryResponseSchema, summaryMatchesTargets,
  paletteSearchRequestSchema, paletteSearchResponseSchema, themeSaveSchema, themeSaveResponseSchema,
  intentStatusSchema, intentRequestSchema, intentResultSchema, intentSelectionRequestSchema, intentSelectionSchema,
} from "../../shared/cross-service";
import { requireAuth, authorizationForSession } from "../core/auth";
import { accountContractRequest, ContractError, publicContractError, readBoundedJson } from "../core/contract-http";
import { ApiError, jsonData } from "../core/http";
import type { AppEnv } from "../types";
import type { ZodType } from "zod";

const shared = new Hono<AppEnv>();
shared.use("*", requireAuth);
shared.use("*", async (c, next) => { await authorizationForSession(c); await next(); });

const identity = (c: import("hono").Context<AppEnv>) => ({ userId: c.get("session").user_id, accountSessionId: c.get("session").account_session_id });
async function input<T>(c: import("hono").Context<AppEnv>, schema: ZodType<T>): Promise<T> {
  try {
    const value = schema.safeParse(await readBoundedJson(c.req.raw.body, CROSS_SERVICE_LIMITS.internalReadBytes));
    if (!value.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
    return value.data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "VALIDATION_ERROR", "JSON形式の入力を確認してください。");
  }
}
const paths = CROSS_SERVICE_PATHS.accountInternal;
shared.get("/work-context", async c => jsonData(c, await accountContractRequest(c.env, paths.contextRead, identity(c), workContextSnapshotSchema)));
shared.put("/work-context", async c => jsonData(c, await accountContractRequest(c.env, paths.contextWrite, { ...identity(c), ...await input(c, saveWorkContextSchema) }, workContextSnapshotSchema)));
shared.post("/work-summary", async c => {
  const request = await input(c, workSummaryRequestSchema);
  const result = await accountContractRequest(c.env, paths.summary, { ...identity(c), ...request }, workSummaryResponseSchema);
  if (!summaryMatchesTargets(result, request.targets)) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "作品の応答を確認できませんでした。");
  return jsonData(c, result);
});
shared.post("/search", async c => jsonData(c, await accountContractRequest(c.env, paths.search, { ...identity(c), ...await input(c, paletteSearchRequestSchema) }, paletteSearchResponseSchema)));
shared.put("/theme", async c => {
  const request = await input(c, themeSaveSchema);
  const result = await accountContractRequest(c.env, paths.theme, { ...identity(c), ...request }, themeSaveResponseSchema);
  if (result.theme !== request.theme) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "テーマの保存結果を確認できませんでした。");
  return jsonData(c, result);
});
shared.get("/intent", async c => jsonData(c, await accountContractRequest(c.env, paths.aiStatus, identity(c), intentStatusSchema)));
shared.post("/intent", async c => jsonData(c, await accountContractRequest(c.env, paths.ai, { ...identity(c), ...await input(c, intentRequestSchema) }, intentResultSchema)));
shared.post("/intent/:requestId/select", async c => {
  const requestId = c.req.param("requestId");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(requestId)) throw new ApiError(422, "VALIDATION_ERROR", "候補のIDを確認してください。");
  const request = await input(c, intentSelectionRequestSchema);
  const result = await accountContractRequest(c.env, paths.aiSelect, { ...identity(c), requestId, ...request }, intentSelectionSchema);
  if (result.screenId !== request.screenId) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "候補の応答を確認できませんでした。");
  return jsonData(c, result);
});
shared.onError((error, c) => {
  const publicError = publicContractError(error);
  if (publicError instanceof ContractError && publicError.retryAfter) c.header("Retry-After", publicError.retryAfter);
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json({ error: { code: publicError.code, message: publicError.message, ...(publicError.details ? { details: publicError.details } : {}) } }, publicError.status);
});
export default shared;
