import {
  FEEDBACK_SELECT_COLUMNS,
  collectEventR2DeletionEntries,
  mapFeedback,
  projectList,
  summarizePage,
  type EventDeletionRow,
  type FeedbackRow,
  type ListOptions,
  type ProjectScope,
} from "./sentry-store-shared";
import {
  UNTRUSTED_FEEDBACK_DATA_NOTE,
  formatFeedbackForAi,
  type FeedbackLinkedIssue,
  type FeedbackListResponse,
  type FeedbackReportDetail,
  type FeedbackReportSummary,
  type IssueStatus,
} from "./clip-sentry";
import { ApiError } from "./http";
import { now } from "./crypto";
import { z } from "zod";
import { type ClipEnv } from "./types";
import { enqueueR2DeletionStatements } from "./budget-governor";

export async function listFeedbackReports(
  db: D1Database,
  scope: ProjectScope,
  options: ListOptions = {},
): Promise<FeedbackListResponse> {
  const list = projectList(db, scope, "feedback_reports", options);
  list.equal("environment", options.environment?.trim());
  list.search(["message", "contact_name", "game_version", "tags_json", "contexts_json", "note"]);
  if (list.status !== "all") list.equal("status", list.status);
  const [rows, totalResult, countsResult, envsResult] = await db.batch([
    ...list.statements("received_at DESC, id DESC"),
    list.distinct("environment"),
  ]);
  const { items, total, counts, environments, hasMore } = summarizePage(
    list.limit, mapFeedback, rows, totalResult, countsResult, envsResult,
  );
  return {
    items,
    total,
    counts,
    environments: [...new Set(environments)],
    hasMore,
    securityNote: UNTRUSTED_FEEDBACK_DATA_NOTE,
  };
}

