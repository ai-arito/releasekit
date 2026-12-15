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
  version: z.string().min(1).max(100),
  publishedAt: z.number().int().nonnegative().safe(),
}).strict();

const logsetReadySummarySchema = z.object({
  status: z.literal("ready"),
  value: z.object({
    latest: releaseSchema.nullable(),
    next: releaseSchema.nullable(),
  }).strict(),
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
  const rows = await db.prepare(`SELECT o.circle_id, o.work_id,
    (SELECT json_object('version', e.version, 'publishedAt', e.published_at) FROM changelog_entries e
      WHERE e.output_id = o.id AND e.status = 'published' AND e.published_at <= ? ORDER BY e.published_at DESC, e.created_at DESC, e.id DESC LIMIT 1) AS latest,
    (SELECT json_object('version', e.version, 'publishedAt', e.published_at) FROM changelog_entries e
      WHERE e.output_id = o.id AND e.status = 'published' AND e.published_at > ? ORDER BY e.published_at ASC, e.created_at DESC, e.id DESC LIMIT 1) AS next
    FROM (SELECT DISTINCT json_extract(value, '$.circleId') AS circle_id,
                          json_extract(value, '$.workId') AS work_id FROM json_each(?)) t
    CROSS JOIN changelog_outputs o ON o.circle_id = t.circle_id AND o.work_id = t.work_id`)
    .bind(input.asOf, input.asOf, JSON.stringify(input.targets))
    .all<{ circle_id: string; work_id: string; latest: string | null; next: string | null }>();
  return {
    works: input.targets.map((target) => {
      const row = rows.results.find((item) => item.circle_id === target.circleId && item.work_id === target.workId);
      const summary = row
        ? logsetReadySummarySchema.parse({
            status: "ready",
            value: {
              latest: row.latest === null ? null : JSON.parse(row.latest),
              next: row.next === null ? null : JSON.parse(row.next),
            },
          })
        : { status: "not-used" as const };
      return { ...target, summary };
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
