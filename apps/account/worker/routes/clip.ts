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
import { requireAuth } from "../core/auth";
import { createAccountClipEnv, createAccountClipIngestBridge } from "../core/clip-runtime";
import { ApiError, jsonData } from "../core/http";
import { authorizeClipSession } from "../core/internal-sso";
import type { AppEnv } from "../types";

const clip = new Hono<AppEnv>();
clip.use("*", requireAuth);

function sessionIdentity(c: Context<AppEnv>) {
  return {
    userId: c.get("user").id,
    accountSessionId: c.get("session").id,
  };
}

type AuthorizedClipSession = Awaited<ReturnType<typeof authorizeClipSession>>;

function findAuthorizedWork(
  auth: AuthorizedClipSession,
  projectId: string,
  requiredPermission: "clip.view" | "clip.manage",
) {
  const parsedId = z.uuid().safeParse(projectId);
  if (!parsedId.success) throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
  for (const circle of auth.circles) {
    const work = circle.works.find((entry) => entry.id === parsedId.data);
    if (work) {
      if (!circle.permissions.includes("clip.view") || !circle.permissions.includes(requiredPermission)) {
        throw new ApiError(403, "PERMISSION_REQUIRED", "この作品でこの操作を行う権限がありません。");
      }
      return { circle, work };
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

clip.get("/projects/:projectId/setup", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const setup = await createAccountClipIngestBridge(c.env).getProjectSetup({
    circleId: circle.id,
    projectId: work.id,
  });
  return jsonData(c, setup);
});

clip.patch("/projects/:projectId/setup", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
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
    { circleId: circle.id, projectId: work.id },
    body,
  );
  return jsonData(c, setup);
});

clip.post("/projects/:projectId/token/rotate", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const setup = await createAccountClipIngestBridge(c.env).rotateIngestToken({
    circleId: circle.id,
    projectId: work.id,
  });
  return jsonData(c, setup);
});

clip.get("/projects/:projectId/dsn", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const dsnInfo = await createAccountClipIngestBridge(c.env).getProjectDsnSetup({
    circleId: circle.id,
    projectId: work.id,
  });
  return jsonData(c, dsnInfo);
});

clip.post("/projects/:projectId/dsn/rotate", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const { dsn, setup } = await createAccountClipIngestBridge(c.env).rotateProjectDsnKey({
    circleId: circle.id,
    projectId: work.id,
  });
  return jsonData(c, { ...dsn, setup });
});

clip.get("/projects/:projectId/releases", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const environment = c.req.query("environment")?.trim() || undefined;
  const limitRaw = Number(c.req.query("limit") ?? 20);
  const [releases, hourlyTrend] = await Promise.all([
    listReleaseHealth(
      c.env.CLIP_DB,
      { circleId: circle.id, projectId: work.id },
      { environment, limit: Number.isFinite(limitRaw) ? limitRaw : 20 },
    ),
    readProjectHourlyTrend(c.env.CLIP_DB, work.id, 24),
  ]);
  return jsonData(c, { releases, hourlyTrend });
});

clip.put("/projects/:projectId/releases/:version/logset", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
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
  const data = await linkReleaseChangelog(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, {
    version,
    environment: body.environment,
    logsetEntryId: body.logsetEntryId,
    logsetUrl: body.logsetUrl,
    logsetTitle: body.logsetTitle,
  });
  return jsonData(c, data);
});

clip.post("/projects/:projectId/symbols/upload-token", async (c) => {
  rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const data = await createAccountClipIngestBridge(c.env).issueSymbolUploadToken({
    circleId: circle.id,
    projectId: work.id,
  });
  return jsonData(c, data, 201);
});

clip.post("/projects/:projectId/symbols/sourcemap", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  await applySymbolUploadLimiter(c.env.CLIP_SYMBOL_UPLOAD_LIMITER, work.id);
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

  const uploaded = await uploadSourceMap(createAccountClipEnv(c.env), { circleId: circle.id, projectId: work.id }, {
    rawText: mapText,
    release,
    objectName,
    debugId,
  });
  return jsonData(c, uploaded, 201);
});

clip.post("/projects/:projectId/symbols/dif", async (c) => {
  rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  await applySymbolUploadLimiter(c.env.CLIP_SYMBOL_UPLOAD_LIMITER, work.id);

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

  const uploaded = await storeDebugFileBinary(createAccountClipEnv(c.env), { circleId: circle.id, projectId: work.id }, {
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
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const files = await listDebugFiles(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id });
  return jsonData(c, { files });
});

clip.post("/projects/:projectId/test-error", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const body = await readJsonBody(c.req.raw, z.object({ engine: z.enum(ENGINES).optional() }).strict());
  const result = await createAccountClipIngestBridge(c.env).sendTestError(
    { circleId: circle.id, projectId: work.id },
    body.engine ?? "rpgmaker",
  );
  return jsonData(c, result);
});

