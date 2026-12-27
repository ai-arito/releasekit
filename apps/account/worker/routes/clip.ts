import {
  CRASH_CATEGORIES,
  ClipApiError,
  DIRECT_DIF_MAX_BYTES,
  ENGINES,
  ISSUE_SORTS,
  ISSUE_STATUSES,
  SAFE_PLUGIN_GAME_VERSION_RE,
  SOURCEMAP_MAX_BYTES,
  applySymbolUploadLimiter,
  buildTyranoArchive,
  bulkUpdateIssues,
  mergeIssues,
  bulkUpdateFeedbackReports,
  bulkDeleteFeedbackReports,
  deleteFeedbackReport,
  deleteIssue,
  buildIssuesReport,
  getEventAttachment,
  getEventAttachmentPreview,
  getEventDetail,
  getFeedbackDetail,
  getIssueDetail,
  getIssuesByIds,
  linkReleaseChangelog,
  listDebugFiles,
  listFeedbackReports,
  listIssueEvents,
  listIssues,
  listProjectStats,
  listReleaseHealth,
  parseMultipartFormDataTolerant,
  readBoundedJson,
  readBoundedRequestBytes,
  readBoundedText,
  readProjectHourlyTrend,
  rejectPublicDsnAuthOnSymbolRoutes,
  renderRpgMakerPlugin,
  storeDebugFileBinary,
  updateFeedbackReport,
  updateIssue,
  uploadSourceMap,
} from "@service-arito/clip-core/worker";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireServiceAuth, sessionIdentity } from "../core/auth";
import { createAccountClipEnv, createAccountClipIngestBridge } from "../core/clip-runtime";
import { ApiError, jsonData } from "../core/http";
import { resourceId } from "../core/resource-id";
import { authorizeClipSession } from "../core/internal-sso";
import type { AppEnv } from "../types";

const clip = new Hono<AppEnv>();
clip.use("*", requireServiceAuth);

async function authorizeProject(c: Context<AppEnv>, requiredPermission: "clip.view" | "clip.manage") {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const projectId = resourceId("project", c.req.param("projectId"));
  for (const circle of auth.circles) {
    const work = circle.works.find((entry) => entry.id === projectId);
    if (work) {
      if (!circle.permissions.includes("clip.view") || !circle.permissions.includes(requiredPermission)) {
        throw new ApiError(403, "PERMISSION_REQUIRED", "この作品でこの操作を行う権限がありません。");
      }
      return { scope: { circleId: circle.id, projectId: work.id }, work };
    }
  }
  throw new ApiError(403, "PERMISSION_REQUIRED", "この作品を表示する権限がありません。");
}

async function readJsonBody<T>(request: Request, schema: z.ZodType<T>, maxBytes = 64 * 1024): Promise<T> {
  if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new ClipApiError(415, "JSON_REQUIRED", "Content-Type: application/json が必要です。");
  }
  const raw = await readBoundedJson(request, maxBytes, request.signal);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return parsed.data;
}

clip.get("/session", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  return jsonData(c, {
    account: auth.account,
    services: auth.services,
    circles: auth.circles.map((circle) => ({
      id: circle.id,
      name: circle.name,
      iconUrl: circle.iconUrl,
      permissions: circle.permissions,
      works: circle.works,
    })),
    ...(auth.workspaceSwitch ? { workspaceSwitch: auth.workspaceSwitch } : {}),
  });
});

clip.get("/projects", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const ids = c.req.query("projectIds");
  const requested = ids === undefined ? null : new Set(ids.split(","));
  const works = auth.circles
    .filter((circle) => circle.permissions.includes("clip.view"))
    .flatMap((circle) =>
      circle.works.filter((work) => !requested || requested.has(work.id)).map((work) => ({
        circleId: circle.id,
        circleName: circle.name,
        projectId: work.id,
        name: work.name,
      })),
    );
  const stats = await listProjectStats(c.env.CLIP_DB, works);
  return jsonData(c, {
    projects: works.map((work) => {
      const s = stats.get(work.projectId);
      return {
        ...work,
        enabled: s?.enabled ?? true,
        openIssues: s?.openIssues ?? 0,
        totalOccurrences: s?.totalOccurrences ?? 0,
        lastSeenAt: s?.lastSeenAt ?? null,
      };
    }),
  });
});

