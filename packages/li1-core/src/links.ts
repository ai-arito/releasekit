import { z } from "zod";
import type { LinkSource } from "@service-arito/brand/contracts";
import { now, randomToken } from "./crypto";
import { Li1ApiError } from "./http";
import { circleCacheTag, linkCacheTag, queuePurge } from "./link-cache";
import type { Li1AuthorizationContext, Li1Permission, Li1Runtime } from "./runtime";

export type LinkRow = {
  id: string;
  code: string;
  source: LinkSource;
  circle_id: string;
  destination_url: string;
  forward_query: number;
  memo: string;
  work_id: string | null;
  created_by_user_id: string;
  created_at: number;
  updated_at: number;
  suspended: number;
  paused_at: number | null;
  schedule: string | null;
};

const LINK_COLUMNS = "id, code, source, circle_id, destination_url, forward_query, memo, work_id, created_by_user_id, created_at, updated_at";
const LINK_SELECT = `${LINK_COLUMNS}, EXISTS (SELECT 1 FROM link_suspensions s WHERE s.code = links.code) AS suspended, paused_at,
  (SELECT json_object('destinationUrl', sc.destination_url, 'switchAt', sc.switch_at, 'revertAt', sc.revert_at,
    'switched', sc.switched_at IS NOT NULL, 'revertUrl', sc.revert_url)
   FROM link_schedules sc WHERE sc.link_id = links.id) AS schedule`;

export const LINK_PAGE_SIZE = 100;
export const SEARCH_QUERY_MAX_LENGTH = 200;

export type ManagedLink = {
  id: string;
  code: string;
  source: LinkSource;
  fixedUrl: string;
  destinationUrl: string;
  forwardQuery: boolean;
  memo: string;
  circle: { id: string; name: string };
  work: { id: string; name: string | null } | null;
  suspended: boolean;
  paused: boolean;
  schedule: LinkSchedule | null;
  createdAt: number;
  updatedAt: number;
};

export type LinkSchedule = { destinationUrl: string; switchAt: number; revertAt: number | null; switched: boolean; revertUrl: string | null };

export type LinkPage = { links: ManagedLink[]; hasNext: boolean; total: number };

export function normalizeMemo(value: string): string {
  const memo = value.trim();
  if (memo.length > 200 || /[\r\n]/u.test(memo)) {
    throw new Li1ApiError(422, "INVALID_MEMO", "メモは1行、200文字以内で入力してください。");
  }
  return memo;
}

