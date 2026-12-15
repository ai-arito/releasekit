import { Hono } from "hono";
import { z } from "zod";
import {
  CROSS_SERVICE_LIMITS,
  CROSS_SERVICE_PATHS as paths,
} from "@service-arito/brand/contracts";
import {
  contextSnapshotSchema,
  saveContextSchema,
  summaryRequestSchema,
  summaryResponseSchema,
  searchRequestSchema,
  searchResponseSchema,
  themeRequestSchema,
  themeResponseSchema,
  intentRequestSchema,
  intentSelectSchema,
  intentStatusSchema,
  intentResultSchema,
  intentSelectionSchema,
} from "../../shared/unified-contracts";
import { authorizationForSession, resolveSession } from "../core/auth";
import { contractRequest, readBoundedJson } from "../core/contract-request";
import { ApiError, jsonData } from "../core/http";
import type { AppEnv } from "../types";

const shared = new Hono<AppEnv>();
shared.use("*", async (c, next) => {
  const session = await resolveSession(c);
  if (!session) throw new ApiError(401, "UNAUTHORIZED", "ログインが必要です。");
  c.set("session", session);
  try {
    await authorizationForSession(c);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      throw new ApiError(401, "UNAUTHORIZED", "ログインが必要です。");
    if (error instanceof ApiError && error.status === 403)
      throw new ApiError(403, "FORBIDDEN", "この操作の権限がありません。");
    if (error instanceof ApiError && error.status >= 500)
      throw new ApiError(
        503,
        "SERVICE_UNAVAILABLE",
        "account.aritoへ接続できませんでした。",
      );
    throw error;
  }
  await next();
});
function identity(c: Parameters<typeof jsonData>[0]) {
  const session = c.get("session");
  return {
    userId: session.user_id,
    accountSessionId: session.account_session_id,
  };
}
async function input<T>(
  c: Parameters<typeof jsonData>[0],
  schema: z.ZodType<T>,
): Promise<T> {
  const parsed = schema.safeParse(
    await readBoundedJson(c.req.raw, CROSS_SERVICE_LIMITS.internalReadBytes),
  );
  if (!parsed.success)
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return parsed.data;
}
shared.get("/work-context", async (c) =>
  jsonData(
    c,
    await contractRequest(
      c.env,
      paths.accountInternal.contextRead,
      identity(c),
      contextSnapshotSchema,
    ),
  ),
);
shared.put("/work-context", async (c) =>
  jsonData(
    c,
    await contractRequest(
      c.env,
      paths.accountInternal.contextWrite,
      { ...identity(c), ...(await input(c, saveContextSchema)) },
      contextSnapshotSchema,
    ),
  ),
);
shared.post("/work-summary", async (c) => {
  const request = await input(c, summaryRequestSchema);
  const result = await contractRequest(
    c.env,
    paths.accountInternal.summary,
    { ...identity(c), ...request },
    summaryResponseSchema,
  );
  if (
    result.works.length !== request.targets.length ||
    result.works.some(
      (w, i) =>
        w.circleId !== request.targets[i]?.circleId ||
        w.workId !== request.targets[i]?.workId,
    )
  )
    throw new ApiError(
      503,
      "INVALID_SERVICE_RESPONSE",
      "集計の応答を確認できませんでした。",
    );
  return jsonData(c, result);
});
shared.post("/search", async (c) => {
  const request = await input(c, searchRequestSchema);
  const result = await contractRequest(
    c.env,
    paths.accountInternal.search,
    { ...identity(c), ...request },
    searchResponseSchema,
  );
  if (
    result.results.length > request.limit ||
    new Set(result.results.map((r) => r.id)).size !== result.results.length
  )
    throw new ApiError(
      503,
      "INVALID_SERVICE_RESPONSE",
      "検索の応答を確認できませんでした。",
    );
  return jsonData(c, result);
});
shared.put("/theme", async (c) => {
  const request = await input(c, themeRequestSchema);
  const result = await contractRequest(
    c.env,
    paths.accountInternal.theme,
    { ...identity(c), ...request },
    themeResponseSchema,
  );
  if (result.theme !== request.theme)
    throw new ApiError(
      503,
      "INVALID_SERVICE_RESPONSE",
      "テーマの応答を確認できませんでした。",
    );
  return jsonData(c, result);
});
shared.get("/intent", async (c) =>
  jsonData(
    c,
    await contractRequest(
      c.env,
      paths.accountInternal.aiStatus,
      identity(c),
      intentStatusSchema,
    ),
  ),
);
shared.post("/intent", async (c) =>
  jsonData(
    c,
    await contractRequest(
      c.env,
      paths.accountInternal.ai,
      { ...identity(c), ...(await input(c, intentRequestSchema)) },
      intentResultSchema,
    ),
  ),
);
shared.post("/intent/:requestId/select", async (c) => {
  const requestId = z.uuid().safeParse(c.req.param("requestId"));
  if (!requestId.success)
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return jsonData(
    c,
    await contractRequest(
      c.env,
      paths.accountInternal.aiSelect,
      {
        ...identity(c),
        requestId: requestId.data,
        ...(await input(c, intentSelectSchema)),
      },
      intentSelectionSchema,
    ),
  );
});
export default shared;
