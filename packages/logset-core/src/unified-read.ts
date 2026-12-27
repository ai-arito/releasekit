import { serviceHref } from "@service-arito/brand";
import type {
  ServiceReadAuthorization,
  ServiceSearchRequest,
  ServiceSearchResponse,
  ServiceSummaryRequest,
  ServiceSummaryResponse,
} from "@service-arito/brand/contracts";
import { z } from "zod";
import { LogsetApiError } from "./http";

const releaseSchema = z.object({
  title: z.string().nullable(),
  updateType: z.string().nullable(),
  channel: z.string().nullable(),
  version: z.string().min(1).max(100),
  publishedAt: z.number().int().nonnegative().safe(),
}).strict();

function authorize(authorization: ServiceReadAuthorization<"logset">, circleId: string, workId: string | null): void {
  const circle = authorization.circles.find((item) => item.id === circleId);
  if (!circle || !circle.permissions.includes("logset.view") || (workId !== null && !circle.works.some((work) => work.id === workId))) {
    throw new LogsetApiError(403, "FORBIDDEN", "この更新履歴を閲覧する権限がありません。");
  }
}

export async function readWorkSummary(
  db: D1Database,
  input: ServiceSummaryRequest<"logset">,
): Promise<ServiceSummaryResponse<"logset">> {
  for (const target of input.targets) authorize(input.authorization, target.circleId, target.workId);
  const rows = await db.prepare(`WITH ranked AS (
    SELECT o.circle_id, o.work_id, o.primary_locale, e.id, e.version, e.published_at,
      e.update_type, e.release_channel, e.published_at > ?1 AS scheduled,
      COUNT(e.id) OVER phase AS total,
      ROW_NUMBER() OVER (phase ORDER BY
        CASE WHEN e.published_at > ?1 THEN e.published_at ELSE -e.published_at END,
        e.created_at DESC, e.id DESC) AS position
    FROM (SELECT DISTINCT json_extract(value, '$.circleId') AS circle_id,
                          json_extract(value, '$.workId') AS work_id FROM json_each(?2)) t
    JOIN changelog_outputs o ON o.circle_id = t.circle_id AND o.work_id = t.work_id
    LEFT JOIN changelog_entries e ON e.output_id = o.id AND e.status = 'published' AND e.published_at IS NOT NULL
    WINDOW phase AS (PARTITION BY o.id, e.published_at > ?1)
  )
  SELECT r.*, l.title FROM ranked r
  LEFT JOIN changelog_entry_localizations l ON l.entry_id = r.id AND l.locale = r.primary_locale
  WHERE r.position <= CASE WHEN r.scheduled THEN 2 ELSE 3 END
  ORDER BY r.scheduled DESC, r.position`)
    .bind(input.asOf, JSON.stringify(input.targets))
    .all<{ circle_id: string; work_id: string; id: string | null; version: string; published_at: number;
      update_type: string | null; release_channel: string | null; title: string | null; scheduled: number; total: number }>();
  return {
    works: input.targets.map((target) => {
      const matches = rows.results.filter(row => row.circle_id === target.circleId && row.work_id === target.workId);
      if (!matches.length) return { ...target, summary: { status: "not-used" } };
      const recent = matches.filter(row => row.id !== null).slice(0, 3).map(row => ({
        release: releaseSchema.parse({
          version: row.version,
          publishedAt: row.published_at,
          title: row.title,
          updateType: row.update_type,
          channel: row.release_channel,
        }),
        state: row.scheduled ? "scheduled" as const : "published" as const,
      }));
      const count = (scheduled: number) => ({
        value: matches.find(row => row.scheduled === scheduled)?.total ?? 0, precision: "exact" as const,
      });
      return { ...target, summary: { status: "ready", value: {
        latest: recent.find(item => item.state === "published")?.release ?? null,
        next: recent.find(item => item.state === "scheduled")?.release ?? null,
        publishedCount: count(0), scheduledCount: count(1),
        recent: recent.map(({ release, state }) => ({ ...release, state })),
      } } };
    }),
  };
}

export async function searchWorkEntries(
  db: D1Database,
  input: ServiceSearchRequest<"logset">,
): Promise<ServiceSearchResponse> {
  if (input.context) authorize(input.authorization, input.context.circleId, input.context.workId);
  if (!input.query || !input.context?.workId) return { results: [], hasMore: false };
  const circleId = input.context.circleId;
  const workId = input.context.workId;
  const rows = await db.prepare(`SELECT e.id, e.version, e.update_type, l.title, l.content FROM changelog_outputs o
    JOIN changelog_entries e ON e.output_id = o.id
    JOIN changelog_entry_localizations l ON l.entry_id = e.id AND l.locale = o.primary_locale
    WHERE o.circle_id = ? AND o.work_id = ? AND
      (instr(lower(e.version), lower(?)) > 0 OR instr(lower(COALESCE(e.update_type, '')), lower(?)) > 0 OR
        EXISTS (SELECT 1 FROM changelog_entry_localizations q WHERE q.entry_id = e.id
          AND (instr(lower(COALESCE(q.title, '')), lower(?)) > 0 OR instr(lower(q.content), lower(?)) > 0)))
    ORDER BY e.published_at DESC, e.created_at DESC, e.id DESC LIMIT ?`)
    .bind(circleId, workId, input.query, input.query, input.query, input.query, input.limit + 1)
    .all<{ id: string; version: string; update_type: string | null; title: string | null; content: string }>();
  const href = serviceHref("logset", { circleId, workId }, "account");
  return {
    results: rows.results.slice(0, input.limit).map((row) => ({
      id: `logset:entry:${row.id}`,
      group: "entries",
      service: "logset",
      title: [row.version, row.title || row.update_type].filter(Boolean).join(" "),
      subtitle: row.content.replace(/\s+/gu, " ").slice(0, 200),
      href,
      circleId,
      workId,
    })),
    hasMore: rows.results.length > input.limit,
  };
}
