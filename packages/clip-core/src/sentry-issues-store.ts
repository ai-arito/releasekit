import {
  CRASH_CATEGORIES,
  ENGINES,
  MAX_EVENTS_PER_ISSUE,
  UNTRUSTED_CLIENT_DATA_NOTE,
  formatIssueForAi,
  formatIssuesReportForAi,
  markdownCodeFence,
  scrubPiiText,
  type AiIssueContext,
  type AttachmentPreviewResult,
  type BreakdownEntry,
  type CrashCategory,
  type EngineId,
  type ErrorEventRecord,
  type EventAttachmentMeta,
  type FullEventPayload,
  type IssueDetail,
  type IssueSort,
  type IssueStatus,
  type IssueSummary,
} from "./clip-sentry";
import {
  EVENT_SELECT_COLUMNS,
  HOUR_MS,
  ISSUE_SELECT_COLUMNS,
  collectEventR2DeletionEntries,
  escapeLikePattern,
  mapEvent,
  mapIssue,
  parseJsonSafe,
  projectList,
  summarizePage,
  type EventDeletionRow,
  type EventRow,
  type IssueRow,
  type ProjectScope,
  type StoreEnv,
} from "./sentry-store-shared";
import {
  buildMergeIssueFacetStatements,
  issueFacetsStatement,
  mapIssueFacets,
  type IssueFacetRow,
} from "./issue-facets";
import { now } from "./crypto";
import { buildZeroFilledHourlyTrend, type TrendRow } from "./sentry-release-store";
import { ApiError } from "./http";
import { sanitizeMimeContentType } from "./sentry-envelope";
import { enqueueR2DeletionStatements } from "./budget-governor";

export type ListIssuesOptions = Readonly<{
  status?: IssueStatus | "all";
  engine?: EngineId;
  environment?: string;
  crashCategory?: CrashCategory;
  version?: string;
  os?: string;
  gpu?: string;
  tag?: string;
  query?: string;
  sort?: IssueSort;
  limit?: number;
  offset?: number;
}>;

export type ListIssuesResult = Readonly<{
  items: readonly IssueSummary[];
  total: number;
  counts: Readonly<Record<IssueStatus, number>>;
  engines: readonly EngineId[];
  environments: readonly string[];
  crashCategories: readonly CrashCategory[];
  versions: readonly string[];
  osList: readonly string[];
  gpuList: readonly string[];
  hasMore: boolean;
}>;