type ProjectAccess = Awaited<ReturnType<typeof authorizeProject>>;

function projectRoute(
  permission: "clip.view" | "clip.manage",
  handle: (c: Context<AppEnv>, access: ProjectAccess) => Promise<Response>,
) {
  return async (c: Context<AppEnv>) => handle(c, await authorizeProject(c, permission));
}

function eventIdFrom(value: string) {
  const parsed = EVENT_ID_SCHEMA.safeParse(value);
  if (!parsed.success) throw new ApiError(404, "EVENT_NOT_FOUND", "イベントが見つかりません。");
  return parsed.data;
}

clip.get("/projects/:projectId/setup", projectRoute("clip.view", async (c, { scope }) => {
  return jsonData(c, await createAccountClipIngestBridge(c.env).getProjectSetup(scope));
}));

clip.patch("/projects/:projectId/setup", projectRoute("clip.manage", async (c, { scope }) => {
  const body = await readJsonBody(
    c.req.raw,
    z.object({
      enabled: z.boolean().optional(),
      retainRawMinidump: z.boolean().optional(),
      usePublicSymbols: z.boolean().optional(),
      aiExplainEnabled: z.boolean().optional(),
      spikeThresholdPerMin: z.number().int().min(10).max(10_000).optional(),
    }).strict().refine(
      (v) => v.enabled !== undefined
        || v.retainRawMinidump !== undefined
        || v.usePublicSymbols !== undefined
        || v.aiExplainEnabled !== undefined
        || v.spikeThresholdPerMin !== undefined,
      "変更項目を指定してください。",
    ),
  );
  const setup = await createAccountClipIngestBridge(c.env).updateProjectSettings(
    scope,
    body,
  );
  return jsonData(c, setup);
}));

clip.post("/projects/:projectId/token/rotate", projectRoute("clip.manage", async (c, { scope }) => {
  return jsonData(c, await createAccountClipIngestBridge(c.env).rotateIngestToken(scope));
}));

clip.get("/projects/:projectId/dsn", projectRoute("clip.manage", async (c, { scope }) => {
  return jsonData(c, await createAccountClipIngestBridge(c.env).getProjectDsnSetup(scope));
}));

clip.post("/projects/:projectId/dsn/rotate", projectRoute("clip.manage", async (c, { scope }) => {
  const { dsn, setup } = await createAccountClipIngestBridge(c.env).rotateProjectDsnKey(scope);
  return jsonData(c, { ...dsn, setup });
}));

clip.get("/projects/:projectId/releases", projectRoute("clip.view", async (c, { scope }) => {
  const environment = c.req.query("environment")?.trim() || undefined;
  const limitRaw = Number(c.req.query("limit") ?? 20);
  const releases = await listReleaseHealth(c.env.CLIP_DB, scope, {
    environment, limit: Number.isFinite(limitRaw) ? limitRaw : 20,
  });
  const hourlyTrend = releases[0]?.hourlyTrend ?? await readProjectHourlyTrend(c.env.CLIP_DB, scope.projectId, 24, environment);
  return jsonData(c, { releases, hourlyTrend });
}));

clip.put("/projects/:projectId/releases/:version/logset", projectRoute("clip.manage", async (c, { scope }) => {
  let version = "";
  try {
    version = decodeURIComponent(c.req.param("version") ?? "").trim();
  } catch {
    throw new ApiError(400, "INVALID_VERSION", "バージョンの指定が不正です。");
  }
  if (!version || version.length > 100) {
    throw new ApiError(422, "VALIDATION_ERROR", "バージョンを確認してください。");
  }
  const body = await readJsonBody(
    c.req.raw,
    z.object({
      environment: z.string().min(1).max(64).regex(/^[^\r\n\u0000]+$/u).optional(),
      logsetEntryId: z.uuid().optional(),
      logsetUrl: z.string().min(1).max(500),
      logsetTitle: z.string().max(200).regex(/^[^\r\n\u0000]*$/u).optional(),
    }).strict(),
    16 * 1024,
  );
  return jsonData(c, await linkReleaseChangelog(c.env.CLIP_DB, c.env.LOGSET_PUBLIC_ORIGIN, scope, {
    version,
    environment: body.environment,
    logsetEntryId: body.logsetEntryId,
    logsetUrl: body.logsetUrl,
    logsetTitle: body.logsetTitle,
  }));
}));

