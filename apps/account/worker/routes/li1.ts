import { LINK_SOURCES } from "@service-arito/brand/contracts";
import {
  assistLinkSearch,
  bulkChangeLinks,
  bulkLinksSchema,
  cancelLinkSchedule,
  createLink,
  deleteLink,
  exportLinksCsv,
  LINK_SORTS,
  linkAssistEnabled,
  listLinkHistory,
  listLinks,
  resolveCircle,
  SEARCH_QUERY_MAX_LENGTH,
  setLinkPaused,
  setLinkSchedule,
  updateLink,
  updateLinkMemo,
  updateLinkWork,
} from "@service-arito/li1-core/worker";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../core/auth";
import { ApiError, jsonData, parseJson } from "../core/http";
import { authorizeLi1Session } from "../core/internal-sso";
import { createAccountLi1Runtime } from "../core/li1-runtime";
import type { AppEnv } from "../types";

const li1 = new Hono<AppEnv>();
li1.use("*", requireAuth);

const pageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().max(SEARCH_QUERY_MAX_LENGTH).default(""),
  sort: z.enum(LINK_SORTS).default("created"),
  source: z.enum(LINK_SOURCES).optional(),
});

function parseQuery<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", { fields: parsed.error.flatten().fieldErrors });
  }
  return parsed.data;
}

function sessionIdentity(c: import("hono").Context<AppEnv>) {
  return {
    userId: c.get("user").id,
    accountSessionId: c.get("session").id,
  };
}

function sessionPayload(authorization: Awaited<ReturnType<typeof authorizeLi1Session>>) {
  return {
    account: authorization.account,
    services: authorization.services,
    circles: authorization.circles,
    ...(authorization.workspaceSwitch ? { workspaceSwitch: authorization.workspaceSwitch } : {}),
  };
}

li1.get("/session", async (c) => {
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  const runtime = createAccountLi1Runtime(c.env);
  await runtime.limitRead(`actor:${authorization.account.id}`);
  return jsonData(c, sessionPayload(authorization));
});

li1.get("/dashboard", async (c) => {
  const input = parseQuery(
    pageQuerySchema.extend({
      circle: z.uuid().optional(),
      work: z.uuid().optional(),
      nowork: z.literal("1").optional(),
    }).strict(),
    c.req.query(),
  );
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  const runtime = createAccountLi1Runtime(c.env);
  const circle = resolveCircle(authorization.circles, { circleId: input.circle, workId: input.work });
  const workId = circle ? input.work : undefined;
  const withoutWork = circle !== null && input.nowork === "1";
  const page = circle?.permissions.includes("link.view")
    ? await listLinks(runtime, authorization, {
        circleId: circle.id,
        workId,
        withoutWork,
        query: input.q,
        sort: input.sort,
        offset: input.offset,
        source: input.source,
      })
    : { links: [], hasNext: false, total: 0 };
  return jsonData(c, {
    session: sessionPayload(authorization),
    circleId: circle?.id ?? null,
    workId: workId ?? null,
    withoutWork,
    ...page,
    aiSearch: linkAssistEnabled(runtime),
  });
});

li1.get("/links", async (c) => {
  const input = parseQuery(
    pageQuerySchema.extend({
      circleId: z.uuid().optional(),
      workId: z.uuid().optional(),
      noWork: z.literal("true").optional(),
    }).strict(),
    c.req.query(),
  );
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  return jsonData(c, await listLinks(createAccountLi1Runtime(c.env), authorization, {
    circleId: input.circleId,
    workId: input.workId,
    withoutWork: input.noWork === "true",
    query: input.q,
    sort: input.sort,
    offset: input.offset,
    source: input.source,
  }));
});

li1.get("/links/export", async (c) => {
  const input = parseQuery(z.object({ circleId: z.uuid() }).strict(), c.req.query());
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  const csv = await exportLinksCsv(createAccountLi1Runtime(c.env), authorization, input.circleId);
  return c.body(csv, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": "attachment; filename=\"li1-links.csv\"",
    "Cache-Control": "private, no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
  });
});

const assistSchema = z.object({
  circleId: z.uuid(),
  workId: z.uuid().optional(),
  query: z.string().trim().min(1).max(SEARCH_QUERY_MAX_LENGTH),
}).strict();

li1.post("/links/bulk", async (c) => {
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, bulkLinksSchema),
  ]);
  return jsonData(c, await bulkChangeLinks(createAccountLi1Runtime(c.env), authorization, input));
});

li1.post("/links/assist", async (c) => {
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, assistSchema),
  ]);
  return jsonData(c, await assistLinkSearch(createAccountLi1Runtime(c.env), authorization, input));
});

const createSchema = z.object({
  circleId: z.uuid(),
  destinationUrl: z.string().trim().min(1).max(2_048),
  forwardQuery: z.boolean().optional(),
  workId: z.uuid().nullable().optional(),
  memo: z.string().max(200).optional(),
}).strict();

li1.post("/links", async (c) => {
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, createSchema),
  ]);
  const created = await createLink(createAccountLi1Runtime(c.env), authorization, input);
  return jsonData(c, created, 201);
});

const updateSchema = z.object({
  destinationUrl: z.string().trim().min(1).max(2_048).optional(),
  forwardQuery: z.boolean().optional(),
  memo: z.string().max(200).optional(),
  workId: z.uuid().nullable().optional(),
}).strict();

li1.patch("/links/:linkId", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, updateSchema),
  ]);
  const updated = await updateLink(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data, ...input });
  return jsonData(c, updated);
});

const updateMemoSchema = z.object({
  memo: z.string().max(200),
}).strict();

li1.patch("/links/:linkId/memo", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, updateMemoSchema),
  ]);
  return jsonData(c, await updateLinkMemo(createAccountLi1Runtime(c.env), authorization, {
    linkId: linkId.data,
    memo: input.memo,
  }));
});

const updateWorkSchema = z.object({
  workId: z.uuid().nullable(),
}).strict();

li1.patch("/links/:linkId/work", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, updateWorkSchema),
  ]);
  return jsonData(c, await updateLinkWork(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data, workId: input.workId }));
});

li1.get("/links/:linkId/history", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  return jsonData(c, await listLinkHistory(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data }));
});

const pauseSchema = z.object({
  paused: z.boolean(),
}).strict();

li1.patch("/links/:linkId/pause", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, pauseSchema),
  ]);
  return jsonData(c, await setLinkPaused(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data, paused: input.paused }));
});

const scheduleSchema = z.object({
  destinationUrl: z.string().trim().min(1).max(2_048),
  switchAt: z.number().int().positive(),
  revertAt: z.number().int().positive().nullable(),
}).strict();

li1.put("/links/:linkId/schedule", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const [authorization, input] = await Promise.all([
    authorizeLi1Session(c.env, sessionIdentity(c)),
    parseJson(c, scheduleSchema),
  ]);
  return jsonData(c, await setLinkSchedule(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data, ...input }));
});

li1.delete("/links/:linkId/schedule", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  return jsonData(c, await cancelLinkSchedule(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data }));
});

li1.delete("/links/:linkId", async (c) => {
  const linkId = z.uuid().safeParse(c.req.param("linkId"));
  if (!linkId.success) throw new ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  const authorization = await authorizeLi1Session(c.env, sessionIdentity(c));
  const deleted = await deleteLink(createAccountLi1Runtime(c.env), authorization, { linkId: linkId.data });
  return jsonData(c, deleted);
});

export default li1;