export async function listIssues(
  db: D1Database,
  scope: ProjectScope,
  options: ListIssuesOptions = {},
): Promise<ListIssuesResult> {
  const sort = options.sort ?? "last_seen";
  const list = projectList(db, scope, "error_issues", options);
  const { where, params, status } = list;

  if (status !== "all") {
    where.push("status = ?");
    params.push(status);
  }
  list.equal("engine", options.engine);
  list.equal("environment", options.environment?.trim());
  list.equal("crash_category", options.crashCategory);
  if (options.version?.trim()) {
    const version = options.version.trim();
    where.push(
      `(latest_version = ? OR first_version = ? OR EXISTS (
        SELECT 1 FROM issue_facets f
        WHERE f.project_id = error_issues.project_id
          AND f.issue_id = error_issues.id
          AND f.facet_type = 'version'
          AND f.facet_value = ?
      ))`,
    );
    params.push(version, version, version);
  }
  for (const facet of ["os", "gpu"] as const) {
    const value = options[facet]?.trim();
    if (!value) continue;
    where.push(
      `EXISTS (
        SELECT 1 FROM issue_facets f
        WHERE f.project_id = error_issues.project_id
          AND f.issue_id = error_issues.id
          AND f.facet_type = '${facet}'
          AND LOWER(f.facet_value) LIKE ? ESCAPE '\\'
      )`,
    );
    params.push(`%${escapeLikePattern(value.toLowerCase())}%`);
  }
  if (options.tag?.trim()) {
    const rawTag = options.tag.trim();
    const colonIdx = rawTag.indexOf(":");
    if (colonIdx > 0 && colonIdx < rawTag.length - 1) {
      const tagKey = rawTag.slice(0, colonIdx).trim();
      const tagVal = rawTag.slice(colonIdx + 1).trim();
      if (tagKey && tagVal) {
        where.push(
          `EXISTS (
            SELECT 1 FROM error_events e, json_each(e.tags_json) je
            WHERE e.issue_id = error_issues.id
              AND e.project_id = error_issues.project_id
              AND e.tags_json <> '{}'
              AND json_valid(e.tags_json)
              AND LOWER(je.key) = LOWER(?)
              AND LOWER(CAST(je.value AS TEXT)) = LOWER(?)
          )`,
        );
        params.push(tagKey, tagVal);
      }
    } else {
      const stripped = rawTag.replace(/^:+|:+$/gu, "").trim() || rawTag;
      const tagPattern = `%${escapeLikePattern(stripped.toLowerCase())}%`;
      where.push(
        `EXISTS (
          SELECT 1 FROM error_events e, json_each(e.tags_json) je
          WHERE e.issue_id = error_issues.id
            AND e.project_id = error_issues.project_id
            AND e.tags_json <> '{}'
            AND json_valid(e.tags_json)
            AND (
              LOWER(je.key) LIKE ? ESCAPE '\\'
              OR LOWER(CAST(je.value AS TEXT)) LIKE ? ESCAPE '\\'
            )
        )`,
      );
      params.push(tagPattern, tagPattern);
    }
  }
  list.search(["plain_title", "plain_summary", "title", "message", "culprit", "note"]);

  const orderBy = sort === "occurrences"
    ? "occurrence_count DESC, last_seen_at DESC, id DESC"
    : sort === "users"
      ? "affected_users_count DESC, last_seen_at DESC, id DESC"
      : sort === "first_seen"
        ? "first_seen_at DESC, id DESC"
        : "last_seen_at DESC, id DESC";

  const [rowsResult, totalResult, countsResult, enginesResult, envsResult, catsResult, facetsSummaryResult] = await db.batch([
    ...list.statements(orderBy),
    list.distinct("engine"),
    list.distinct("environment"),
    list.distinct("crash_category"),
    db.prepare(
      `SELECT facet_type, facet_value, SUM(occurrence_count) AS total_count
       FROM issue_facets
       WHERE project_id = ?
       GROUP BY facet_type, facet_value
       ORDER BY total_count DESC, facet_value ASC
       LIMIT 90`,
    ).bind(scope.projectId),
  ]);

  const { items, total, counts, environments, hasMore } = summarizePage(
    list.limit, mapIssue, rowsResult, totalResult, countsResult, envsResult,
  );
  const engines = ((enginesResult?.results ?? []) as Array<{ engine: string }>)
    .map((row) => row.engine)
    .filter((value): value is EngineId => (ENGINES as readonly string[]).includes(value));

  const crashCategories = ((catsResult?.results ?? []) as Array<{ crash_category: string | null }>)
    .map((row) => row.crash_category ?? "managed_error")
    .filter((value): value is CrashCategory => (CRASH_CATEGORIES as readonly string[]).includes(value));

  const versionsSet: string[] = [];
  const osSet: string[] = [];
  const gpuSet: string[] = [];
  for (const row of (facetsSummaryResult?.results ?? []) as Array<{
    facet_type: "os" | "version" | "gpu";
    facet_value: string;
  }>) {
    if (row.facet_type === "version" && versionsSet.length < 30) versionsSet.push(row.facet_value);
    else if (row.facet_type === "os" && osSet.length < 30) osSet.push(row.facet_value);
    else if (row.facet_type === "gpu" && gpuSet.length < 30) gpuSet.push(row.facet_value);
  }

  return {
    items,
    total,
    counts,
    engines,
    environments: [...new Set(environments)],
    crashCategories: [...new Set(crashCategories)],
    versions: versionsSet,
    osList: osSet,
    gpuList: gpuSet,
    hasMore,
  };
}

function issueBreakdownStatements(db: D1Database, issueId: string) {
  return [
    issueFacetsStatement(db, issueId),
    db.prepare(
      `SELECT COALESCE(NULLIF(platform, ''), 'unknown') AS value, SUM(occurrences) AS count
       FROM error_events WHERE issue_id = ? GROUP BY value ORDER BY count DESC LIMIT 10`,
    ).bind(issueId),
  ];
}

async function readIssueBreakdowns(
  db: D1Database,
  issueId: string,
  results?: D1Result[],
) {
  const [facetRows, platformRows] = results ?? await db.batch(issueBreakdownStatements(db, issueId));
  if (!facetRows || !platformRows) throw new Error("Incomplete issue breakdown");
  const facets = mapIssueFacets(facetRows.results as IssueFacetRow[]);
  const missing: [keyof typeof facets, string][] = [];
  if (!facets.version.length) missing.push(["version", "COALESCE(NULLIF(game_version, ''), 'unknown')"] as const);
  if (!facets.os.length) missing.push(["os", "COALESCE(NULLIF(TRIM(os_name || CASE WHEN os_version <> '' THEN ' ' || os_version ELSE '' END), ''), NULLIF(platform, ''), 'unknown')"] as const);
  if (!facets.gpu.length) missing.push(["gpu", "gpu_name"] as const);
  const entries = { ...facets };
  if (missing.length) {
    const fallback = await db.batch<BreakdownEntry>(missing.map(([type, column]) => db.prepare(
      `SELECT ${column} AS value, SUM(occurrences) AS count FROM error_events
       WHERE issue_id = ?${type === "gpu" ? " AND gpu_name <> ''" : ""}
       GROUP BY value ORDER BY count DESC LIMIT 10`,
    ).bind(issueId)));
    fallback.forEach(({ results }, index) => {
      const group = missing[index];
      if (group) entries[group[0]] = results;
    });
  }
  return {
    versions: entries.version,
    platforms: platformRows.results as BreakdownEntry[],
    osBreakdown: entries.os,
    gpuBreakdown: entries.gpu,
    facets,
  };
}