clip.post("/projects/:projectId/symbols/upload-token", async (c) => {
  rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
  const { scope } = await authorizeProject(c, "clip.manage");
  const data = await createAccountClipIngestBridge(c.env).issueSymbolUploadToken(scope);
  return jsonData(c, data, 201);
});

clip.post("/projects/:projectId/symbols/sourcemap", projectRoute("clip.manage", async (c, { scope }) => {
  await applySymbolUploadLimiter(c.env.CLIP_SYMBOL_UPLOAD_LIMITER, scope.projectId);
  const rawText = await readBoundedText(c.req.raw, SOURCEMAP_MAX_BYTES, c.req.raw.signal);
  const queryRelease = c.req.query("release")?.trim() ?? "";
  const queryObjectName = c.req.query("objectName")?.trim() ?? c.req.query("name")?.trim() ?? "";
  const queryDebugId = c.req.query("debugId")?.trim() || undefined;

  let mapText = rawText;
  let release = queryRelease;
  let objectName = queryObjectName;
  let debugId = queryDebugId;

  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.version !== 3 && typeof (parsed.map ?? parsed.sourceMap) === "string") {
      mapText = String(parsed.map ?? parsed.sourceMap);
      if (typeof parsed.release === "string") release = parsed.release;
      if (typeof parsed.objectName === "string") objectName = parsed.objectName;
      if (typeof parsed.debugId === "string") debugId = parsed.debugId;
    }
  } catch {
    throw new ApiError(422, "INVALID_JSON", "Source Map の JSON を確認してください。");
  }

  const uploaded = await uploadSourceMap(createAccountClipEnv(c.env), scope, {
    rawText: mapText,
    release,
    objectName,
    debugId,
  });
  return jsonData(c, uploaded, 201);
}));

clip.post("/projects/:projectId/symbols/dif", async (c) => {
  rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
  const { scope } = await authorizeProject(c, "clip.manage");
  await applySymbolUploadLimiter(c.env.CLIP_SYMBOL_UPLOAD_LIMITER, scope.projectId);

  const rawCt = c.req.header("Content-Type") ?? "";
  const ct = rawCt.toLowerCase();
  const rawBodyBytes = await readBoundedRequestBytes(c.req.raw, DIRECT_DIF_MAX_BYTES + 1024 * 1024);

  let bytes: Uint8Array;
  let name = c.req.query("name")?.trim() || c.req.query("objectName")?.trim() || "symbol.bin";
  let fileType = c.req.query("fileType")?.trim() || undefined;
  let debugId = c.req.query("debugId")?.trim() || undefined;
  let codeId = c.req.query("codeId")?.trim() || undefined;
  let arch = c.req.query("arch")?.trim() || undefined;
  let release = c.req.query("release")?.trim() || "";

  if (ct.includes("multipart/form-data")) {
    const form = await parseMultipartFormDataTolerant(rawBodyBytes, rawCt);
    const fileEntry = form.get("file");
    if (!(fileEntry instanceof File)) {
      throw new ApiError(422, "FILE_REQUIRED", "file フィールドにシンボルファイルを指定してください。");
    }
    if (fileEntry.size > DIRECT_DIF_MAX_BYTES) {
      throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "デバッグシンボルは 50MiB 以下にしてください。");
    }
    bytes = new Uint8Array(await fileEntry.arrayBuffer());
    name = (typeof form.get("name") === "string" && String(form.get("name")).trim()) || fileEntry.name || name;
    if (typeof form.get("fileType") === "string" && String(form.get("fileType")).trim()) fileType = String(form.get("fileType")).trim();
    if (typeof form.get("debugId") === "string" && String(form.get("debugId")).trim()) debugId = String(form.get("debugId")).trim();
    if (typeof form.get("codeId") === "string" && String(form.get("codeId")).trim()) codeId = String(form.get("codeId")).trim();
    if (typeof form.get("arch") === "string" && String(form.get("arch")).trim()) arch = String(form.get("arch")).trim();
    if (typeof form.get("release") === "string") release = String(form.get("release")).trim();
  } else {
    if (rawBodyBytes.byteLength > DIRECT_DIF_MAX_BYTES) {
      throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "デバッグシンボルは 50MiB 以下にしてください。");
    }
    bytes = rawBodyBytes;
  }

  const uploaded = await storeDebugFileBinary(createAccountClipEnv(c.env), scope, {
    bytes,
    name,
    fileType,
    debugId,
    codeId,
    arch,
    release,
  });
  return jsonData(c, uploaded, 201);
});

