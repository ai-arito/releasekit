import { readBoundedJson } from "./bounded-json";
import { readBannerWorkSummary, searchBannerItems } from "@service-arito/banner-core/worker";
import { readClipWorkSummary, searchClipNavigation } from "@service-arito/clip-core/worker";
import {
  issueServiceLink as issueLi1ServiceLink,
  listServiceLinks as listLi1ServiceLinks,
  readLinkSummary as readLi1WorkSummary,
  searchLinks as searchLi1Links,
} from "@service-arito/li1-core/worker";
import { readWorkSummary as readLogsetWorkSummary, searchWorkEntries as searchLogsetWorkEntries } from "@service-arito/logset-core/worker";
import { ACCOUNT_ORIGIN } from "../../shared/services";
import { z } from "zod";
import {
  CROSS_SERVICE_LIMITS,
  HUB_SERVICES,
  type HubServiceId,
  type IssuedServiceLink,
  type PaletteSearchResponse,
  type SavedWorkContext,
  type SearchResult,
  type ServiceLinkListRequest,
  type ServiceLinkListResponse,
  type ServiceReadAuthorization,
  type WorkContextSnapshot,
  type WorkServiceSummary,
  type WorkSummaryResponse,
} from "@service-arito/brand/contracts";
import { contextSearch, getService, serviceHref } from "@service-arito/brand";
import { safeSearchResultUrl } from "@service-arito/brand/contracts";
import { SETTINGS_SCREENS, settingsScreenAvailable, settingsScreenPath } from "../../shared/settings-navigation";
import { circleAuthorizations, loadAuthorizationRows } from "./service-access";
import { permissionsForUser, type Permission } from "./permissions";
import { SESSION_TOUCH_INTERVAL_MS, touchSession } from "./auth";
import { audit } from "./db";
import { ApiError } from "./http";
import { createAccountLi1Runtime, toAccountLi1ApiError } from "./li1-runtime";
import type { Bindings } from "../types";

