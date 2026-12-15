import { z } from "zod";
import { CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { identitySchema, saveContextSchema, summarySchema, searchSchema, themeSchema, verifyInternalSession, readContext, saveContext, workSummary, navigationSearch, saveTheme, internalJson } from "../core/shared-account";
import { intentSchema, selectSchema, intentStatus, requestIntent, selectIntent } from "../core/shared-intent";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";

const paths = CROSS_SERVICE_PATHS.accountInternal;
const sharedPaths = [paths.contextRead, paths.contextWrite, paths.summary, paths.search, paths.theme, paths.aiStatus, paths.ai, paths.aiSelect] as readonly string[];
export const INTERNAL_NO_STORE_HEADERS = { "Cache-Control": "private, no-store", "Cloudflare-CDN-Cache-Control": "no-store" } as const;
const headers = INTERNAL_NO_STORE_HEADERS;

export async function handleSharedInternalRequest(
  env: Bindings,
  request: Request,
  defer?: (operation: Promise<unknown>) => void,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!sharedPaths.includes(path)) return null;
  try {
    if (request.method !== "POST") throw new ApiError(422, "VALIDATION_ERROR", "POSTが必要です。");
    const schema = path === paths.contextWrite ? identitySchema.extend(saveContextSchema.shape)
      : path === paths.summary ? identitySchema.extend(summarySchema.shape)
      : path === paths.search ? identitySchema.extend(searchSchema.shape)
      : path === paths.theme ? identitySchema.extend(themeSchema.shape)
      : path === paths.ai ? identitySchema.extend(intentSchema.shape)
      : path === paths.aiSelect ? identitySchema.extend(selectSchema.shape).extend({ requestId: z.uuid() })
      : identitySchema;
    const input = schema.strict().parse(await internalJson(request));
    await verifyInternalSession(env, input, defer);
    let data: unknown;
    switch (path) {
      case paths.contextRead: data = await readContext(env.DB, input.userId); break;
      case paths.contextWrite: data = await saveContext(env.DB, input.userId, saveContextSchema.parse(inputFields(input, ["context", "expectedRevision"]))); break;
      case paths.summary: data = await workSummary(env, input.userId, summarySchema.parse(inputFields(input, ["targets"]))); break;
      case paths.search: data = await navigationSearch(env, input.userId, searchSchema.parse(inputFields(input, ["query", "context", "limit"]))); break;
      case paths.theme: data = await saveTheme(env, input.userId, themeSchema.parse(inputFields(input, ["theme"])).theme); break;
      case paths.aiStatus: data = intentStatus(env); break;
      case paths.ai: data = await requestIntent(env, input.userId, intentSchema.parse(inputFields(input, ["text", "circleId", "workId"])), crypto.randomUUID()); break;
      case paths.aiSelect: data = await selectIntent(env, input.userId, z.string().parse(inputFields(input, ["requestId"]).requestId), selectSchema.parse(inputFields(input, ["screenId", "circleId", "workId"]))); break;
    }
    return Response.json({ data }, { headers });
  } catch (error) {
    const failure = error instanceof ApiError ? error : error instanceof z.ZodError ? new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。") : new ApiError(500, "INTERNAL_ERROR", "処理中に問題が発生しました。");
    if (!(error instanceof ApiError) && !(error instanceof z.ZodError)) console.error("shared account request failed", error);
    const responseHeaders = new Headers(headers);
    new Headers(failure.headers).forEach((value, name) => responseHeaders.set(name, value));
    return Response.json({ error: { code: failure.code, message: failure.message, ...(failure.details ? { details: failure.details } : {}) } }, { status: failure.status, headers: responseHeaders });
  }
}
function inputFields(input: object, fields: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([name]) => fields.includes(name)));
}
