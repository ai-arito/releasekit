import type { CircleOverview } from "../../shared/circle-overview";
import type { Permission } from "./permissions";
import type { Bindings } from "../types";

const exact = (value: number) => ({ value, precision: "exact" as const });

export async function circleOverview(env: Bindings, circleId: string, permissions: Set<Permission>): Promise<CircleOverview> {
  const workRows = env.DB.prepare(
    "SELECT id, name FROM works WHERE circle_id = ? AND status = 'active' ORDER BY name COLLATE NOCASE, id",
  ).bind(circleId).all<{ id: string; name: string }>();
  const activeIds = workRows.then(({ results }) => new Set(results.map(work => work.id)));
  const asOf = Date.now();
  const banners = new Map<string, number>();
  const releases = new Map<string, string>();

  async function read<T>(permission: Permission, query: () => Promise<T | null>) {
    if (!permissions.has(permission)) return { status: "forbidden" } as const;
    try {
      const value = await query();
      return value === null ? { status: "not-used" } as const : { status: "ready", value } as const;
    } catch {
      return { status: "failed", code: "SERVICE_UNAVAILABLE", retryable: true } as const;
    }
  }

  const [li1, banner, logset, clip] = await Promise.all([
    read("link.view", async () => {
      const rows = await env.LI1_DB.prepare(
        "SELECT work_id, COUNT(*) AS n FROM links WHERE circle_id = ? AND work_id IS NOT NULL GROUP BY work_id",
      ).bind(circleId).all<{ work_id: string; n: number }>();
      const active = await activeIds;
      return { links: exact(rows.results.reduce((n, row) => n + (active.has(row.work_id) ? row.n : 0), 0)) };
    }),
    read("banner.view", async () => {
      const rows = await env.BANNER_DB.prepare(
        `SELECT b.work_id,
           COUNT(CASE WHEN (b.starts_at IS NULL OR b.starts_at <= ?) AND (b.ends_at IS NULL OR b.ends_at > ?) THEN 1 END) AS live,
           COUNT(CASE WHEN b.starts_at > ? AND (b.ends_at IS NULL OR b.ends_at > b.starts_at) THEN 1 END) AS scheduled
         FROM banners b LEFT JOIN work_language_settings w ON w.work_id = b.work_id AND w.circle_id = b.circle_id
         WHERE b.scope = 'work' AND b.circle_id = ? AND b.paused = 0
           AND EXISTS (SELECT 1 FROM banner_variants v
             JOIN json_each(CASE WHEN w.locales_json IS NULL OR w.locales_json = '[]' THEN '["ja"]' ELSE w.locales_json END) l ON l.value = v.locale
             WHERE v.banner_id = b.id)
         GROUP BY b.work_id`,
      ).bind(asOf, asOf, asOf, circleId).all<{ work_id: string; live: number; scheduled: number }>();
      const active = await activeIds;
      let live = 0;
      let scheduled = 0;
      for (const row of rows.results) {
        if (!active.has(row.work_id)) continue;
        live += row.live;
        scheduled += row.scheduled;
        if (row.scheduled) banners.set(row.work_id, row.scheduled);
      }
      return { live: exact(live), scheduled: exact(scheduled) };
    }),
    read("logset.view", async () => {
      const rows = await env.LOGSET_DB.prepare(
        `SELECT o.work_id, EXISTS(SELECT 1 FROM changelog_entries e
           WHERE e.output_id = o.id AND e.status = 'published' AND e.published_at <= ?) AS published,
           (SELECT e.version FROM changelog_entries e WHERE e.output_id = o.id AND e.status = 'published'
            AND e.published_at > ? ORDER BY e.published_at, e.created_at DESC, e.id DESC LIMIT 1) AS next
         FROM changelog_outputs o WHERE o.circle_id = ?`,
      ).bind(asOf, asOf, circleId).all<{ work_id: string; published: number; next: string | null }>();
      const active = await activeIds;
      const seen = new Set<string>();
      let published = 0;
      let scheduled = 0;
      for (const row of rows.results) {
        if (!active.has(row.work_id) || seen.has(row.work_id)) continue;
        seen.add(row.work_id);
        if (row.published) published++;
        else if (row.next) scheduled++;
        if (row.next) releases.set(row.work_id, row.next);
      }
      return seen.size ? { published, scheduled } : null;
    }),
    read("clip.view", async () => {
      const rows = await env.CLIP_DB.prepare(
        `SELECT project_id, COUNT(*) AS n FROM error_issues WHERE circle_id = ? AND status = 'open' GROUP BY project_id
         UNION ALL SELECT project_id, 0 FROM project_settings WHERE circle_id = ?`,
      ).bind(circleId, circleId).all<{ project_id: string; n: number }>();
      const active = await activeIds;
      let count: number | null = null;
      for (const row of rows.results) if (active.has(row.project_id)) count = (count ?? 0) + row.n;
      return count === null ? null : { attention: exact(count), unresolved: exact(count) };
    }),
    activeIds,
  ]);
  const { results: works } = await workRows;
  const schedules = works.flatMap(({ id, name }) => banners.has(id) || releases.has(id)
    ? [{ workId: id, name, banners: banners.get(id) ?? 0, version: releases.get(id) ?? null }]
    : []);
  return { li1, banner, logset, clip, schedules };
}
