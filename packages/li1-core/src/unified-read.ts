import { serviceHref } from "@service-arito/brand";
import type { ServiceLinkListRequest, ServiceLinkListResponse, ServiceReadAuthorization, ServiceSearchRequest, ServiceSearchResponse, ServiceSummaryRequest, ServiceSummaryResponse, WorkTarget } from "@service-arito/brand/contracts";
import { Li1ApiError } from "./http";

function authorizeTarget(authorization: ServiceReadAuthorization<"li1">, target: { circleId: string; workId: string | null }): void {
  const circle = authorization.circles.find(c => c.id === target.circleId);
  if (!circle || !circle.permissions.includes("link.view") || (target.workId !== null && !circle.works.some(w => w.id === target.workId))) {
    throw new Li1ApiError(403, "FORBIDDEN", "この対象を閲覧する権限がありません。");
  }
}

export async function readLinkSummary(db: D1Database, input: ServiceSummaryRequest<"li1">): Promise<ServiceSummaryResponse<"li1">> {
  input.targets.forEach(target => authorizeTarget(input.authorization, target));
  const counts = await db.prepare(`SELECT l.circle_id, l.work_id, COUNT(*) AS total FROM links l
    JOIN json_each(?1) target ON l.circle_id = json_extract(target.value, '$.circleId')
      AND l.work_id = json_extract(target.value, '$.workId') GROUP BY l.circle_id, l.work_id`)
    .bind(JSON.stringify(input.targets)).all<{ circle_id: string; work_id: string; total: number }>();
  const byTarget = new Map(counts.results.map(row => [`${row.circle_id}:${row.work_id}`, row.total]));
  return { works: input.targets.map((target: WorkTarget) => ({ ...target,
    summary: { status: "ready", value: { links: { value: byTarget.get(`${target.circleId}:${target.workId}`) ?? 0, precision: "exact" } } },
  })) };
}

export async function searchLinks(db: D1Database, input: ServiceSearchRequest<"li1">): Promise<ServiceSearchResponse> {
  if (input.context) authorizeTarget(input.authorization, input.context);
  if (!input.context || !input.query) return { results: [], hasMore: false };
  const target = input.context;
  const query = input.query.replace(/^(?:https?:\/\/)?links\.releasekit\.example\.com\//iu, "");
  const rows = await db.prepare(`SELECT id, code, memo, work_id FROM links
    WHERE circle_id = ?1 AND (?2 IS NULL OR work_id = ?2)
      AND (instr(lower(code), lower(?3)) > 0 OR instr(lower(memo), lower(?3)) > 0 OR instr(lower(destination_url), lower(?3)) > 0)
    ORDER BY created_at DESC, id DESC LIMIT ?4`)
    .bind(target.circleId, target.workId, query, input.limit + 1).all<{ id: string; code: string; memo: string; work_id: string | null }>();
  return { hasMore: rows.results.length > input.limit, results: rows.results.slice(0, input.limit).map(row => {
    const href = new URL(serviceHref("li1", { circleId: target.circleId, ...(target.workId ? { workId: target.workId } : {}) }, "account"));
    href.searchParams.set("q", row.code);
    return { id: `li1:link:${row.id}`, group: "links", service: "li1", title: row.memo || "メモなし", subtitle: `links.releasekit.example.com/${row.code}`,
      href: href.href, circleId: target.circleId, ...(target.workId ? { workId: target.workId } : {}) };
  }) };
}

type ServiceLinkRow = {
  id: string;
  code: string;
  destination_url: string;
  memo: string;
  work_id: string | null;
  paused_at: number | null;
  suspended: number;
};

export async function listServiceLinks(db: D1Database, shortOrigin: string, input: ServiceLinkListRequest): Promise<ServiceLinkListResponse> {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const workId = input.workId ?? null;
  const rawQuery = (input.query ?? "").trim();
  const query = rawQuery.replace(/^(?:https?:\/\/)?links\.releasekit\.example\.com\//iu, "");
  const select = `SELECT l.id, l.code, l.destination_url, l.memo, l.work_id, l.paused_at,
    EXISTS (SELECT 1 FROM link_suspensions s WHERE s.code = l.code) AS suspended
    FROM links l`;
  const rows = query
    ? await db.prepare(`${select}
      WHERE l.circle_id = ?1 AND (?2 IS NULL OR l.work_id = ?2)
        AND (instr(lower(l.code), lower(?3)) > 0 OR instr(lower(l.memo), lower(?3)) > 0 OR instr(lower(l.destination_url), lower(?3)) > 0)
      ORDER BY l.created_at DESC, l.id DESC LIMIT ?4`)
      .bind(input.circleId, workId, query, limit).all<ServiceLinkRow>()
    : await db.prepare(`${select}
      WHERE l.circle_id = ?1 AND (?2 IS NULL OR l.work_id = ?2)
      ORDER BY l.created_at DESC, l.id DESC LIMIT ?3`)
      .bind(input.circleId, workId, limit).all<ServiceLinkRow>();
  return {
    links: rows.results.map(row => ({
      id: row.id,
      code: row.code,
      shortUrl: `${shortOrigin}/${row.code}`,
      destinationUrl: row.destination_url,
      memo: row.memo,
      workId: row.work_id,
      status: row.suspended === 1 || row.paused_at !== null ? "disabled" : "active",
    })),
  };
}