clip.get("/projects/:projectId/symbols", async (c) => {
  rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
  const { scope } = await authorizeProject(c, "clip.view");
  const files = await listDebugFiles(c.env.CLIP_DB, scope);
  return jsonData(c, { files });
});

clip.post("/projects/:projectId/test-error", projectRoute("clip.manage", async (c, { scope }) => {
  const body = await readJsonBody(c.req.raw, z.object({ engine: z.enum(ENGINES).optional() }).strict());
  const result = await createAccountClipIngestBridge(c.env).sendTestError(
    scope,
    body.engine ?? "rpgmaker",
  );
  return jsonData(c, result);
}));

clip.get("/projects/:projectId/plugins/:target", projectRoute("clip.manage", async (c, { scope }) => {
  const target = c.req.param("target");
  const versionParam = c.req.query("version")?.trim() ?? "";
  if (versionParam && !SAFE_PLUGIN_GAME_VERSION_RE.test(versionParam)) {
    throw new ApiError(422, "INVALID_GAME_VERSION", "version パラメータは半角英数字と . _ + - のみ（1〜100文字）で指定してください。");
  }
  const gameVersion = versionParam || "1.0.0";
  const config = await createAccountClipIngestBridge(c.env).getProjectPluginConfig(scope);

  const commonHeaders = {
    "Cache-Control": "private, no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };

  if (target === "rpgmaker") {
    const code = renderRpgMakerPlugin({ ...config, gameVersion });
    return new Response(code, {
      headers: {
        ...commonHeaders,
        "Content-Type": "application/javascript; charset=utf-8",
        "Content-Disposition": 'attachment; filename="ClipErrorCollector.js"',
      },
    });
  }
  if (target === "tyrano-zip" || target === "tyrano-tbp") {
    const zip = target === "tyrano-zip";
    return new Response(buildTyranoArchive({ ...config, gameVersion }), {
      headers: {
        ...commonHeaders,
        "Content-Type": zip ? "application/zip" : "application/octet-stream",
        "Content-Disposition": zip ? 'attachment; filename="clip_error.zip"' : 'attachment; filename="clip_error.tbp"',
      },
    });
  }
  throw new ApiError(404, "PLUGIN_TARGET_NOT_FOUND", "指定されたプラグイン形式が見つかりません。");
}));

const triageSchema = z.strictObject({
  status: z.enum(ISSUE_STATUSES).optional(),
  note: z.string().max(4000).optional(),
}).refine(v => v.status !== undefined || v.note !== undefined, "変更項目を指定してください。");

const listIssuesQuerySchema = z.object({
  status: z.enum([...ISSUE_STATUSES, "all"] as const).optional(),
  engine: z.enum(ENGINES).optional(),
  environment: z.string().min(1).max(64).optional(),
  crashCategory: z.enum(CRASH_CATEGORIES).optional(),
  version: z.string().min(1).max(100).optional(),
  os: z.string().min(1).max(128).optional(),
  gpu: z.string().min(1).max(128).optional(),
  tag: z.string().min(1).max(200).optional(),
  query: z.string().max(200).optional(),
  sort: z.enum(ISSUE_SORTS).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
}).strict();

clip.get("/projects/:projectId/issues", projectRoute("clip.view", async (c, { scope }) => {
  const rawQuery = Object.fromEntries(Object.entries(c.req.query()).filter(([, value]) => value !== ""));
  const parsed = listIssuesQuerySchema.safeParse(rawQuery);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "検索条件を確認してください。");
  return jsonData(c, await listIssues(c.env.CLIP_DB, scope, parsed.data));
}));