clip.get("/projects/:projectId/plugins/:target", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const target = c.req.param("target");
  const versionParam = c.req.query("version")?.trim() ?? "";
  if (versionParam && !SAFE_PLUGIN_GAME_VERSION_RE.test(versionParam)) {
    throw new ApiError(422, "INVALID_GAME_VERSION", "version パラメータは半角英数字と . _ + - のみ（1〜100文字）で指定してください。");
  }
  const gameVersion = versionParam || "1.0.0";
  const config = await createAccountClipIngestBridge(c.env).getProjectPluginConfig({
    circleId: circle.id,
    projectId: work.id,
  });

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
  if (target === "tyrano-zip") {
    const archive = buildTyranoArchive({ ...config, gameVersion });
    return new Response(archive, {
      headers: {
        ...commonHeaders,
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="clip_error.zip"',
      },
    });
  }
  if (target === "tyrano-tbp") {
    const archive = buildTyranoArchive({ ...config, gameVersion });
    return new Response(archive, {
      headers: {
        ...commonHeaders,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="clip_error.tbp"',
      },
    });
  }
  throw new ApiError(404, "PLUGIN_TARGET_NOT_FOUND", "指定されたプラグイン形式が見つかりません。");
});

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

clip.get("/projects/:projectId/issues", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const rawQuery = Object.fromEntries(Object.entries(c.req.query()).filter(([, value]) => value !== ""));
  const parsed = listIssuesQuerySchema.safeParse(rawQuery);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "検索条件を確認してください。");
  const data = await listIssues(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, parsed.data);
  return jsonData(c, data);
});

const issueIdsSchema = z.array(z.uuid()).min(1).max(50);

clip.post("/projects/:projectId/issues/bulk", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const { issueIds, status } = await readJsonBody(c.req.raw, z.strictObject({
    issueIds: issueIdsSchema,
    status: z.enum(ISSUE_STATUSES),
  }));
  const data = await bulkUpdateIssues(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, issueIds, { status });
  return jsonData(c, data);
});

const exportQuerySchema = listIssuesQuerySchema.omit({ offset: true }).extend({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  issueIds: z.string().transform(value => value.split(",")).pipe(issueIdsSchema).optional(),
  includeIssueIds: z.enum(["true", "false"]).optional(),
  format: z.enum(["markdown", "json"]).optional(),
}).strict();

clip.get("/projects/:projectId/issues/export", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const rawQuery = Object.fromEntries(Object.entries(c.req.query()).filter(([key, value]) => key === "issueIds" || value !== ""));
  const parsed = exportQuerySchema.safeParse(rawQuery);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "条件を確認してください。");
  const { format = "markdown", limit = 20, sort = "occurrences", includeIssueIds, issueIds, ...filters } = parsed.data;
  const scope = { circleId: circle.id, projectId: work.id };
  const items = issueIds
    ? await getIssuesByIds(c.env.CLIP_DB, scope, issueIds)
    : (await listIssues(c.env.CLIP_DB, scope, { ...filters, sort, limit })).items;
  const report = await buildIssuesReport(c.env.CLIP_DB, work.id, work.name, items, format);
  if (includeIssueIds !== "true") return jsonData(c, report);
  return jsonData(c, { ...report, issueIds: items.map((issue) => issue.id) });
});

clip.get("/projects/:projectId/issues/:issueId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const issueId = z.uuid().safeParse(c.req.param("issueId"));
  if (!issueId.success) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const data = await getIssueDetail(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, issueId.data, 20, c.env.CLIP_EVENTS);
  return jsonData(c, data);
});

clip.patch("/projects/:projectId/issues/:issueId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const issueId = z.uuid().safeParse(c.req.param("issueId"));
  if (!issueId.success) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const body = await readJsonBody(
    c.req.raw,
    z.object({
      status: z.enum(ISSUE_STATUSES).optional(),
      note: z.string().max(4000).optional(),
    }).strict().refine((v) => v.status !== undefined || v.note !== undefined, "変更項目を指定してください。"),
  );
  const data = await updateIssue(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, issueId.data, body);
  return jsonData(c, data);
});