export const identitySchema = z.object({ userId: z.uuid(), accountSessionId: z.uuid() }).strict();
export const contextSchema = z.object({ circleId: z.uuid(), workId: z.uuid().nullable() }).strict().nullable();
export const saveContextSchema = z.object({ context: contextSchema, expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1) }).strict();
const targetSchema = z.object({ circleId: z.uuid(), workId: z.uuid() }).strict();
export const summarySchema = z.object({ targets: z.array(targetSchema).min(1).max(CROSS_SERVICE_LIMITS.summaryTargets).refine(xs => new Set(xs.map(key)).size === xs.length) }).strict();
export const searchSchema = z.object({ query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery), context: contextSchema, limit: z.number().int().min(1).max(CROSS_SERVICE_LIMITS.searchResults) }).strict();
export const themeSchema = z.object({ theme: z.enum(["system", "light", "dark"]) }).strict();
const countSchema = z.object({ value: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), precision: z.enum(["exact", "at-least"]) }).strict();
const releaseSchema = z.object({ version: z.string().min(1).max(200), publishedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict().nullable();
const values = {
  li1: z.object({ links: countSchema }).strict(),
  banner: z.object({ live: countSchema, scheduled: countSchema }).strict(),
  logset: z.object({ latest: releaseSchema, next: releaseSchema }).strict(),
  clip: z.object({ attention: countSchema, unresolved: countSchema }).strict(),
};
const unavailable = [z.object({ status: z.literal("forbidden") }).strict(), z.object({ status: z.literal("not-used") }).strict(), z.object({ status: z.literal("failed"), code: z.enum(["SERVICE_UNAVAILABLE", "INVALID_SERVICE_RESPONSE"]), retryable: z.boolean() }).strict()] as const;
const resultSchema = z.object({ id: z.string().min(1).max(300), group: z.enum(["links", "banners", "entries", "clips"]), service: z.enum(HUB_SERVICES), title: z.string().min(1).max(500), subtitle: z.string().max(1000).optional(), href: z.url().max(2048), circleId: z.uuid(), workId: z.uuid().optional() }).strict();
const readPermission = { li1: "link.view", banner: "banner.view", logset: "logset.view", clip: "clip.view" } as const;
const entityGroup = { li1: "links", banner: "banners", logset: "entries", clip: "clips" } as const;
function key(target: { circleId: string; workId: string }) { return `${target.circleId}:${target.workId}`; }

export async function verifyInternalSession(
  env: Bindings,
  input: z.infer<typeof identitySchema>,
  defer?: (operation: Promise<unknown>) => void,
): Promise<void> {
  const current = Date.now();
  const row = await env.DB.prepare(`SELECT s.id, s.last_used_at FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
    AND s.absolute_expires_at > ? AND u.status = 'active'`).bind(input.accountSessionId, input.userId, current, current).first<{ id: string; last_used_at: number }>();
  if (!row) throw new ApiError(401, "UNAUTHORIZED", "ログインの有効期限が切れました。");
  if (current - row.last_used_at >= SESSION_TOUCH_INTERVAL_MS) {
    const touch = touchSession(env, { userId: input.userId, sessionId: input.accountSessionId });
    if (defer) defer(touch);
    else await touch;
  }
}

async function circleAuthorization(db: D1Database, userId: string, circleId: string) {
  try { return await permissionsForUser(db, userId, circleId); }
  catch (error) {
    if (error instanceof ApiError && error.code === "CIRCLE_NOT_FOUND") throw new ApiError(404, "NOT_FOUND", "サークルが見つかりません。");
    throw error;
  }
}

export async function authorizeContext(db: D1Database, userId: string, context: SavedWorkContext) {
  if (!context) return null;
  const authorization = await circleAuthorization(db, userId, context.circleId);
  if (context.workId) {
    if (!authorization.permissions.has("work.view")) throw new ApiError(403, "FORBIDDEN", "作品を表示する権限がありません。");
    const work = await db.prepare("SELECT id FROM works WHERE id = ? AND circle_id = ? AND status = 'active'").bind(context.workId, context.circleId).first();
    if (!work) throw new ApiError(404, "NOT_FOUND", "作品が見つかりません。");
  }
  return authorization;
}

type ContextRow = { circle_id: string | null; work_id: string | null; revision: number; updated_at: number };
function snapshot(row: ContextRow | null): WorkContextSnapshot {
  return row ? { context: row.circle_id ? { circleId: row.circle_id, workId: row.work_id } : null, revision: row.revision, updatedAt: row.updated_at } : { context: null, revision: 0, updatedAt: null };
}
async function contextRow(db: D1Database, userId: string) {
  return db.prepare("SELECT circle_id, work_id, revision, updated_at FROM account_work_contexts WHERE user_id = ?").bind(userId).first<ContextRow>();
}
export async function readContext(db: D1Database, userId: string): Promise<WorkContextSnapshot> {
  const result = snapshot(await contextRow(db, userId));
  try { await authorizeContext(db, userId, result.context); }
  catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404))
      throw new ApiError(error.status, error.code, error.message, { revision: result.revision });
    throw error;
  }
  return result;
}
export async function saveContext(db: D1Database, userId: string, input: z.infer<typeof saveContextSchema>): Promise<WorkContextSnapshot> {
  await authorizeContext(db, userId, input.context);
  const current = Date.now();
  const row = await db.prepare(`INSERT INTO account_work_contexts (user_id, circle_id, work_id, revision, updated_at)
    SELECT ?, ?, ?, 1, ? WHERE ? = 0 OR EXISTS (SELECT 1 FROM account_work_contexts WHERE user_id = ?)
    ON CONFLICT(user_id) DO UPDATE SET circle_id = excluded.circle_id, work_id = excluded.work_id,
      revision = account_work_contexts.revision + 1, updated_at = excluded.updated_at
    WHERE account_work_contexts.revision = ?
    RETURNING circle_id, work_id, revision, updated_at`).bind(userId, input.context?.circleId ?? null, input.context?.workId ?? null, current, input.expectedRevision, userId, input.expectedRevision).first<ContextRow>();
  if (!row) throw new ApiError(409, "CONTEXT_CONFLICT", "作業対象が別の画面で変更されました。", snapshot(await contextRow(db, userId)));
  return snapshot(row);
}