const issueIdsSchema = z.array(z.uuid()).min(1).max(50);

clip.post("/projects/:projectId/issues/merge", projectRoute("clip.manage", async (c, { scope }) => {
  const input = await readJsonBody(c.req.raw, z.strictObject({
    targetIssueId: z.uuid(),
    sourceIssueIds: z.array(z.uuid()).min(1).max(49),
  }));
  return jsonData(c, await mergeIssues(c.env.CLIP_DB, scope, input));
}));

clip.post("/projects/:projectId/issues/bulk", projectRoute("clip.manage", async (c, { scope }) => {
  const { issueIds, status } = await readJsonBody(c.req.raw, z.strictObject({
    issueIds: issueIdsSchema,
    status: z.enum(ISSUE_STATUSES),
  }));
  return jsonData(c, await bulkUpdateIssues(c.env.CLIP_DB, scope, issueIds, { status }));
}));

const exportQuerySchema = listIssuesQuerySchema.omit({ offset: true }).extend({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  issueIds: z.string().transform(value => value.split(",")).pipe(issueIdsSchema).optional(),
  includeIssueIds: z.enum(["true", "false"]).optional(),
  format: z.enum(["markdown", "json"]).optional(),
}).strict();

clip.get("/projects/:projectId/issues/export", projectRoute("clip.view", async (c, { scope, work }) => {
  const rawQuery = Object.fromEntries(Object.entries(c.req.query()).filter(([key, value]) => key === "issueIds" || value !== ""));
  const parsed = exportQuerySchema.safeParse(rawQuery);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "条件を確認してください。");
  const { format = "markdown", limit = 20, sort = "occurrences", includeIssueIds, issueIds, ...filters } = parsed.data;
  const items = issueIds
    ? await getIssuesByIds(c.env.CLIP_DB, scope, issueIds)
    : (await listIssues(c.env.CLIP_DB, scope, { ...filters, sort, limit })).items;
  const report = await buildIssuesReport(c.env.CLIP_DB, scope.projectId, work.name, items, format);
  if (includeIssueIds !== "true") return jsonData(c, report);
  return jsonData(c, { ...report, issueIds: items.map((issue) => issue.id) });
}));

clip.get("/projects/:projectId/issues/:issueId", projectRoute("clip.view", async (c, { scope }) => {
  const issueId = resourceId("issue", c.req.param("issueId"));
  return jsonData(c, await getIssueDetail(c.env.CLIP_DB, scope, issueId, 20, c.env.CLIP_EVENTS));
}));

clip.patch("/projects/:projectId/issues/:issueId", projectRoute("clip.manage", async (c, { scope }) => {
  const issueId = resourceId("issue", c.req.param("issueId"));
  const body = await readJsonBody(c.req.raw, triageSchema);
  return jsonData(c, await updateIssue(c.env.CLIP_DB, scope, issueId, body));
}));

clip.delete("/projects/:projectId/issues/:issueId", projectRoute("clip.manage", async (c, { scope }) => {
  const issueId = resourceId("issue", c.req.param("issueId"));
  return jsonData(c, await deleteIssue(c.env.CLIP_DB, scope, issueId));
}));

clip.post("/projects/:projectId/issues/:issueId/resymbolicate", projectRoute("clip.manage", async (c, { scope }) => {
  const issueId = resourceId("issue", c.req.param("issueId"));
  return jsonData(c, await createAccountClipIngestBridge(c.env).resymbolicateIssue(
    scope,
    issueId,
  ));
}));

clip.get("/projects/:projectId/issues/:issueId/events", projectRoute("clip.view", async (c, { scope }) => {
  const issueId = resourceId("issue", c.req.param("issueId"));
  const limit = Number(c.req.query("limit") ?? 20);
  const offset = Number(c.req.query("offset") ?? 0);
  return jsonData(c, await listIssueEvents(
    c.env.CLIP_DB,
    scope,
    issueId,
    Number.isFinite(limit) ? limit : 20,
    Number.isFinite(offset) ? offset : 0,
  ));
}));