clip.delete("/projects/:projectId/issues/:issueId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const issueId = z.uuid().safeParse(c.req.param("issueId"));
  if (!issueId.success) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const data = await deleteIssue(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, issueId.data);
  return jsonData(c, data);
});

clip.post("/projects/:projectId/issues/:issueId/resymbolicate", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const issueId = z.uuid().safeParse(c.req.param("issueId"));
  if (!issueId.success) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const data = await createAccountClipIngestBridge(c.env).resymbolicateIssue(
    { circleId: circle.id, projectId: work.id },
    issueId.data,
  );
  return jsonData(c, data);
});

clip.get("/projects/:projectId/issues/:issueId/events", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const issueId = z.uuid().safeParse(c.req.param("issueId"));
  if (!issueId.success) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const limit = Number(c.req.query("limit") ?? 20);
  const offset = Number(c.req.query("offset") ?? 0);
  const data = await listIssueEvents(
    c.env.CLIP_DB,
    { circleId: circle.id, projectId: work.id },
    issueId.data,
    Number.isFinite(limit) ? limit : 20,
    Number.isFinite(offset) ? offset : 0,
  );
  return jsonData(c, data);
});

const EVENT_ID_SCHEMA = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
);

clip.get("/projects/:projectId/events/:eventId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const eventId = EVENT_ID_SCHEMA.safeParse(c.req.param("eventId"));
  if (!eventId.success) throw new ApiError(404, "EVENT_NOT_FOUND", "イベントが見つかりません。");
  const data = await getEventDetail(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, eventId.data, c.env.CLIP_EVENTS);
  return jsonData(c, data);
});

clip.get("/projects/:projectId/events/:eventId/attachments/:filename/preview", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const eventId = EVENT_ID_SCHEMA.safeParse(c.req.param("eventId"));
  if (!eventId.success) throw new ApiError(404, "EVENT_NOT_FOUND", "イベントが見つかりません。");
  const filename = c.req.param("filename");
  const data = await getEventAttachmentPreview(createAccountClipEnv(c.env), { circleId: circle.id, projectId: work.id }, eventId.data, filename);
  return jsonData(c, data);
});

clip.get("/projects/:projectId/events/:eventId/attachments/:filename", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const eventId = EVENT_ID_SCHEMA.safeParse(c.req.param("eventId"));
  if (!eventId.success) throw new ApiError(404, "EVENT_NOT_FOUND", "イベントが見つかりません。");
  const filename = c.req.param("filename");
  const att = await getEventAttachment(createAccountClipEnv(c.env), { circleId: circle.id, projectId: work.id }, eventId.data, filename);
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

const listFeedbackQuerySchema = z.object({
  status: z.enum([...ISSUE_STATUSES, "all"] as const).optional(),
  environment: z.string().min(1).max(64).optional(),
  query: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
}).strict();

clip.get("/projects/:projectId/feedback", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const rawQuery = Object.fromEntries(Object.entries(c.req.query()).filter(([, value]) => value !== ""));
  const parsed = listFeedbackQuerySchema.safeParse(rawQuery);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "検索条件を確認してください。");
  const data = await listFeedbackReports(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, parsed.data);
  return jsonData(c, data);
});

clip.get("/projects/:projectId/feedback/:feedbackId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.view");
  const feedbackId = z.uuid().safeParse(c.req.param("feedbackId"));
  if (!feedbackId.success) throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  const data = await getFeedbackDetail(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, feedbackId.data);
  return jsonData(c, data);
});

clip.patch("/projects/:projectId/feedback/:feedbackId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const feedbackId = z.uuid().safeParse(c.req.param("feedbackId"));
  if (!feedbackId.success) throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  const body = await readJsonBody(
    c.req.raw,
    z.object({
      status: z.enum(ISSUE_STATUSES).optional(),
      note: z.string().max(4000).optional(),
    }).strict().refine((v) => v.status !== undefined || v.note !== undefined, "変更項目を指定してください。"),
  );
  const data = await updateFeedbackReport(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, feedbackId.data, body);
  return jsonData(c, data);
});

clip.delete("/projects/:projectId/feedback/:feedbackId", async (c) => {
  const auth = await authorizeClipSession(c.env, sessionIdentity(c));
  const { circle, work } = findAuthorizedWork(auth, c.req.param("projectId"), "clip.manage");
  const feedbackId = z.uuid().safeParse(c.req.param("feedbackId"));
  if (!feedbackId.success) throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  const data = await deleteFeedbackReport(c.env.CLIP_DB, { circleId: circle.id, projectId: work.id }, feedbackId.data);
  return jsonData(c, data);
});

export default clip;