async function boundedJson(response: Response, maxBytes: number, signal?: AbortSignal): Promise<unknown> {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "応答を確認できませんでした。");
  try { return await readBoundedJson(response, maxBytes, signal); }
  catch (error) {
    signal?.throwIfAborted();
    throw new ApiError(503, "INVALID_SERVICE_RESPONSE", error instanceof ApiError && error.status === 413
      ? "応答が上限を超えています。" : "応答を確認できませんでした。");
  }
}
function failed(error: unknown) {
  return { status: "failed" as const, code: error instanceof ApiError && error.code === "INVALID_SERVICE_RESPONSE" ? "INVALID_SERVICE_RESPONSE" as const : "SERVICE_UNAVAILABLE" as const, retryable: !(error instanceof ApiError && error.code === "INVALID_SERVICE_RESPONSE") };
}
function readAuthorization<S extends HubServiceId>(service: S, userId: string, circles: { id: string; permissions: Set<Permission>; works: { id: string }[] }[]): ServiceReadAuthorization<S> {
  return { account: { id: userId }, circles: circles.filter(c => c.permissions.has(readPermission[service])).map(c => ({ id: c.id, permissions: [readPermission[service], ...(service === "clip" && c.permissions.has("clip.raw.view") ? ["clip.raw.view" as const] : [])], works: c.works })) } as ServiceReadAuthorization<S>;
}
export async function workSummary(env: Bindings, userId: string, input: z.infer<typeof summarySchema>): Promise<WorkSummaryResponse> {
  const circles: { id: string; permissions: Set<Permission>; works: { id: string }[] }[] = [];
  for (const circleId of new Set(input.targets.map(t => t.circleId))) {
    const authorization = await circleAuthorization(env.DB, userId, circleId);
    if (!authorization.permissions.has("work.view")) throw new ApiError(403, "FORBIDDEN", "作品を表示する権限がありません。");
    const targets = input.targets.filter(t => t.circleId === circleId);
    const works = await env.DB.prepare(
      "SELECT w.id FROM json_each(?) t CROSS JOIN works w ON w.id = t.value AND w.circle_id = ? WHERE w.status = 'active'",
    ).bind(JSON.stringify(targets.map(t => t.workId)), circleId).all<{ id: string }>();
    if (targets.some(t => !works.results.some(w => w.id === t.workId))) throw new ApiError(404, "NOT_FOUND", "作品が見つかりません。");
    circles.push({ id: circleId, permissions: authorization.permissions, works: targets.map(t => ({ id: t.workId })) });
  }
  const asOf = Date.now();
  const works = input.targets.map(t => ({ ...t, services: {} as WorkServiceSummary }));
  await Promise.all(HUB_SERVICES.map(async service => {
    const authorization = readAuthorization(service, userId, circles);
    const targets = input.targets.filter(t => authorization.circles.some(c => c.id === t.circleId));
    for (const work of works) if (!targets.some(t => key(t) === key(work))) work.services[service] = { status: "forbidden" };
    if (!targets.length) return;
    try {
      const state = z.union([z.object({ status: z.literal("ready"), value: values[service] }).strict(), ...unavailable]);
      const schema = z.object({ data: z.object({ works: z.array(targetSchema.extend({ summary: state }).strict()).max(100) }).strict() }).strict();
      const rawResponse = service === "logset"
        ? { data: await readLogsetWorkSummary(env.LOGSET_DB, { authorization: authorization as ServiceReadAuthorization<"logset">, targets, asOf }) }
        : service === "banner"
          ? { data: await readBannerWorkSummary(env.BANNER_DB, { authorization: authorization as ServiceReadAuthorization<"banner">, targets, asOf }) }
          : service === "li1"
            ? { data: await readLi1WorkSummary(env.LI1_DB, { authorization: authorization as ServiceReadAuthorization<"li1">, targets, asOf }) }
            : { data: await readClipWorkSummary(env.CLIP_DB, authorization as ServiceReadAuthorization<"clip">, targets) };
      const parsed = schema.safeParse(rawResponse);
      if (!parsed.success || parsed.data.data.works.length !== targets.length || new Set(parsed.data.data.works.map(key)).size !== targets.length || parsed.data.data.works.some(t => !targets.some(expected => key(expected) === key(t)))) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "サマリーの応答を確認できませんでした。");
      for (const item of parsed.data.data.works) {
        const work = works.find(t => key(t) === key(item))!;
        Object.assign(work.services, { [service]: item.summary });
      }
    } catch (error) { for (const work of works) if (targets.some(t => key(t) === key(work))) work.services[service] = failed(error); }
  }));
  return { asOf, works };
}