async function loadFullEventFromR2(bucket: R2Bucket | undefined, key: string | null): Promise<FullEventPayload | null> {
  if (!bucket || !key) return null;
  try {
    const obj = await bucket.get(key);
    if (!obj) return null;
    return JSON.parse(await obj.text()) as FullEventPayload;
  } catch {
    return null;
  }
}

function issueEventRows(db: D1Database, scope: ProjectScope, issueId: string, limit: number, offset?: number) {
  return db.prepare(
    `SELECT ${EVENT_SELECT_COLUMNS} FROM error_events
     WHERE issue_id = ? AND project_id = ?
     ORDER BY received_at DESC, id DESC LIMIT ?${offset === undefined ? "" : " OFFSET ?"}`,
  ).bind(issueId, scope.projectId, limit, ...(offset === undefined ? [] : [offset]));
}

export async function getIssueDetail(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  eventLimit = 10,
  eventsBucket?: R2Bucket,
  options?: { includeRawEvents?: boolean },
): Promise<IssueDetail> {
  const includeRawEvents = options?.includeRawEvents !== false;
  const clampedLimit = includeRawEvents ? Math.min(Math.max(eventLimit, 1), 50) : 0;
  const nowMs = now();
  const sinceHour = Math.floor(nowMs / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
  const [issues, eventsRes, trend, dropped, ...groups] = await db.batch([
    db.prepare(
      `SELECT ${ISSUE_SELECT_COLUMNS}
       FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?`,
    ).bind(issueId, scope.circleId, scope.projectId),
    issueEventRows(db, scope, issueId, clampedLimit),
    db.prepare(
      `SELECT bucket_hour,
              occurrence_count AS occurrences,
              sampled_dropped_count AS sampled_dropped
       FROM issue_hourly_buckets
       WHERE issue_id = ? AND bucket_hour >= ?
       ORDER BY bucket_hour ASC`,
    ).bind(issueId, sinceHour),
    db.prepare(
      "SELECT COALESCE(SUM(sampled_dropped_count), 0) AS total_dropped FROM issue_hourly_buckets WHERE issue_id = ?",
    ).bind(issueId),
    ...issueBreakdownStatements(db, issueId),
  ]) as [D1Result<IssueRow>, D1Result<EventRow>, D1Result<TrendRow>, D1Result<{ total_dropped: number }>, ...D1Result[]];
  const row = issues.results[0];
  if (!row) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const breakdowns = await readIssueBreakdowns(db, issueId, groups);
  const hourlyStats = {
    hourlyTrend: buildZeroFilledHourlyTrend(nowMs, trend.results, 24),
    totalSampledDropped: Number(dropped.results[0]?.total_dropped ?? 0),
  };

  const issue = mapIssue(includeRawEvents ? row : { ...row, sample_context_json: "{}" });
  const rawEvents = includeRawEvents ? eventsRes.results : [];
  const latestFullEvent = rawEvents[0]?.r2_event_key
    ? await loadFullEventFromR2(eventsBucket, rawEvents[0].r2_event_key)
    : null;
  const events = rawEvents.map((ev, index) => mapEvent(ev, index === 0 ? latestFullEvent : undefined));
  const aiContext = formatIssueForAi(issue, events[0] ?? null, breakdowns.versions, breakdowns.platforms);

  return {
    issue,
    events,
    ...breakdowns,
    ...hourlyStats,
    aiContext,
  };
}

export async function listIssueEvents(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  limit = 20,
  offset = 0,
): Promise<{ items: ErrorEventRecord[]; hasMore: boolean }> {
  const clamped = Math.min(Math.max(limit, 1), 50);
  const [exists, events] = await db.batch([
    db.prepare("SELECT 1 FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?")
      .bind(issueId, scope.circleId, scope.projectId),
    issueEventRows(db, scope, issueId, clamped + 1, Math.max(offset, 0)),
  ]);
  if (!exists?.results.length || !events) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  const rows = events.results as EventRow[];

  return {
    items: rows.slice(0, clamped).map((ev) => mapEvent(ev)),
    hasMore: rows.length > clamped,
  };
}

export async function getEventDetail(
  db: D1Database,
  scope: ProjectScope,
  eventId: string,
  eventsBucket?: R2Bucket,
): Promise<ErrorEventRecord> {
  const row = await db.prepare(
    `SELECT ${EVENT_SELECT_COLUMNS}
     FROM error_events
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(eventId, scope.circleId, scope.projectId).first<EventRow>();
  if (!row) throw new ApiError(404, "EVENT_NOT_FOUND", "エラーイベントが見つかりません。");
  const fullEvent = await loadFullEventFromR2(eventsBucket, row.r2_event_key);
  return mapEvent(row, fullEvent);
}

export const ATTACHMENT_PREVIEW_MAX_BYTES = 64 * 1024;
const FORENSICS_ATTACHMENT_TOTAL_MAX_BYTES = 16 * 1024;
const TEXT_ATTACHMENT_EXT_RE = /\.(?:log|txt|json|xml|ini|cfg|yaml|yml|csv|md|runtime-xml)$/iu;

export function isTextPreviewableAttachment(att: Pick<EventAttachmentMeta, "filename" | "contentType" | "sanitized">): boolean {
  if (att.sanitized) return true;
  const ct = (att.contentType || "").toLowerCase();
  if (ct.startsWith("text/") || ct === "application/json" || ct === "application/xml") return true;
  return TEXT_ATTACHMENT_EXT_RE.test(att.filename);
}

async function readHeadBytes(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: out, truncated };
}

async function readAttachment(
  env: StoreEnv, scope: ProjectScope, eventId: string, filename: string, mode: "preview" | "download",
) {
  const row = await env.DB.prepare(
    "SELECT attachments_json FROM error_events WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(eventId, scope.circleId, scope.projectId).first<{ attachments_json: string | null }>();
  if (!row) throw new ApiError(404, "EVENT_NOT_FOUND", "エラーイベントが見つかりません。");

  const attachments = parseJsonSafe<EventAttachmentMeta[]>(row.attachments_json, []);
  const target = attachments.find((att) => att.filename === filename);
  if (!target) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
  if (mode === "preview" && !isTextPreviewableAttachment(target)) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "テキスト形式の添付ファイルのみプレビューできます。バイナリファイルはダウンロードしてください。");
  }
  if (!env.CLIP_EVENTS) throw new ApiError(503, "ATTACHMENT_STORAGE_UNAVAILABLE", "添付ストレージが利用できません。");

  const obj = await env.CLIP_EVENTS.get(target.r2Key);
  if (!obj) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "添付ファイルが見つかりません。");
  return { target, obj };
}

export async function getEventAttachmentPreview(
  env: StoreEnv,
  scope: ProjectScope,
  eventId: string,
  filename: string,
  maxBytes = ATTACHMENT_PREVIEW_MAX_BYTES,
): Promise<AttachmentPreviewResult> {
  const { target, obj } = await readAttachment(env, scope, eventId, filename, "preview");

  const clampedMax = Math.min(Math.max(maxBytes, 1024), ATTACHMENT_PREVIEW_MAX_BYTES);
  const { bytes, truncated } = await readHeadBytes(obj.body as ReadableStream<Uint8Array>, clampedMax);
  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const scrubbed = scrubPiiText(rawText).replace(/\u0000/gu, "");
  return {
    filename: target.filename,
    size: Number(target.sizeBytes),
    truncated: truncated || Number(target.sizeBytes) > clampedMax,
    content: scrubbed,
  };
}

export async function getCrashForensics(
  env: StoreEnv,
  scope: ProjectScope,
  input: { issueId: string; eventId?: string },
) {
  const detail = await getIssueDetail(env.DB, scope, input.issueId, 10, env.CLIP_EVENTS);
  let targetEvent: ErrorEventRecord | null = detail.events[0] ?? null;
  if (input.eventId) {
    const fetched = await getEventDetail(env.DB, scope, input.eventId, env.CLIP_EVENTS);
    if (fetched.issueId !== input.issueId) {
      throw new ApiError(404, "EVENT_NOT_FOUND", "指定されたイベントはこのエラーに属していません。");
    }
    targetEvent = fetched;
  }

  const attachmentExcerpts: AttachmentPreviewResult[] = [];
  if (targetEvent && targetEvent.attachments.length > 0 && env.CLIP_EVENTS) {
    let remainingBudget = FORENSICS_ATTACHMENT_TOTAL_MAX_BYTES;
    for (const att of targetEvent.attachments) {
      if (attachmentExcerpts.length >= 5 || remainingBudget < 1024) break;
      if (!isTextPreviewableAttachment(att)) continue;
      try {
        const preview = await getEventAttachmentPreview(env, scope, targetEvent.id, att.filename, remainingBudget);
        attachmentExcerpts.push(preview);
        remainingBudget -= Math.min(remainingBudget, new TextEncoder().encode(preview.content).byteLength);
      } catch {
      }
    }
  }

  const fullEvent = targetEvent?.fullEvent ?? null;
  const tags = targetEvent?.tags ?? fullEvent?.tags ?? {};
  const customContexts = targetEvent?.customContexts ?? {};
  const threads = fullEvent?.threads ?? [];
  const crashedThread = threads.find((t) => t.crashed) ?? threads[0] ?? null;
  const modules = (fullEvent?.modules && fullEvent.modules.length > 0)
    ? fullEvent.modules
    : (fullEvent?.debugMeta?.images ?? []).map((img) => ({
        debugId: typeof img.debug_id === "string" ? img.debug_id : "",
        debugFile: typeof img.debug_file === "string" ? img.debug_file : "",
        codeFile: typeof img.code_file === "string" ? img.code_file : "",
        arch: typeof img.arch === "string" ? img.arch : "",
        imageAddr: typeof img.image_addr === "string" ? img.image_addr : "",
        imageSize: typeof img.image_size === "number" ? img.image_size : 0,
        debugStatus: "",
      }));

  const excerptByName = new Map(attachmentExcerpts.map((ex) => [ex.filename, ex]));
  const attachments = (targetEvent?.attachments ?? []).map((att) => {
    const previewable = isTextPreviewableAttachment(att);
    const ex = excerptByName.get(att.filename) ?? null;
    return {
      filename: att.filename,
      contentType: att.contentType,
      size: att.sizeBytes,
      previewable,
      truncated: ex ? ex.truncated : false,
      textExcerpt: ex ? ex.content : null,
    };
  });

  const mdLines: string[] = [
    `# Clip Crash Forensics: ${detail.issue.plainTitle || detail.issue.title}`,
    "",
    UNTRUSTED_CLIENT_DATA_NOTE,
    "",
    `- **Issue ID**: \`${detail.issue.id}\``,
    `- **Status**: ${detail.issue.status}${detail.issue.regressedAt ? " (REGRESSED)" : ""}`,
    `- **Engine / Category**: ${detail.issue.engine} / ${detail.issue.crashCategory}`,
    `- **Symbolication**: ${detail.issue.symbolicationStatus}`,
    `- **Occurrences**: ${detail.issue.occurrenceCount} (affected users: ${detail.issue.affectedUsersCount}, spike sampled dropped: ${detail.totalSampledDropped})`,
    `- **Error**: \`${detail.issue.errorName}: ${detail.issue.message}\``,
  ];
  if (detail.issue.culprit) mdLines.push(`- **Culprit**: \`${detail.issue.culprit}\``);
  if (detail.issue.missingDebugIds.length > 0) {
    mdLines.push(`- **Missing Debug IDs**: ${detail.issue.missingDebugIds.map((id) => `\`${id}\``).join(", ")}`);
  }
  for (const [label, entries] of [["OS", detail.osBreakdown], ["GPU", detail.gpuBreakdown]] as const) {
    if (entries.length) mdLines.push(`- **${label} Breakdown**: ${entries.slice(0, 5).map(b => `${b.value} (${b.count})`).join(", ")}`);
  }
  if (crashedThread) {
    mdLines.push("", `## Crashed Thread (${crashedThread.name || crashedThread.id || "main"})`);
    if (crashedThread.registers && Object.keys(crashedThread.registers).length > 0) {
      mdLines.push(
        `Registers: ${Object.entries(crashedThread.registers).slice(0, 12).map(([k, v]) => `\`${k}=${v}\``).join(" ")}`,
      );
    }
    if (crashedThread.frames.length > 0) {
      const threadText = crashedThread.frames.slice(0, 20).map((f) => f.raw).join("\n");
      const fence = markdownCodeFence(threadText);
      mdLines.push(fence, threadText, fence);
    }
  } else if (targetEvent?.stack) {
    const stackExcerpt = targetEvent.stack.slice(0, 4000);
    const fence = markdownCodeFence(stackExcerpt);
    mdLines.push("", "## Stack Trace", fence, stackExcerpt, fence);
  }
  if (modules.length > 0) {
    mdLines.push(
      "",
      `## Loaded Modules (${modules.length})`,
      ...modules.slice(0, 20).map((m) => `- \`${m.codeFile || m.debugFile || "unknown"}\` (${m.debugId || "—"}) [${m.debugStatus || "—"}]`),
    );
  }
  if (targetEvent && targetEvent.breadcrumbs.length > 0) {
    mdLines.push(
      "",
      "## Recent Breadcrumbs",
      ...targetEvent.breadcrumbs.slice(-15).map((b) => `- [${b.category}] ${b.message}`),
    );
  }
  for (const [label, value] of [["Tags", tags], ["Custom Contexts", customContexts]] as const) {
    if (!Object.keys(value).length) continue;
    const json = JSON.stringify(value, null, 2);
    const fence = markdownCodeFence(json);
    mdLines.push("", `## ${label}`, `${fence}json`, json, fence);
  }
  if (attachmentExcerpts.length > 0) {
    mdLines.push("", "## Text Attachment Excerpts");
    for (const ex of attachmentExcerpts) {
      const excerpt = ex.content.slice(0, 4000);
      const fence = markdownCodeFence(excerpt);
      mdLines.push(`### ${ex.filename} (${ex.size} B${ex.truncated ? ", truncated" : ""})`, fence, excerpt, fence);
    }
  }

  return {
    issue: detail.issue,
    event: targetEvent,
    tags,
    customContexts,
    crashedThread,
    threads,
    modules,
    missingDebugIds: detail.issue.missingDebugIds,
    versions: detail.versions,
    platforms: detail.platforms,
    osBreakdown: detail.osBreakdown,
    gpuBreakdown: detail.gpuBreakdown,
    facets: detail.facets,
    hourlyTrend: detail.hourlyTrend,
    totalSampledDropped: detail.totalSampledDropped,
    breadcrumbs: fullEvent?.breadcrumbs ?? targetEvent?.breadcrumbs ?? [],
    attachments,
    attachmentExcerpts,
    markdown: mdLines.join("\n"),
  };
}

