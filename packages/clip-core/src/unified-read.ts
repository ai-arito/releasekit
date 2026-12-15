import {
  type SavedWorkContext,
  type SearchResult,
  type ServiceReadAuthorization,
  type ServiceSearchResponse,
  type ServiceSummaryResponse,
  type WorkTarget,
} from "@service-arito/brand/contracts";
import { contextSearch, getService } from "@service-arito/brand";
import { ENGINE_LABELS, ISSUE_STATUS_LABELS, type EngineId, type IssueStatus } from "./clip-sentry";
import { ApiError } from "./http";

function authorize(authorization: ServiceReadAuthorization<"clip">, circleId: string, workId: string) {
  const circle = authorization.circles.find((v) => v.id === circleId);
  if (!circle || !circle.works.some((v) => v.id === workId) || !circle.permissions.includes("clip.view")) {
    throw new ApiError(403, "FORBIDDEN", "この作品を閲覧する権限がありません。");
  }
  return circle;
}

export async function readClipWorkSummary(
  db: D1Database,
  authorization: ServiceReadAuthorization<"clip">,
  targets: readonly WorkTarget[],
  signal?: AbortSignal,
): Promise<ServiceSummaryResponse<"clip">> {
  for (const target of targets) authorize(authorization, target.circleId, target.workId);

  if (!targets.length) return { works: [] };
  type Row = { circle_id: string | null; open_count: number };
  const key = (target: WorkTarget) => JSON.stringify([target.circleId, target.workId]);
  const rows = new Map<string, Row>();
  async function readBatch(batch: readonly WorkTarget[]): Promise<boolean> {
    signal?.throwIfAborted();
    let results: Row[];
    try {
      results = (await db.prepare(
        `SELECT s.circle_id,
           (SELECT COUNT(*) FROM error_issues i
            WHERE i.circle_id = json_extract(t.value, '$.circleId')
              AND i.project_id = json_extract(t.value, '$.workId') AND i.status = 'open') AS open_count
         FROM json_each(?) t
         LEFT JOIN project_settings s ON s.project_id = json_extract(t.value, '$.workId')
         ORDER BY t.key`,
      ).bind(JSON.stringify(batch)).all<Row>()).results;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ApiError && error.status === 404) throw error;
      return false;
    }
    signal?.throwIfAborted();
    batch.forEach((target, i) => {
      const row = results[i];
      if (!row) throw new Error("D1 summary result is missing.");
      if (row.circle_id !== null && row.circle_id !== target.circleId) {
        throw new ApiError(404, "NOT_FOUND", "作品が見つかりません。");
      }
      rows.set(key(target), row);
    });
    return true;
  }

  const unique = [...new Map(targets.map(target => [key(target), target])).values()];
  async function splitFailed(batch: readonly WorkTarget[]): Promise<void> {
    if (batch.length < 2) return;
    const mid = Math.floor(batch.length / 2);
    const left = batch.slice(0, mid);
    const right = batch.slice(mid);
    const leftOk = await readBatch(left);
    const rightOk = await readBatch(right);
    // Probe the same statement without work data once before expanding two failures.
    if (batch === unique && !leftOk && !rightOk && !(await readBatch([]))) return;
    if (!leftOk) await splitFailed(left);
    if (!rightOk) await splitFailed(right);
  }
  if (!(await readBatch(unique))) await splitFailed(unique);
  return {
    works: targets.map(target => {
      const row = rows.get(key(target));
      if (!row) {
        return { ...target, summary: { status: "failed", code: "SERVICE_UNAVAILABLE", retryable: true } };
      }
      if (row.circle_id === null && row.open_count === 0) {
        return { ...target, summary: { status: "not-used" } };
      }
      return {
        ...target,
        summary: {
          status: "ready",
          value: {
            attention: { value: row.open_count, precision: "exact" },
            unresolved: { value: row.open_count, precision: "exact" },
          },
        },
      };
    }),
  };
}

export async function searchClipNavigation(
  db: D1Database,
  authorization: ServiceReadAuthorization<"clip">,
  input: { context: SavedWorkContext; query: string; limit: number },
  signal?: AbortSignal,
): Promise<ServiceSearchResponse> {
  const { context, query, limit } = input;
  if (context && !authorization.circles.some((circle) => circle.id === context.circleId && circle.permissions.includes("clip.view"))) {
    throw new ApiError(403, "FORBIDDEN", "このサークルを閲覧する権限がありません。");
  }
  const workId = context?.workId;
  if (!workId || !query.trim()) return { results: [], hasMore: false };
  const circleId = context.circleId;
  authorize(authorization, circleId, workId);
  signal?.throwIfAborted();

  const pattern = `%${query.trim().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
  const rows = (await db.prepare(
    `SELECT id, engine, status, title, plain_title, culprit, occurrence_count
     FROM error_issues
     WHERE circle_id = ? AND project_id = ?
       AND (plain_title LIKE ? ESCAPE '\\' OR plain_summary LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\' OR culprit LIKE ? ESCAPE '\\')
     ORDER BY last_seen_at DESC, id DESC
     LIMIT ?`,
  ).bind(circleId, workId, pattern, pattern, pattern, pattern, pattern, limit + 1).all<{
    id: string;
    engine: EngineId;
    status: IssueStatus;
    title: string;
    plain_title: string | null;
    culprit: string;
    occurrence_count: number;
  }>()).results;

  const hasMore = rows.length > limit;
  const results: SearchResult[] = rows.slice(0, limit).map((row) => {
    const href = new URL(`/app/projects/${workId}/issues/${row.id}`, getService("clip").href);
    href.search = contextSearch({ circleId, workId }, "clip");
    return {
      id: `clip:issue:${row.id}`,
      group: "clips",
      service: "clip",
      title: row.plain_title?.trim() || row.title,
      subtitle: [ENGINE_LABELS[row.engine], ISSUE_STATUS_LABELS[row.status], `${row.occurrence_count}回`, row.culprit]
        .filter(Boolean)
        .join(" · "),
      href: href.href,
      circleId,
      workId,
    };
  });

  return { results, hasMore };
}