export async function navigationSearch(env: Bindings, userId: string, input: z.infer<typeof searchSchema>): Promise<PaletteSearchResponse> {
  const { account, permissionRows, workRows } = await loadAuthorizationRows(env.DB, userId, null);
  const authorizations = circleAuthorizations(permissionRows);
  const current = input.context ? authorizations.get(input.context.circleId) : null;
  if (input.context && !current) throw new ApiError(404, "NOT_FOUND", "サークルが見つかりません。");
  if (input.context?.workId) {
    if (!current!.permissions.has("work.view")) throw new ApiError(403, "FORBIDDEN", "作品を表示する権限がありません。");
    if (!workRows.some(work => work.id === input.context!.workId && work.circle_id === input.context!.circleId)) {
      throw new ApiError(404, "NOT_FOUND", "作品が見つかりません。");
    }
  }
  const results: SearchResult[] = [];
  const query = input.query.toLocaleLowerCase("ja");
  const matches = (title: string) => title.toLocaleLowerCase("ja").includes(query);
  const target = { circleId: input.context?.circleId, workId: input.context?.workId ?? undefined };
  const developerMode = Boolean(account.developer_mode);
  const candidates = SETTINGS_SCREENS.filter(screen => settingsScreenAvailable(screen, target, current?.permissions ?? null, developerMode));
  for (const screen of candidates) if (matches(screen.label)) results.push({ id: `account:screen:${screen.id}`, group: "screens", service: "account", title: screen.label, href: `${ACCOUNT_ORIGIN}${settingsScreenPath(screen.id, target)}${contextSearch(target, "account")}`, ...target });
  for (const [id, title, path] of [["overview", "概要", "/app"], ["support", "サポート", "/app/support"]] as const) if (matches(title)) results.push({ id: `account:screen:${id}`, group: "screens", service: "account", title, href: `${ACCOUNT_ORIGIN}${path}${contextSearch(target, "account")}`, ...target });
  if (current) for (const service of HUB_SERVICES) if (current.permissions.has(readPermission[service]) && (matches(service) || matches(getService(service).name))) results.push({ id: `${service}:screen:overview`, group: "screens", service, title: getService(service).name, href: serviceHref(service, target, "account"), ...target });
  if (current?.permissions.has("member.invite") && matches("メンバーを招待")) results.push({ id: "account:action:invite", group: "actions", service: "account", title: "メンバーを招待", href: `${ACCOUNT_ORIGIN}/app/circles/${target.circleId}/members${contextSearch(target, "account")}`, ...target });
  for (const circle of authorizations.values()) {
    if (matches(circle.name)) results.push({ id: `account:circle:${circle.id}`, group: "circles", service: "account", title: circle.name, href: `${ACCOUNT_ORIGIN}/app/circles/${circle.id}`, circleId: circle.id });
    if (!circle.permissions.has("work.view")) continue;
    for (const work of workRows.filter(work => work.circle_id === circle.id)) if (matches(work.name)) results.push({ id: `account:work:${work.id}`, group: "works", service: "account", title: work.name, subtitle: circle.name, href: `${ACCOUNT_ORIGIN}/app/circles/${circle.id}/works/${work.id}`, circleId: circle.id, workId: work.id });
  }
  const services: PaletteSearchResponse["services"] = {};
  let hasMore = false;
  if (query && input.context && current) {
    const workIds = input.context.workId ? [{ id: input.context.workId }] : workRows.filter(work => work.circle_id === input.context!.circleId).map(work => ({ id: work.id }));
    await Promise.all(HUB_SERVICES.map(async service => {
      if (!current.permissions.has(readPermission[service]) || ((Boolean(input.context!.workId) || service === "banner") && !current.permissions.has("work.view"))) { services[service] = "forbidden"; return; }
      if (!input.context!.workId && (service === "logset" || service === "clip")) return;
      const authorization = readAuthorization(service, userId, [{ id: input.context!.circleId, permissions: current.permissions, works: current.permissions.has("work.view") ? workIds : [] }]);
      try {
        const schema = z.object({ data: z.object({ results: z.array(resultSchema).max(input.limit), hasMore: z.boolean() }).strict() }).strict();
        const rawResponse = service === "logset"
          ? { data: await searchLogsetWorkEntries(env.LOGSET_DB, { ...input, authorization: authorization as ServiceReadAuthorization<"logset"> }) }
          : service === "banner"
            ? { data: await searchBannerItems(env.BANNER_DB, { ...input, authorization: authorization as ServiceReadAuthorization<"banner"> }) }
            : service === "li1"
              ? { data: await searchLi1Links(env.LI1_DB, { ...input, authorization: authorization as ServiceReadAuthorization<"li1"> }) }
              : { data: await searchClipNavigation(env.CLIP_DB, authorization as ServiceReadAuthorization<"clip">, input) };
        const response = schema.safeParse(rawResponse);
        if (!response.success) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "検索結果を確認できませんでした。");
        const seen = new Set<string>();
        for (const result of response.data.data.results) {
          if (seen.has(result.id) || !result.id.startsWith(`${service}:`) || result.service !== service || result.group !== entityGroup[service] || result.circleId !== input.context!.circleId || (input.context!.workId ? result.workId !== input.context!.workId : result.workId !== undefined && (service === "banner" || !authorization.circles[0]?.works.some(w => w.id === result.workId)))) throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "許可外の検索結果が返されました。");
          seen.add(result.id);
          safeSearchResultUrl(service, result.href, result);
        }
        results.push(...response.data.data.results);
        hasMore ||= response.data.data.hasMore;
        services[service] = "ready";
      } catch { services[service] = "failed"; }
    }));
    if (current.permissions.has("member.view")) {
      const members = await env.DB.prepare(`SELECT u.id, u.display_name, CASE WHEN ? = 1 OR u.id = ? THEN u.email ELSE NULL END AS email FROM circle_members m JOIN users u ON u.id = m.user_id WHERE m.circle_id = ? AND u.status = 'active' ORDER BY m.joined_at, u.id`).bind(current.permissions.has("member.manage") ? 1 : 0, userId, input.context.circleId).all<{ id: string; display_name: string; email: string | null }>();
      for (const member of members.results) if (matches(member.display_name) || (member.email !== null && matches(member.email))) results.push({ id: `account:member:${member.id}`, group: "members", service: "account", title: member.display_name, subtitle: member.email ?? undefined, href: `${ACCOUNT_ORIGIN}/app/circles/${input.context.circleId}/members`, circleId: input.context.circleId });
    }
  }
  try {
    for (const result of results) safeSearchResultUrl(result.service, result.href, result);
  } catch { throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "検索先を確認できませんでした。"); }
  const groups = ["screens", "actions", "circles", "works", "links", "banners", "entries", "clips", "members"];
  results.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || a.id.localeCompare(b.id));
  return { results: results.slice(0, input.limit), services, hasMore: hasMore || results.length > input.limit };
}