export async function getEventAttachment(
  env: StoreEnv,
  scope: ProjectScope,
  eventId: string,
  filename: string,
): Promise<{ body: ReadableStream | ArrayBuffer; contentType: string; filename: string; sanitized: boolean }> {
  const { target, obj } = await readAttachment(env, scope, eventId, filename, "download");
  return {
    body: obj.body,
    contentType: sanitizeMimeContentType(target.contentType),
    filename: target.filename,
    sanitized: Boolean(target.sanitized),
  };
}

async function scopedIssues(db: D1Database, scope: ProjectScope, issueIds: readonly string[]) {
  const ids = [...new Set(issueIds)];
  if (!ids.length || ids.length > 50) throw new ApiError(422, "VALIDATION_ERROR", "1〜50件のエラーを選択してください。");

  const { results } = await db.prepare(
    `SELECT ${ISSUE_SELECT_COLUMNS} FROM error_issues
     WHERE circle_id = ? AND project_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
  ).bind(scope.circleId, scope.projectId, ...ids).all<IssueRow>();
  const rows = new Map(results.map(row => [row.id, row]));
  return ids.flatMap(id => rows.get(id) ?? []);
}

export async function getIssuesByIds(db: D1Database, scope: ProjectScope, issueIds: readonly string[]) {
  return (await scopedIssues(db, scope, issueIds)).map(mapIssue);
}

function issueUpdateStatement(
  db: D1Database,
  scope: ProjectScope,
  existing: IssueRow,
  patch: { status?: IssueStatus; note?: string },
  at: number,
) {
  const nextNote = patch.note !== undefined ? patch.note.slice(0, 4000) : null;
  if (patch.status === undefined) {
    return db.prepare(
      `UPDATE error_issues SET note = COALESCE(?, note), updated_at = ?
       WHERE id = ? AND circle_id = ? AND project_id = ?`,
    ).bind(nextNote, at, existing.id, scope.circleId, scope.projectId);
  }
  const nextStatus = patch.status;
  const nextResolvedAt = nextStatus === "resolved"
    ? (existing.status === "resolved" ? existing.resolved_at ?? at : at)
    : null;
  const nextResolvedInRelease = nextStatus === "resolved"
    ? (existing.latest_version.trim() || existing.resolved_in_release || null)
    : (nextStatus === "ignored" ? null : existing.resolved_in_release);
  const nextRegressedAt = nextStatus === "open" ? existing.regressed_at : null;

  return db.prepare(
    `UPDATE error_issues
     SET status = ?, resolved_at = ?, resolved_in_release = ?, regressed_at = ?, note = COALESCE(?, note), updated_at = ?
     WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(
    nextStatus,
    nextResolvedAt,
    nextResolvedInRelease,
    nextRegressedAt,
    nextNote,
    at,
    existing.id,
    scope.circleId,
    scope.projectId,
  );
}

export async function mergeIssues(
  db: D1Database,
  scope: ProjectScope,
  { targetIssueId, sourceIssueIds }: { targetIssueId: string; sourceIssueIds: readonly string[] },
): Promise<{ targetIssue: IssueSummary; mergedIds: string[] }> {
  const mergedIds = [...new Set(sourceIssueIds)].filter(id => id !== targetIssueId);
  if (!mergedIds.length || mergedIds.length > 49) {
    throw new ApiError(422, "VALIDATION_ERROR", "統合先以外のエラーを1〜49件選択してください。");
  }

  const { projectId, circleId } = scope;
  const ids = [targetIssueId, ...mergedIds];
  const allIds = JSON.stringify(ids);
  const sources = JSON.stringify(mergedIds);
  const { results } = await db.prepare(
    `SELECT id, status, note, first_seen_at, last_seen_at, first_version, latest_version,
            occurrence_count, event_count, affected_users_count, updated_at
     FROM error_issues WHERE circle_id = ? AND project_id = ? AND id IN (SELECT value FROM json_each(?))`,
  ).bind(circleId, projectId, allIds).all<Pick<IssueRow,
    "id" | "status" | "note" | "first_seen_at" | "last_seen_at" | "first_version" | "latest_version" |
    "occurrence_count" | "event_count" | "affected_users_count"
  > & { updated_at: number }>();
  const byId = new Map(results.map(row => [row.id, row]));
  const rows = ids.map(id => {
    const row = byId.get(id);
    if (!row) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
    return row;
  });

  const [facets, overflow] = await Promise.all([
    db.prepare(
      `SELECT issue_id, facet_type, facet_value, occurrence_count, last_seen_at
       FROM issue_facets WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))`,
    ).bind(projectId, sources).all<IssueFacetRow & { issue_id: string }>(),
    db.prepare(
      `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))
       ORDER BY received_at DESC, id DESC LIMIT -1 OFFSET ?`,
    ).bind(projectId, allIds, MAX_EVENTS_PER_ISSUE).all<EventDeletionRow & { id: string }>(),
  ]);

  const at = now();
  const first = [...rows].sort((a, b) => a.first_seen_at - b.first_seen_at);
  const latest = [...rows].sort((a, b) => b.last_seen_at - a.last_seen_at);
  const status = rows.some(row => row.status === "open") ? "open" : rows[0]!.status;
  const note = [...new Set(rows.map(row => row.note.trim()).filter(Boolean))].join("\n\n").slice(0, 4000);
  const sum = (key: "occurrence_count" | "event_count" | "affected_users_count") =>
    rows.reduce((total, row) => total + row[key], 0);

  // Resolve both ends at their read revisions. A missing revision violates the alias NOT NULL
  // constraint and rolls back the batch instead of overwriting a concurrent ingest or merge.
  const revisions = JSON.stringify(rows.slice(1).map(row => ({ id: row.id, at: row.updated_at })));
  const statements = [
    db.prepare(
      `UPDATE issue_fingerprint_aliases SET target_issue_id = ?
       WHERE project_id = ? AND target_issue_id IN (SELECT value FROM json_each(?))`,
    ).bind(targetIssueId, projectId, sources),
    db.prepare(
      `INSERT OR REPLACE INTO issue_fingerprint_aliases(project_id, fingerprint, target_issue_id, created_at)
       SELECT ?, source.fingerprint, target.id, ?
       FROM json_each(?) requested
       LEFT JOIN error_issues source ON source.id = json_extract(requested.value, '$.id')
         AND source.updated_at = json_extract(requested.value, '$.at') AND source.circle_id = ? AND source.project_id = ?
       LEFT JOIN error_issues target ON target.id = ? AND target.updated_at = ? AND target.circle_id = ? AND target.project_id = ?`,
    ).bind(projectId, at, revisions, circleId, projectId, targetIssueId, rows[0]!.updated_at, circleId, projectId),
    db.prepare(
      `DELETE FROM issue_fingerprint_aliases WHERE project_id = ? AND fingerprint = (SELECT fingerprint FROM error_issues WHERE id = ?)`,
    ).bind(projectId, targetIssueId),
    db.prepare(
      `INSERT INTO error_issue_reporters(issue_id, reporter_hash, first_seen_at, last_seen_at)
       SELECT ?, reporter_hash, first_seen_at, last_seen_at FROM error_issue_reporters
       WHERE issue_id IN (SELECT value FROM json_each(?))
       ON CONFLICT(issue_id, reporter_hash) DO UPDATE SET
         first_seen_at = MIN(first_seen_at, excluded.first_seen_at),
         last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
    ).bind(targetIssueId, sources),
    db.prepare(
      `UPDATE error_issues SET occurrence_count = ?, event_count = ?,
         affected_users_count = COALESCE(NULLIF((SELECT COUNT(*) FROM error_issue_reporters WHERE issue_id = ?), 0), ?),
         first_seen_at = ?, first_version = ?, last_seen_at = ?, latest_version = ?,
         status = CASE WHEN status = 'ignored' THEN status ELSE ? END,
         resolved_at = CASE WHEN status = 'ignored' THEN resolved_at WHEN ? = 'open' THEN NULL ELSE resolved_at END,
         regressed_at = CASE WHEN status = 'resolved' AND ? = 'open' THEN ? ELSE regressed_at END,
         note = ?, updated_at = ?
       WHERE id = ? AND project_id = ? AND circle_id = ?`,
    ).bind(
      sum("occurrence_count"), sum("event_count"), targetIssueId, sum("affected_users_count"),
      first[0]!.first_seen_at, first.find(row => row.first_version.trim())?.first_version ?? "",
      latest[0]!.last_seen_at, latest.find(row => row.latest_version.trim())?.latest_version ?? "",
      status, status, status, at, note, at, targetIssueId, projectId, circleId,
    ),
    db.prepare(
      `INSERT INTO issue_hourly_buckets(project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
       SELECT project_id, ?, bucket_hour, occurrence_count, sampled_dropped_count FROM issue_hourly_buckets
       WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))
       ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
         occurrence_count = occurrence_count + excluded.occurrence_count,
         sampled_dropped_count = sampled_dropped_count + excluded.sampled_dropped_count`,
    ).bind(targetIssueId, projectId, sources),
    ...mergedIds.flatMap(sourceIssueId => buildMergeIssueFacetStatements(db, {
      projectId, sourceIssueId, targetIssueId,
      sourceFacets: facets.results.filter(row => row.issue_id === sourceIssueId),
    })),
    db.prepare(
      `UPDATE error_events SET issue_id = ? WHERE project_id = ? AND issue_id IN (SELECT value FROM json_each(?))`,
    ).bind(targetIssueId, projectId, sources),
    ...enqueueR2DeletionStatements(db, collectEventR2DeletionEntries(overflow.results), at),
    db.prepare("DELETE FROM error_events WHERE issue_id = ? AND id IN (SELECT value FROM json_each(?))")
      .bind(targetIssueId, JSON.stringify(overflow.results.map(row => row.id))),
    db.prepare("DELETE FROM error_issue_reporters WHERE issue_id IN (SELECT value FROM json_each(?))").bind(sources),
    db.prepare("DELETE FROM issue_hourly_buckets WHERE issue_id IN (SELECT value FROM json_each(?))").bind(sources),
    db.prepare("DELETE FROM error_issues WHERE circle_id = ? AND project_id = ? AND id IN (SELECT value FROM json_each(?))")
      .bind(circleId, projectId, sources),
    db.prepare(`SELECT ${ISSUE_SELECT_COLUMNS} FROM error_issues WHERE id = ? AND project_id = ? AND circle_id = ?`)
      .bind(targetIssueId, projectId, circleId),
  ];
  const batch = await db.batch<IssueRow>(statements).catch((error: unknown) => {
    if (error instanceof Error && /NOT NULL constraint failed: issue_fingerprint_aliases\.(?:fingerprint|target_issue_id)\b/u.test(error.message)) {
      throw new ApiError(409, "CONFLICT", "別の更新と競合しました。画面を再読み込みしてもう一度お試しください。");
    }
    throw error;
  });
  const updated = batch.at(-1)?.results[0];
  if (!updated) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  return { targetIssue: mapIssue(updated), mergedIds };
}

export async function bulkUpdateIssues(
  db: D1Database,
  scope: ProjectScope,
  issueIds: readonly string[],
  patch: { status: IssueStatus },
) {
  const rows = await scopedIssues(db, scope, issueIds);
  const at = now();
  const results = rows.length ? await db.batch(rows.map(row => issueUpdateStatement(db, scope, row, patch, at))) : [];
  const updatedIds = rows.filter((_, index) => results[index]?.meta.changes).map(row => row.id);
  return { updatedIds, status: patch.status };
}

export async function updateIssue(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
  patch: { status?: IssueStatus; note?: string },
): Promise<IssueSummary> {
  const [existing] = await scopedIssues(db, scope, [issueId]);
  if (!existing) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  await issueUpdateStatement(db, scope, existing, patch, now()).run();
  const [updated] = await getIssuesByIds(db, scope, [issueId]);
  if (!updated) throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  return updated;
}

export async function deleteIssue(
  db: D1Database,
  scope: ProjectScope,
  issueId: string,
): Promise<{ deleted: true; issueId: string }> {
  const existing = await db.prepare(
    "SELECT id FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?",
  ).bind(issueId, scope.circleId, scope.projectId).first<{ id: string }>();
  if (!existing) {
    throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  }

  const eventRows = (await db.prepare(
    `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
     FROM error_events WHERE issue_id = ? AND project_id = ?`,
  ).bind(issueId, scope.projectId).all<EventDeletionRow>()).results;

  const stmts: D1PreparedStatement[] = [
    ...enqueueR2DeletionStatements(db, collectEventR2DeletionEntries(eventRows), now()),
    db.prepare("DELETE FROM issue_fingerprint_aliases WHERE target_issue_id = ? AND project_id = ?").bind(issueId, scope.projectId),
    db.prepare("DELETE FROM issue_facets WHERE issue_id = ? AND project_id = ?").bind(issueId, scope.projectId),
    db.prepare("DELETE FROM error_issue_reporters WHERE issue_id = ?").bind(issueId),
    db.prepare("DELETE FROM issue_hourly_buckets WHERE issue_id = ?").bind(issueId),
    db.prepare("DELETE FROM error_events WHERE issue_id = ? AND project_id = ?").bind(issueId, scope.projectId),
    db.prepare(
      "DELETE FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?",
    ).bind(issueId, scope.circleId, scope.projectId),
  ];
  await db.batch(stmts);
  return { deleted: true, issueId };
}

export async function exportIssuesForAi(
  db: D1Database,
  scope: ProjectScope,
  projectName: string,
  options: { status?: IssueStatus | "all"; engine?: EngineId; limit?: number; format?: "markdown" | "json" } = {},
): Promise<{ format: "markdown" | "json"; count: number; markdown?: string; issues: AiIssueContext[] }> {
  const format = options.format ?? "markdown";
  const listed = await listIssues(db, scope, {
    status: options.status ?? "open",
    engine: options.engine,
    sort: "occurrences",
    limit: Math.min(Math.max(options.limit ?? 20, 1), 50),
    offset: 0,
  });

  return buildIssuesReport(db, scope.projectId, projectName, listed.items, format);
}

export async function buildIssuesReport(
  db: D1Database,
  projectId: string,
  projectName: string,
  items: readonly IssueSummary[],
  format: "markdown" | "json",
): ReturnType<typeof exportIssuesForAi> {
  const contexts: AiIssueContext[] = [];
  for (const issue of items) {
    const [latestRes, breakdowns] = await Promise.all([
      db.prepare(
        `SELECT ${EVENT_SELECT_COLUMNS}
         FROM error_events WHERE issue_id = ? ORDER BY received_at DESC, id DESC LIMIT 1`,
      ).bind(issue.id).first<EventRow>(),
      readIssueBreakdowns(db, issue.id),
    ]);
    contexts.push(formatIssueForAi(issue, latestRes ? mapEvent(latestRes) : null, breakdowns.versions, breakdowns.platforms));
  }

  if (format === "json") {
    return { format: "json", count: contexts.length, issues: contexts };
  }
  return {
    format: "markdown",
    count: contexts.length,
    markdown: formatIssuesReportForAi(projectName, projectId, contexts),
    issues: contexts,
  };
}
