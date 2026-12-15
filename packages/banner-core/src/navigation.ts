import { serviceHref } from "@service-arito/brand";
import type {
  ServiceSummaryRequest,
  ServiceSummaryResponse,
  ServiceSearchRequest,
  ServiceSearchResponse,
} from "@service-arito/brand/contracts";
import { BannerApiError } from "./http";

type BannerAuthorizedReadCircle = ServiceSummaryRequest<"banner">["authorization"]["circles"][number] & {
  workScoped?: boolean;
};

function authorizedCircle(
  input: { circles: readonly BannerAuthorizedReadCircle[] },
  circleId: string,
  workId?: string,
) {
  const circle = input.circles.find((c) => c.id === circleId);
  if (
    !circle ||
    !circle.permissions.includes("banner.view") ||
    (workId !== undefined && !circle.works.some((w) => w.id === workId))
  ) {
    throw new BannerApiError(403, "FORBIDDEN", "この対象の閲覧権限がありません。");
  }
  return circle;
}

export async function readBannerWorkSummary(
  db: D1Database,
  input: ServiceSummaryRequest<"banner">,
): Promise<ServiceSummaryResponse<"banner">> {
  for (const target of input.targets) {
    authorizedCircle(input.authorization, target.circleId, target.workId);
  }
  const { results } = await db.prepare(
    `SELECT
       COUNT(CASE WHEN b.id IS NOT NULL AND (b.starts_at IS NULL OR b.starts_at <= ?) AND (b.ends_at IS NULL OR b.ends_at > ?) THEN 1 END) AS live,
       COUNT(CASE WHEN b.starts_at > ? AND (b.ends_at IS NULL OR b.ends_at > b.starts_at) THEN 1 END) AS scheduled
     FROM json_each(?) t
     LEFT JOIN work_language_settings w ON w.work_id = json_extract(t.value, '$.workId') AND w.circle_id = json_extract(t.value, '$.circleId')
     LEFT JOIN banners b ON b.scope = 'work' AND b.circle_id = json_extract(t.value, '$.circleId')
       AND b.work_id = json_extract(t.value, '$.workId') AND b.paused = 0
       AND EXISTS (
         SELECT 1 FROM banner_variants v
         JOIN json_each(CASE WHEN w.locales_json IS NULL OR w.locales_json = '[]' THEN '["ja"]' ELSE w.locales_json END) l ON l.value = v.locale
         WHERE v.banner_id = b.id
       )
     GROUP BY t.key ORDER BY t.key`,
  ).bind(input.asOf, input.asOf, input.asOf, JSON.stringify(input.targets))
    .all<{ live: number; scheduled: number }>();
  return {
    works: input.targets.map((target, i) => {
      const counts = results[i];
      if (!counts) throw new Error("D1 summary result is missing.");
      return {
        ...target,
        summary: {
          status: "ready",
          value: {
            live: { value: counts.live, precision: "exact" },
            scheduled: { value: counts.scheduled, precision: "exact" },
          },
        },
      };
    }),
  };
}

export async function searchBannerItems(
  db: D1Database,
  input: ServiceSearchRequest<"banner">,
): Promise<ServiceSearchResponse> {
  if (!input.context) return { results: [], hasMore: false };
  const { circleId, workId } = input.context;
  const circle = authorizedCircle(input.authorization, circleId, workId ?? undefined);
  if (workId === null && circle.workScoped === true) {
    throw new BannerApiError(403, "FORBIDDEN", "この対象の閲覧権限がありません。");
  }
  if (!input.query) return { results: [], hasMore: false };
  const query = `%${input.query.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await db.prepare(
    `SELECT b.id, b.name, b.work_id FROM banners b WHERE b.circle_id = ? AND b.scope = ? AND ${workId === null ? "b.work_id IS NULL" : "b.work_id = ?"}
      AND (b.name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM banner_variants v WHERE v.banner_id = b.id AND v.destination_url LIKE ? ESCAPE '\\'))
     ORDER BY b.updated_at DESC, b.id DESC LIMIT ?`,
  )
    .bind(
      circleId,
      workId === null ? "circle" : "work",
      ...(workId === null ? [] : [workId]),
      query,
      query,
      input.limit + 1,
    )
    .all<{ id: string; name: string | null; work_id: string | null }>();
  return {
    results: rows.results
      .slice(0, input.limit)
      .map((row) => ({
        id: `banner:banners:${row.id}`,
        group: "banners",
        service: "banner",
        title: row.name ?? "バナー",
        href: serviceHref(
          "banner",
          { circleId, ...(workId ? { workId } : {}) },
          "account",
        ),
        circleId,
        ...(workId ? { workId } : {}),
      })),
    hasMore: rows.results.length > input.limit,
  };
}