const EVENT_ID_SCHEMA = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
);

clip.get("/projects/:projectId/events/:eventId", async (c) => {
  const { scope } = await authorizeProject(c, "clip.view");
  const eventId = eventIdFrom(c.req.param("eventId"));
  return jsonData(c, await getEventDetail(c.env.CLIP_DB, scope, eventId, c.env.CLIP_EVENTS));
});

clip.get("/projects/:projectId/events/:eventId/attachments/:filename/preview", async (c) => {
  const { scope } = await authorizeProject(c, "clip.view");
  const eventId = eventIdFrom(c.req.param("eventId"));
  const filename = c.req.param("filename");
  return jsonData(c, await getEventAttachmentPreview(createAccountClipEnv(c.env), scope, eventId, filename));
});

clip.get("/projects/:projectId/events/:eventId/attachments/:filename", async (c) => {
  const { scope } = await authorizeProject(c, "clip.view");
  const eventId = eventIdFrom(c.req.param("eventId"));
  const filename = c.req.param("filename");
  const att = await getEventAttachment(createAccountClipEnv(c.env), scope, eventId, filename);
  const safeContentType = att.contentType === "text/plain" && att.sanitized
    ? "text/plain; charset=utf-8"
    : "application/octet-stream";
  return new Response(att.body, {
    headers: {
      "Content-Type": safeContentType,
      "Content-Disposition": `attachment; filename="${att.filename.replaceAll('"', "_")}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Cloudflare-CDN-Cache-Control": "no-store",
    },
  });
});

const listFeedbackQuerySchema = listIssuesQuerySchema.pick({
  status: true, environment: true, query: true, limit: true, offset: true,
});

clip.get("/projects/:projectId/feedback", projectRoute("clip.view", async (c, { scope }) => {
  const rawQuery = Object.fromEntries(Object.entries(c.req.query()).filter(([, value]) => value !== ""));
  const parsed = listFeedbackQuerySchema.safeParse(rawQuery);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "検索条件を確認してください。");
  return jsonData(c, await listFeedbackReports(c.env.CLIP_DB, scope, parsed.data));
}));

const feedbackIds = z.array(z.uuid()).min(1).max(50);
const feedbackBulkSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), feedbackIds, status: z.enum(ISSUE_STATUSES) }),
  z.strictObject({ action: z.literal("delete"), feedbackIds }),
]);

clip.post("/projects/:projectId/feedback/bulk", projectRoute("clip.manage", async (c, { scope }) => {
  const body = await readJsonBody(c.req.raw, feedbackBulkSchema);
  const data = body.action === "delete"
    ? await bulkDeleteFeedbackReports(c.env.CLIP_DB, scope, body.feedbackIds)
    : await bulkUpdateFeedbackReports(c.env.CLIP_DB, scope, body.feedbackIds, { status: body.status });
  return jsonData(c, data);
}));

clip.get("/projects/:projectId/feedback/:feedbackId", projectRoute("clip.view", async (c, { scope }) => {
  const feedbackId = resourceId("feedback", c.req.param("feedbackId"));
  return jsonData(c, await getFeedbackDetail(c.env.CLIP_DB, scope, feedbackId));
}));

clip.patch("/projects/:projectId/feedback/:feedbackId", projectRoute("clip.manage", async (c, { scope }) => {
  const feedbackId = resourceId("feedback", c.req.param("feedbackId"));
  const body = await readJsonBody(c.req.raw, triageSchema);
  return jsonData(c, await updateFeedbackReport(c.env.CLIP_DB, scope, feedbackId, body));
}));

clip.delete("/projects/:projectId/feedback/:feedbackId", projectRoute("clip.manage", async (c, { scope }) => {
  const feedbackId = resourceId("feedback", c.req.param("feedbackId"));
  return jsonData(c, await deleteFeedbackReport(c.env.CLIP_DB, scope, feedbackId));
}));

export default clip;