export async function saveTheme(env: Bindings, userId: string, theme: z.infer<typeof themeSchema>["theme"]) {
  await env.DB.prepare("UPDATE users SET theme = ?, updated_at = ? WHERE id = ? AND status = 'active'").bind(theme, Date.now(), userId).run();
  await audit(env.DB, { actorUserId: userId, action: "account.profile.updated", targetType: "user", targetId: userId });
  return { updated: true as const, theme };
}
export async function issueServiceLink(env: Bindings, input: { source: "banner" | "logset"; userId: string; circleId: string; workId: string; destinationUrl: string; issuanceId: string }): Promise<IssuedServiceLink> {
  try {
    return await issueLi1ServiceLink(createAccountLi1Runtime(env), input);
  } catch (error) {
    toAccountLi1ApiError(error);
  }
}
export async function listServiceLinks(env: Bindings, input: ServiceLinkListRequest): Promise<ServiceLinkListResponse> {
  try {
    return await listLi1ServiceLinks(env.LI1_DB, env.LI1_SHORT_ORIGIN || "https://links.releasekit.example.com", input);
  } catch (error) {
    toAccountLi1ApiError(error);
  }
}
export async function internalJson(request: Request): Promise<unknown> {
  try { return await boundedJson(new Response(request.body, { headers: request.headers }), CROSS_SERVICE_LIMITS.internalReadBytes); }
  catch { throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。"); }
}