async function requireFeedback(db: D1Database, scope: ProjectScope, feedbackId: string) {
  const row = await db.prepare(
    `SELECT ${FEEDBACK_SELECT_COLUMNS}
     FROM feedback_reports
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow>();

  if (!row) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }
  return row;
}

export async function getFeedbackDetail(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
): Promise<FeedbackReportDetail> {
  const row = await db.prepare(
    `SELECT f.*, i.id AS issue_id, i.title AS issue_title, i.plain_title, i.status AS issue_status
     FROM feedback_reports f
     LEFT JOIN error_events e ON e.project_id = f.project_id AND e.external_id = f.associated_event_id
       AND f.associated_event_id <> ''
     LEFT JOIN error_issues i ON i.id = e.issue_id AND i.project_id = f.project_id AND i.circle_id = f.circle_id
     WHERE f.id = ? AND f.circle_id = ? AND f.project_id = ? LIMIT 1`,
  ).bind(feedbackId, scope.circleId, scope.projectId).first<FeedbackRow & (
    | { issue_id: null }
    | { issue_id: string; issue_title: string; plain_title: string | null; issue_status: IssueStatus }
  )>();
  if (!row) throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  const feedback = mapFeedback(row);
  const linkedIssue: FeedbackLinkedIssue | null = row.issue_id === null ? null : {
    id: row.issue_id,
    title: row.issue_title,
    plainTitle: row.plain_title?.trim() || row.issue_title,
    status: row.issue_status,
  };

  return {
    feedback,
    linkedIssue,
    securityNote: UNTRUSTED_FEEDBACK_DATA_NOTE,
    markdown: formatFeedbackForAi(feedback, linkedIssue),
  };
}

export async function updateFeedbackReport(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
  patch: { status?: IssueStatus; note?: string },
): Promise<FeedbackReportSummary> {
  const existing = await requireFeedback(db, scope, feedbackId);

  const nextStatus = patch.status ?? existing.status;
  const nextNote = patch.note !== undefined ? patch.note.slice(0, 4000) : existing.note;
  const at = now();

  await db.prepare(
    `UPDATE feedback_reports
     SET status = ?, note = ?, updated_at = ?
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(nextStatus, nextNote, at, feedbackId, scope.circleId, scope.projectId).run();

  return mapFeedback(await requireFeedback(db, scope, feedbackId));
}

export async function bulkUpdateFeedbackReports(
  db: D1Database, scope: ProjectScope, feedbackIds: readonly string[], patch: { status: IssueStatus },
) {
  const ids = [...new Set(feedbackIds)];
  const at = now();
  const results = await db.batch(ids.map(id => db.prepare(
    "UPDATE feedback_reports SET status = ?, updated_at = ? WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(patch.status, at, id, scope.circleId, scope.projectId)));
  return { updatedIds: ids.filter((_, index) => results[index]?.meta.changes), status: patch.status };
}

export async function bulkDeleteFeedbackReports(
  db: D1Database, scope: ProjectScope, feedbackIds: readonly string[],
) {
  const ids = [...new Set(feedbackIds)];
  const results = await db.batch(ids.map(id => db.prepare(
    "DELETE FROM feedback_reports WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(id, scope.circleId, scope.projectId)));
  return { deletedIds: ids.filter((_, index) => results[index]?.meta.changes) };
}

export async function deleteFeedbackReport(
  db: D1Database,
  scope: ProjectScope,
  feedbackId: string,
): Promise<{ deleted: true; feedbackId: string }> {
  const res = await db.prepare(
    "DELETE FROM feedback_reports WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(feedbackId, scope.circleId, scope.projectId).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new ApiError(404, "FEEDBACK_NOT_FOUND", "フィードバックが見つかりません。");
  }
  return { deleted: true, feedbackId };
}

export const accountDeletionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("circle.deleted"),
    circleId: z.uuid(),
    workId: z.null(),
    occurredAt: z.number().int().positive(),
  }).strict(),
  z.object({
    type: z.literal("work.deleted"),
    circleId: z.uuid(),
    workId: z.uuid(),
    occurredAt: z.number().int().positive(),
  }).strict(),
]);

export type AccountDeletionEvent = z.infer<typeof accountDeletionSchema>;

export type AccountDeletionSummary = Readonly<{
  deletedIssues: number;
  deletedEvents: number;
  deletedDebugFiles: number;
  queuedR2Deletions: number;
}>;

const DELETION_BATCH_CHUNK = 50;

async function runDeletionBatch(db: D1Database, stmts: readonly D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += DELETION_BATCH_CHUNK) {
    await db.batch(stmts.slice(i, i + DELETION_BATCH_CHUNK));
  }
}

type SymbolObjectRow = { r2_key: string; size_bytes: number };

async function circleProjectIds(db: D1Database, circleId: string) {
  const tables = [
    "project_settings", "error_issues", "error_events", "feedback_reports", "debug_files", "releases", "project_keys",
  ];
  const results = await db.batch<{ project_id: string }>(tables.map(table =>
    db.prepare(`SELECT DISTINCT project_id FROM ${table} WHERE circle_id = ?`).bind(circleId)
  ));
  const ids = new Set([circleId]);
  for (const result of results) {
    for (const row of result?.results ?? []) if (row.project_id) ids.add(row.project_id);
  }
  return [...ids];
}

async function verifyWorkOwner(db: D1Database, workId: string, circleId: string) {
  const tables = [
    "project_settings", "error_issues", "error_events", "debug_files", "feedback_reports", "project_keys", "releases",
  ];
  const mismatchRows = await db.batch(tables.map(table =>
    db.prepare(`SELECT circle_id FROM ${table} WHERE project_id = ? AND circle_id <> ? LIMIT 1`).bind(workId, circleId)
  ));
  if (mismatchRows.some(res => res.results?.length)) {
    throw new ApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
}

export async function deleteAccountDeletedData(
  env: Pick<ClipEnv, "DB">,
  input: AccountDeletionEvent,
): Promise<AccountDeletionSummary> {
  const deletedAt = now();
  const { DB: db } = env;
  const { circleId, workId } = input;
  const isWork = input.type === "work.deleted";
  if (isWork) await verifyWorkOwner(db, input.workId, circleId);
  const projectIds = isWork ? [] : await circleProjectIds(db, circleId);

  const where = isWork ? "project_id = ? AND circle_id = ?" : "circle_id = ?";
  const params = isWork ? [workId, circleId] : [circleId];
  const chunkSql = "SELECT r2_key, size_bytes FROM symbol_upload_chunks WHERE project_id";
  const [events, debugFiles, chunks, issues] = await Promise.all([
    db.prepare(
      `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events WHERE ${where}`,
    ).bind(...params).all<EventDeletionRow>(),
    db.prepare(`SELECT r2_key, size_bytes FROM debug_files WHERE ${where}`).bind(...params).all<SymbolObjectRow>(),
    isWork ? db.prepare(`${chunkSql} = ?`).bind(workId).all<SymbolObjectRow>() : null,
    db.prepare(`SELECT COUNT(*) AS cnt FROM error_issues WHERE ${where}`).bind(...params).first<{ cnt: number }>(),
  ]);

  const issueScope = `issue_id IN (SELECT id FROM error_issues WHERE ${where})`;
  const deletes = [
    db.prepare(`DELETE FROM error_issue_reporters WHERE ${issueScope}`).bind(...params),
    ...["issue_facets", "issue_hourly_buckets"].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE ${isWork ? "project_id = ? OR " : ""}${issueScope}`)
        .bind(...(isWork ? [workId, ...params] : params))
    ),
  ];
  const entries = collectEventR2DeletionEntries(events.results);
  function queueSymbols(rows: SymbolObjectRow[]) {
    for (const row of rows) {
      entries.push({ bucket: "symbols", r2Key: row.r2_key, sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)) });
    }
  }
  queueSymbols(debugFiles.results);
  if (chunks) queueSymbols(chunks.results);
  for (let i = 0; i < projectIds.length; i += DELETION_BATCH_CHUNK) {
    const ids = projectIds.slice(i, i + DELETION_BATCH_CHUNK);
    const inList = `IN (${ids.map(() => "?").join(", ")})`;
    queueSymbols((await db.prepare(`${chunkSql} ${inList}`).bind(...ids).all<SymbolObjectRow>()).results);
    for (const table of ["issue_facets", "issue_hourly_buckets", "issue_spike_windows", "symbol_upload_chunks", "session_dedup"]) {
      deletes.push(db.prepare(`DELETE FROM ${table} WHERE project_id ${inList}`).bind(...ids));
    }
  }

  const enqueueStmts = enqueueR2DeletionStatements(db, entries, deletedAt);
  await runDeletionBatch(db, enqueueStmts);

  const removeProject = (table: string) => db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).bind(workId);
  const removeOwned = (table: string) => db.prepare(`DELETE FROM ${table} WHERE ${where}`).bind(...params);
  if (isWork) deletes.push(removeProject("issue_spike_windows"));
  deletes.push(...["error_events", "error_issues", "feedback_reports", "debug_files"].map(removeOwned));
  if (isWork) deletes.push(removeProject("symbol_upload_chunks"));
  deletes.push(removeOwned("releases"));
  if (isWork) deletes.push(removeProject("session_dedup"));
  deletes.push(removeOwned("project_keys"), removeOwned("project_settings"));

  if (isWork) await db.batch(deletes);
  else await runDeletionBatch(db, deletes);

  return {
    deletedIssues: Number(issues?.cnt ?? 0),
    deletedEvents: events.results.length,
    deletedDebugFiles: debugFiles.results.length,
    queuedR2Deletions: enqueueStmts.length,
  };
}