export function normalizeDestinationUrl(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 2_048) {
    throw new Li1ApiError(422, "INVALID_DESTINATION_URL", "有効なリンク先URLを入力してください。");
  }
  const schemeMatch = /^([a-z][a-z\d+.-]*):(.*)$/iu.exec(trimmed);
  const scheme = schemeMatch?.[1]?.toLowerCase();
  const looksLikeHostWithPort = /^\d{1,5}(?:[/?#]|$)/u.test(schemeMatch?.[2] ?? "");
  if (scheme && !["https", "http"].includes(scheme) && !looksLikeHostWithPort) {
    throw new Li1ApiError(422, "INVALID_DESTINATION_URL", "httpまたはhttpsのリンク先URLを入力してください。");
  }
  let url: URL;
  try {
    url = new URL(scheme && !looksLikeHostWithPort ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Li1ApiError(422, "INVALID_DESTINATION_URL", "有効なリンク先URLを入力してください。");
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Li1ApiError(422, "INVALID_DESTINATION_URL", "httpまたはhttpsのリンク先URLを入力してください。");
  }
  url.hostname = url.hostname.replace(/\.+$/u, "");
  if (url.hostname === "links.releasekit.example.com" || url.hostname === "li1.releasekit.example.com") {
    throw new Li1ApiError(422, "LI1_DESTINATION_NOT_ALLOWED", "links.releasekit.example.com と li1.releasekit.example.com の URL はリンク先に指定できません。");
  }
  const normalized = url.toString();
  if (normalized.length > 2_048) {
    throw new Li1ApiError(422, "INVALID_DESTINATION_URL", "有効なリンク先URLを入力してください。");
  }
  return normalized;
}

export function auditableUrl(value: string): string {
  const url = new URL(value);
  return `${url.origin}${url.pathname}`;
}

export function circleWithPermission(
  authorization: Li1AuthorizationContext,
  circleId: string,
  permission: Li1Permission,
): Li1AuthorizationContext["circles"][number] {
  const circle = authorization.circles.find((item) => item.id === circleId);
  if (!circle || !circle.permissions.includes(permission)) {
    throw new Li1ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return circle;
}

function workInCircle(circle: Li1AuthorizationContext["circles"][number], workId: string): string {
  if (!circle.works.some((work) => work.id === workId)) {
    if (circle.workScoped === true) {
      throw new Li1ApiError(403, "WORK_NOT_GRANTED", "この連携では指定された作品にアクセスできません。", { workId });
    }
    throw new Li1ApiError(422, "WORK_NOT_FOUND", "このサークルの作品が見つかりません。", { workId });
  }
  return workId;
}

export function assertWorkScopeForExisting(
  circle: Li1AuthorizationContext["circles"][number],
  existing: Pick<LinkRow, "work_id">,
): void {
  if (circle.workScoped !== true) return;
  if (existing.work_id === null || !circle.works.some((work) => work.id === existing.work_id)) {
    throw new Li1ApiError(403, "WORK_NOT_GRANTED", "この連携では対象作品のリンクを操作できません。");
  }
}

export function managedLink(row: LinkRow, authorization: Li1AuthorizationContext, shortOrigin: string): ManagedLink {
  const circle = authorization.circles.find((item) => item.id === row.circle_id);
  if (!circle) throw new Li1ApiError(403, "PERMISSION_DENIED", "このリンクを確認する権限がありません。");
  assertWorkScopeForExisting(circle, row);
  return {
    id: row.id,
    code: row.code,
    source: row.source,
    fixedUrl: `${shortOrigin}/${row.code}`,
    destinationUrl: row.destination_url,
    forwardQuery: row.forward_query === 1,
    memo: row.memo,
    circle: { id: circle.id, name: circle.name },
    work: row.work_id === null ? null : { id: row.work_id, name: circle.works.find((work) => work.id === row.work_id)?.name ?? null },
    suspended: row.suspended === 1,
    paused: row.paused_at !== null,
    schedule: row.schedule === null ? null : parseSchedule(row.schedule),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseSchedule(json: string): LinkSchedule {
  const value = JSON.parse(json) as Omit<LinkSchedule, "switched"> & { switched: number };
  return { ...value, switched: value.switched === 1 };
}

export function operationKey(authorization: Li1AuthorizationContext, circleId: string): string {
  return `circle:${circleId}:actor:${authorization.account.id}`;
}

function searchNeedle(query: string, shortOrigin: string): string {
  const trimmed = query.trim();
  const host = new URL(shortOrigin).host;
  return trimmed.replace(new RegExp(`^(?:https?://)?${host.replaceAll(".", "\\.")}/`, "iu"), "");
}

export const LINK_SORTS = ["created", "updated", "memo", "work"] as const;
export type LinkSort = (typeof LINK_SORTS)[number];

const ORDER_BY: Record<LinkSort, string> = {
  created: "created_at DESC, id DESC",
  updated: "updated_at DESC, id DESC",
  memo: "memo = '' ASC, memo COLLATE NOCASE ASC, created_at DESC, id DESC",
  work: "work_rank IS NULL ASC, work_rank ASC, memo = '' ASC, memo COLLATE NOCASE ASC, created_at DESC, id DESC",
};

export async function listLinks(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { offset?: number; circleId?: string; workId?: string; withoutWork?: boolean; query?: string; sort?: LinkSort; source?: LinkSource } = {},
): Promise<LinkPage> {
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Li1ApiError(422, "INVALID_OFFSET", "ページ番号を確認してください。");
  const query = input.query ?? "";
  if (query.length > SEARCH_QUERY_MAX_LENGTH) throw new Li1ApiError(422, "INVALID_QUERY", "検索語は200文字以内で入力してください。");
  if ((input.workId !== undefined || input.withoutWork) && input.circleId === undefined) {
    throw new Li1ApiError(422, "CIRCLE_REQUIRED", "作品で絞り込むときはサークルを指定してください。");
  }
  if (input.workId !== undefined && input.withoutWork) {
    throw new Li1ApiError(422, "VALIDATION_ERROR", "作品と「作品なし」は同時に指定できません。");
  }
  await runtime.limitRead(`actor:${authorization.account.id}`);
  if (input.workId !== undefined) workInCircle(circleWithPermission(authorization, input.circleId!, "link.view"), input.workId);
  const circles = input.circleId !== undefined
    ? [circleWithPermission(authorization, input.circleId, "link.view")]
    : authorization.circles.filter((circle) => circle.permissions.includes("link.view"));
  const unscopedCircles = circles.filter((circle) => circle.workScoped !== true);
  const scopedCircles = circles.filter((circle) => circle.workScoped === true && circle.works.length > 0);
  if (unscopedCircles.length === 0 && (scopedCircles.length === 0 || input.withoutWork)) {
    return { links: [], hasNext: false, total: 0 };
  }
  const needle = searchNeedle(query, runtime.shortOrigin);
  const sort = input.sort ?? "created";
  const works = needle || sort === "work" ? [...unscopedCircles, ...scopedCircles].flatMap((circle) => circle.works) : [];
  const lowerNeedle = needle.toLowerCase();
  const matchedWorkIds = needle === "" ? [] : works.filter((work) => work.name.toLowerCase().includes(lowerNeedle)).map((work) => work.id);
  const workRanks = sort === "work" ? works.sort((a, b) => a.name.localeCompare(b.name, "ja")).map((work) => work.id) : [];
  const whereParts: string[] = [];
  const whereParams: (string | number)[] = [];
  const unscopedScope = unscopedCircles.length === 1
    ? { clause: "circle_id = ?", params: [unscopedCircles[0]!.id] }
    : { clause: "circle_id IN (SELECT value FROM json_each(?))", params: [JSON.stringify(unscopedCircles.map((circle) => circle.id))] };
  const scopedScope = scopedCircles.length === 1
    ? {
        circleClause: "circle_id = ?",
        workClause: "work_id IN (SELECT value FROM json_each(?))",
        params: [scopedCircles[0]!.id, JSON.stringify(scopedCircles[0]!.works.map((work) => work.id))],
      }
    : {
        circleClause: "circle_id IN (SELECT value FROM json_each(?))",
        workClause: "(circle_id || ':' || work_id) IN (SELECT value FROM json_each(?))",
        params: [
          JSON.stringify(scopedCircles.map((circle) => circle.id)),
          JSON.stringify(scopedCircles.flatMap((circle) => circle.works.map((work) => `${circle.id}:${work.id}`))),
        ],
      };
  if (scopedCircles.length === 0) {
    whereParts.push(unscopedScope.clause);
    whereParams.push(...unscopedScope.params);
  } else if (unscopedCircles.length === 0) {
    whereParts.push(scopedScope.circleClause);
    whereParams.push(scopedScope.params[0]!);
    if (input.workId === undefined) {
      whereParts.push(scopedScope.workClause);
      whereParams.push(scopedScope.params[1]!);
    }
  } else {
    whereParts.push(`(${unscopedScope.clause} OR (${scopedScope.circleClause} AND ${scopedScope.workClause}))`);
    whereParams.push(...unscopedScope.params, ...scopedScope.params);
  }
  if (input.workId !== undefined) { whereParts.push("work_id = ?"); whereParams.push(input.workId); }
  if (input.withoutWork) { whereParts.push("work_id IS NULL"); }
  if (input.source !== undefined) { whereParts.push("source = ?"); whereParams.push(input.source); }
  if (needle !== "") {
    if (matchedWorkIds.length > 0) {
      whereParts.push("(instr(lower(code), lower(?)) > 0 OR instr(lower(destination_url), lower(?)) > 0 OR instr(lower(memo), lower(?)) > 0 OR work_id IN (SELECT value FROM json_each(?)))");
      whereParams.push(needle, needle, needle, JSON.stringify(matchedWorkIds));
    } else {
      whereParts.push("(instr(lower(code), lower(?)) > 0 OR instr(lower(destination_url), lower(?)) > 0 OR instr(lower(memo), lower(?)) > 0)");
      whereParams.push(needle, needle, needle);
    }
  }
  const whereSql = whereParts.join(" AND ");
  const listSql = sort === "work"
    ? `WITH work_order AS MATERIALIZED (SELECT value AS ranked_work_id, key AS work_rank FROM json_each(?))
       SELECT ${LINK_SELECT}
       FROM links LEFT JOIN work_order ON ranked_work_id = links.work_id
       WHERE ${whereSql}
       ORDER BY ${ORDER_BY[sort]} LIMIT ? OFFSET ?`
    : `SELECT ${LINK_SELECT}
       FROM links
       WHERE ${whereSql}
       ORDER BY ${ORDER_BY[sort]} LIMIT ? OFFSET ?`;
  const listParams: (string | number)[] = sort === "work"
    ? [JSON.stringify(workRanks), ...whereParams, LINK_PAGE_SIZE + 1, offset]
    : [...whereParams, LINK_PAGE_SIZE + 1, offset];
  const [rowsResult, countResult] = await runtime.db.batch([
    runtime.db.prepare(listSql).bind(...listParams),
    runtime.db.prepare(`SELECT COUNT(*) AS total FROM links WHERE ${whereSql}`).bind(...whereParams),
  ]);
  const rows = rowsResult as D1Result<LinkRow>;
  const count = (countResult as D1Result<{ total: number }> | undefined)?.results[0];
  if (!count) throw new Error("Link count was not returned.");
  const page = rows.results.slice(0, LINK_PAGE_SIZE);
  const pageWorkIds = new Set(page.map(row => row.work_id));
  pageWorkIds.delete(null);
  const pageAuthorization = {
    ...authorization,
    circles: circles.map(circle => ({
      ...circle,
      works: pageWorkIds.size ? circle.works.filter(work => pageWorkIds.has(work.id)) : [],
    })),
  };
  return {
    total: count.total,
    links: page.map(row => managedLink(row, pageAuthorization, runtime.shortOrigin)),
    hasNext: rows.results.length > LINK_PAGE_SIZE,
  };
}

export async function createLink(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { circleId: string; destinationUrl: string; forwardQuery?: boolean; workId?: string | null; memo?: string },
): Promise<ManagedLink> {
  const circle = circleWithPermission(authorization, input.circleId, "link.create");
  if (circle.workScoped === true && input.workId == null) {
    throw new Li1ApiError(403, "WORK_SCOPE_RESTRICTED", "作品制限付きの連携では作品IDの指定が必要です。");
  }
  const workId = input.workId == null ? null : workInCircle(circle, input.workId);
  await runtime.limitOperation(operationKey(authorization, input.circleId));
  const destinationUrl = normalizeDestinationUrl(input.destinationUrl);
  const memo = input.memo === undefined ? "" : normalizeMemo(input.memo);
  const current = now();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const row: LinkRow = {
      id: crypto.randomUUID(),
      code: randomToken(5),
      source: "manual",
      circle_id: input.circleId,
      destination_url: destinationUrl,
      forward_query: input.forwardQuery ? 1 : 0,
      memo,
      work_id: workId,
      created_by_user_id: authorization.account.id,
      created_at: current,
      updated_at: current,
      suspended: 0,
      paused_at: null,
      schedule: null,
    };
    try {
      await runtime.db.batch([
        runtime.db.prepare(
          `INSERT INTO links (${LINK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          row.id,
          row.code,
          row.source,
          row.circle_id,
          row.destination_url,
          row.forward_query,
          row.memo,
          row.work_id,
          row.created_by_user_id,
          row.created_at,
          row.updated_at,
        ),
        auditLink(runtime.db, authorization.account.id, row, "create", { after: destinationUrl }),
        queuePurge(runtime.db, [linkCacheTag(row.code)]),
      ]);
    } catch (error) {
      if (String(error).includes("LINK_LIMIT_REACHED")) throw new Li1ApiError(409, "LINK_LIMIT_REACHED", "サークルのリンク数が上限の10,000件に達しています。");
      if (error instanceof Error && error.message.includes("UNIQUE") && attempt < 4) continue;
      throw error;
    }
    runtime.flushPublicCachePurges();
    return managedLink(row, authorization, runtime.shortOrigin);
  }
  throw new Li1ApiError(503, "CODE_GENERATION_FAILED", "固定URLを作成できませんでした。もう一度お試しください。");
}

export async function existingLink(db: D1Database, linkId: string): Promise<LinkRow> {
  const existing = await db.prepare(`SELECT ${LINK_SELECT} FROM links WHERE id = ?`).bind(linkId).first<LinkRow>();
  if (!existing) throw new Li1ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  return existing;
}

const BEFORE_URL = "substr(destination_url, 1, min(instr(destination_url || '?', '?'), instr(destination_url || '#', '#')) - 1)";

export async function updateLink(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; destinationUrl?: string; forwardQuery?: boolean; memo?: string; workId?: string | null },
): Promise<ManagedLink & { previousDestinationUrl: string }> {
  if (input.destinationUrl === undefined && input.forwardQuery === undefined && input.memo === undefined && input.workId === undefined) {
    throw new Li1ApiError(422, "VALIDATION_ERROR", "変更する項目を指定してください。");
  }
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.update");
  assertWorkScopeForExisting(circle, existing);
  if (circle.workScoped === true && input.workId === null) {
    throw new Li1ApiError(403, "WORK_SCOPE_RESTRICTED", "作品制限付きの連携では作品の紐付けを解除できません。");
  }
  const workId = input.workId === undefined ? undefined : input.workId === null ? null : workInCircle(circle, input.workId);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  const destinationUrl = input.destinationUrl === undefined ? undefined : normalizeDestinationUrl(input.destinationUrl);
  const forwardQuery = input.forwardQuery === undefined ? undefined : input.forwardQuery ? 1 : 0;
  const memo = input.memo === undefined ? undefined : normalizeMemo(input.memo);
  const updatedAt = now();
  const audits: D1PreparedStatement[] = [];
  if (destinationUrl !== undefined) {
    audits.push(runtime.db.prepare(
      `INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, destination_after,
         destination_after_exact, value_before, value_after, created_at)
       SELECT ?1, id, circle_id, ?2, 'update_destination', ${BEFORE_URL}, ?3, ?4, NULL, NULL, ?5
       FROM links WHERE id = ?6 AND circle_id = ?7`,
    ).bind(crypto.randomUUID(), authorization.account.id, auditableUrl(destinationUrl),
      auditableUrl(destinationUrl) === destinationUrl ? 1 : 0, updatedAt, existing.id, existing.circle_id));
  }
  if (forwardQuery !== undefined) {
    audits.push(runtime.db.prepare(
      `INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, destination_after,
         destination_after_exact, value_before, value_after, created_at)
       SELECT ?1, id, circle_id, ?2, 'update_forward_query', ${BEFORE_URL}, COALESCE(?3, ${BEFORE_URL}),
         COALESCE(?4, CASE WHEN ${BEFORE_URL} = destination_url THEN 1 ELSE 0 END),
         CASE WHEN forward_query = 1 THEN 'on' ELSE 'off' END, CASE WHEN ?9 = 1 THEN 'on' ELSE 'off' END, ?5
       FROM links WHERE id = ?6 AND circle_id = ?7 AND (?8 = 0 OR forward_query <> ?9)`,
    ).bind(crypto.randomUUID(), authorization.account.id,
      destinationUrl === undefined ? null : auditableUrl(destinationUrl),
      destinationUrl === undefined ? null : auditableUrl(destinationUrl) === destinationUrl ? 1 : 0,
      updatedAt, existing.id, existing.circle_id, destinationUrl === undefined ? 0 : 1, forwardQuery));
  }
  if (memo !== undefined) {
    audits.push(runtime.db.prepare(
      `INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, destination_after,
         destination_after_exact, value_before, value_after, created_at)
       SELECT ?1, id, circle_id, ?2, 'update_memo', NULL, NULL, NULL, memo, ?3, ?4
       FROM links WHERE id = ?5 AND circle_id = ?6 AND memo <> ?3`,
    ).bind(crypto.randomUUID(), authorization.account.id, memo, updatedAt, existing.id, existing.circle_id));
  }
  if (workId !== undefined) {
    audits.push(runtime.db.prepare(
      `INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, destination_after,
         destination_after_exact, value_before, value_after, created_at)
       SELECT ?1, id, circle_id, ?2, 'update_work', NULL, NULL, NULL, COALESCE(work_id, ''), ?3, ?4
       FROM links WHERE id = ?5 AND circle_id = ?6 AND COALESCE(work_id, '') <> ?3`,
    ).bind(crypto.randomUUID(), authorization.account.id, workId ?? "", updatedAt, existing.id, existing.circle_id));
  }
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  if (destinationUrl !== undefined) { assignments.push("destination_url = ?"); values.push(destinationUrl); }
  if (forwardQuery !== undefined) { assignments.push("forward_query = ?"); values.push(forwardQuery); }
  if (memo !== undefined) { assignments.push("memo = ?"); values.push(memo); }
  if (workId !== undefined) { assignments.push("work_id = ?"); values.push(workId); }
  assignments.push("updated_at = ?");
  const touchesRedirect = destinationUrl !== undefined || forwardQuery !== undefined;
  const selectLink = `SELECT ${LINK_SELECT} FROM links WHERE id = ? AND circle_id = ?`;
  const statements: D1PreparedStatement[] = [
    runtime.db.prepare(selectLink).bind(existing.id, existing.circle_id),
    ...audits,
    runtime.db.prepare(`UPDATE links SET ${assignments.join(", ")} WHERE id = ? AND circle_id = ?`)
      .bind(...values, updatedAt, existing.id, existing.circle_id),
  ];
  if (touchesRedirect) {
    statements.push(runtime.db.prepare(
      `INSERT INTO cache_purges (tag, requested_at) SELECT ?1, ?2 FROM links WHERE id = ?3 AND circle_id = ?4
       ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`,
    ).bind(linkCacheTag(existing.code), updatedAt, existing.id, existing.circle_id));
  }
  statements.push(runtime.db.prepare(selectLink).bind(existing.id, existing.circle_id));
  const results = await runtime.db.batch<LinkRow>(statements);
  const before = results[0]?.results[0];
  const after = results[results.length - 1]?.results[0];
  if (!before || !after) throw new Li1ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  if (touchesRedirect) runtime.flushPublicCachePurges();
  return {
    ...managedLink(after, authorization, runtime.shortOrigin),
    previousDestinationUrl: before.destination_url,
  };
}

export async function updateLinkMemo(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; memo: string },
): Promise<ManagedLink> {
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.update");
  assertWorkScopeForExisting(circle, existing);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  const memo = normalizeMemo(input.memo);
  const updatedAt = now();
  await runtime.db.batch([
    runtime.db.prepare("UPDATE links SET memo = ?, updated_at = ? WHERE id = ?").bind(memo, updatedAt, existing.id),
    auditLink(runtime.db, authorization.account.id, existing, "update_memo", {}, { before: existing.memo, after: memo }),
  ]);
  return managedLink({ ...existing, memo, updated_at: updatedAt }, authorization, runtime.shortOrigin);
}

export async function updateLinkWork(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; workId: string | null },
): Promise<ManagedLink> {
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.update");
  assertWorkScopeForExisting(circle, existing);
  const workId = checkedWorkId(circle, input.workId);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  const updatedAt = now();
  await runtime.db.batch([
    runtime.db.prepare("UPDATE links SET work_id = ?, updated_at = ? WHERE id = ?").bind(workId, updatedAt, existing.id),
    auditLink(runtime.db, authorization.account.id, existing, "update_work", {}, { before: existing.work_id ?? "", after: workId ?? "" }),
  ]);
  return managedLink({ ...existing, work_id: workId, updated_at: updatedAt }, authorization, runtime.shortOrigin);
}

function checkedWorkId(circle: Li1AuthorizationContext["circles"][number], workId: string | null) {
  if (circle.workScoped === true && workId === null) {
    throw new Li1ApiError(403, "WORK_SCOPE_RESTRICTED", "作品制限付きの連携では作品の紐付けを解除できません。");
  }
  return workId === null ? null : workInCircle(circle, workId);
}

const bulkFields = { circleId: z.uuid(), linkIds: z.array(z.uuid()).min(1).max(50) };
export const bulkLinksSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...bulkFields, action: z.literal("pause") }),
  z.strictObject({ ...bulkFields, action: z.literal("resume") }),
  z.strictObject({ ...bulkFields, action: z.literal("set_work"), workId: z.uuid().nullable() }),
  z.strictObject({ ...bulkFields, action: z.literal("delete") }),
]);

export async function bulkChangeLinks(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: z.infer<typeof bulkLinksSchema>,
) {
  const { circleId, action } = input;
  const circle = circleWithPermission(authorization, circleId, action === "delete" ? "link.delete" : "link.update");
  const workId = input.action === "set_work" ? checkedWorkId(circle, input.workId) : null;
  await runtime.limitOperation(operationKey(authorization, circleId));

  const ids = [...new Set(input.linkIds)];
  const params = [circleId, JSON.stringify(ids)];
  let scope = "circle_id = ? AND links.id IN (SELECT value FROM json_each(?))";
  if (circle.workScoped) {
    scope += " AND work_id IN (SELECT value FROM json_each(?))";
    params.push(JSON.stringify(circle.works.map(work => work.id)));
  }
  scope += " AND NOT EXISTS (SELECT 1 FROM link_suspensions s WHERE s.code = links.code)";
  if (action === "delete") scope += " AND source = 'manual'";
  const changed = scope + (action === "pause" ? " AND paused_at IS NULL" : action === "resume" ? " AND paused_at IS NOT NULL" : "");
  const updatedAt = now();
  const { db } = runtime;
  const select = db.prepare(`SELECT ${LINK_SELECT} FROM links WHERE ${scope}`).bind(...params);
  const statements = [
    db.prepare(`INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, value_before, value_after, created_at)
      SELECT audit.value, links.id, circle_id, ?, ?, ${action === "delete" ? BEFORE_URL : "NULL"},
        ${action === "set_work" ? "COALESCE(work_id, '')" : "NULL"}, ?, ?
      FROM links JOIN json_each(?) audit ON links.id = audit.key WHERE ${changed}`)
      .bind(authorization.account.id, action === "set_work" ? "update_work" : action,
        action === "set_work" ? workId ?? "" : null, updatedAt,
        JSON.stringify(Object.fromEntries(ids.map(id => [id, crypto.randomUUID()]))), ...params),
  ];
  if (action !== "set_work") {
    statements.push(db.prepare(`INSERT INTO cache_purges (tag, requested_at)
      SELECT 'li1-link-' || lower(hex(code)), ? FROM links WHERE ${changed}
      ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`).bind(updatedAt, ...params));
  }
  if (action === "delete") {
    statements.unshift(select);
    statements.push(db.prepare(`DELETE FROM links WHERE ${scope}`).bind(...params));
  } else {
    const column = action === "set_work" ? "work_id" : "paused_at";
    statements.push(db.prepare(`UPDATE links SET ${column} = ?, updated_at = ? WHERE ${changed}`)
      .bind(action === "pause" ? updatedAt : workId, updatedAt, ...params), select);
  }
  const results = await db.batch<LinkRow>(statements);
  if (action !== "set_work") runtime.flushPublicCachePurges();
  const rows = results[action === "delete" ? 0 : results.length - 1]!.results;
  const applied = new Set(rows.map(row => row.id));
  return {
    updatedLinks: action === "delete" ? [] : rows.map(row => managedLink(row, authorization, runtime.shortOrigin)),
    deletedIds: action === "delete" ? [...applied] : [],
    skippedIds: ids.filter(id => !applied.has(id)),
  };
}

export async function deleteLink(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string },
): Promise<{ deleted: true; id: string; code: string }> {
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.delete");
  assertWorkScopeForExisting(circle, existing);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  const [result] = await runtime.db.batch([
    runtime.db.prepare("DELETE FROM links WHERE id = ?").bind(existing.id),
    auditLink(runtime.db, authorization.account.id, existing, "delete", { before: existing.destination_url }),
    queuePurge(runtime.db, [linkCacheTag(existing.code)]),
  ]);
  if (!result || result.meta.changes < 1) {
    throw new Li1ApiError(404, "LINK_NOT_FOUND", "リンクが見つかりません。");
  }
  runtime.flushPublicCachePurges();
  return { deleted: true, id: existing.id, code: existing.code };
}

export function auditLink(
  db: D1Database,
  actorUserId: string,
  link: { id: string; circle_id: string },
  action: string,
  destination: { before?: string; after?: string } = {},
  values: { before?: string; after?: string } = {},
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, destination_after, destination_after_exact,
       value_before, value_after, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    link.id,
    link.circle_id,
    actorUserId,
    action,
    destination.before === undefined ? null : auditableUrl(destination.before),
    destination.after === undefined ? null : auditableUrl(destination.after),
    destination.after === undefined ? null : auditableUrl(destination.after) === destination.after ? 1 : 0,
    values.before ?? null,
    values.after ?? null,
    now(),
  );
}

export async function applyCircleLifecycle(
  runtime: Pick<Li1Runtime, "db" | "flushPublicCachePurges">,
  input: { circleId: string; event: "deletion_requested" | "deleted" },
): Promise<{ circleId: string; event: "deletion_requested" | "deleted" }> {
  const purge = queuePurge(runtime.db, [circleCacheTag(input.circleId)]);
  if (input.event === "deletion_requested") {
    await runtime.db.batch([
      runtime.db.prepare("INSERT INTO suspended_circles (circle_id, suspended_at) VALUES (?, ?) ON CONFLICT (circle_id) DO NOTHING")
        .bind(input.circleId, now()),
      purge,
    ]);
  } else {
    await runtime.db.batch([
      runtime.db.prepare("DELETE FROM links WHERE circle_id = ?").bind(input.circleId),
      runtime.db.prepare("DELETE FROM link_audit WHERE circle_id = ?").bind(input.circleId),
      runtime.db.prepare("DELETE FROM link_issuances WHERE circle_id = ?").bind(input.circleId),
      runtime.db.prepare("DELETE FROM link_source_backfills WHERE circle_id = ?").bind(input.circleId),
      runtime.db.prepare("DELETE FROM suspended_circles WHERE circle_id = ?").bind(input.circleId),
      purge,
    ]);
  }
  runtime.flushPublicCachePurges();
  return input;
}

export async function detachDeletedWork(db: D1Database, input: { circleId: string; workId: string }): Promise<void> {
  await db.prepare("UPDATE links SET work_id = NULL WHERE circle_id = ? AND work_id = ?")
    .bind(input.circleId, input.workId).run();
}

export async function listLinksByIds(
  runtime: Pick<Li1Runtime, "db" | "shortOrigin">,
  authorization: Li1AuthorizationContext,
  circleId: string,
  ids: string[],
): Promise<ManagedLink[]> {
  const circle = circleWithPermission(authorization, circleId, "link.view");
  if (ids.length === 0) return [];
  if (circle.workScoped === true && circle.works.length === 0) return [];
  const scopeSql = circle.workScoped === true ? " AND work_id IN (SELECT value FROM json_each(?))" : "";
  const params = circle.workScoped === true
    ? [circleId, JSON.stringify(ids), JSON.stringify(circle.works.map((work) => work.id))]
    : [circleId, JSON.stringify(ids)];
  const rows = await runtime.db.prepare(
    `SELECT ${LINK_SELECT} FROM links WHERE circle_id = ? AND id IN (SELECT value FROM json_each(?))${scopeSql}`,
  ).bind(...params).all<LinkRow>();
  const byId = new Map(rows.results.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [managedLink(row, authorization, runtime.shortOrigin)] : [];
  });
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/u;

function csvCell(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}

function csvTime(epochMs: number): string {
  return `${new Date(epochMs + 9 * 60 * 60 * 1000).toISOString().slice(0, 19)}+09:00`;
}

export async function exportLinksCsv(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  circleId: string,
): Promise<string> {
  const circle = circleWithPermission(authorization, circleId, "link.view");
  await runtime.limitRead(`actor:${authorization.account.id}`);
  const rows = circle.workScoped === true && circle.works.length === 0
    ? { results: [] as Omit<LinkRow, "suspended" | "paused_at" | "schedule">[] }
    : await (() => {
        const scopeSql = circle.workScoped === true ? " AND work_id IN (SELECT value FROM json_each(?))" : "";
        const params = circle.workScoped === true
          ? [circle.id, JSON.stringify(circle.works.map((work) => work.id))]
          : [circle.id];
        return runtime.db.prepare(
          `SELECT ${LINK_COLUMNS} FROM links WHERE circle_id = ?${scopeSql} ORDER BY created_at ASC, id ASC`,
        ).bind(...params).all<Omit<LinkRow, "suspended" | "paused_at" | "schedule">>();
      })();
  const workNames = new Map(circle.works.map((work) => [work.id, work.name]));
  const lines = [
    ["固定URL", "リンク先URL", "クエリを引き継ぐ", "メモ", "作品", "作成日時", "更新日時"],
    ...rows.results.map((row) => [
      `${runtime.shortOrigin}/${row.code}`,
      row.destination_url,
      row.forward_query === 1 ? "はい" : "いいえ",
      row.memo,
      row.work_id === null ? "" : workNames.get(row.work_id) ?? "",
      csvTime(row.created_at),
      csvTime(row.updated_at),
    ]),
  ];
  // The BOM lets Excel open the UTF-8 file without garbling Japanese text.
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
