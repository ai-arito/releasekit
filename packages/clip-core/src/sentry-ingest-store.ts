import {
  HOUR_MS,
  INLINE_JSON_MAX_BYTES,
  REPORTER_HASH_CONTEXT,
  TOKEN_PREFIX,
  collectEventR2DeletionEntries,
  parseJsonSafe,
  recordMetric,
  type EventDeletionRow,
  type IngestEnv,
  type ProjectScope,
  type StoreEnv,
  type WaitUntilFn,
} from "./sentry-store-shared";
import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_TOTAL_MAX_BYTES,
  EVENT_ITEM_MAX_BYTES,
  MAX_EVENTS_PER_ENVELOPE,
  MAX_EVENT_METADATA_JSON_BYTES,
  MINIDUMP_MAX_BYTES,
  UNREAL_REPORT_MAX_BYTES,
  isMinidumpBytes,
  normalizeSentryEventPayload,
  normalizeSentryExternalId,
  normalizeSentryFeedbackPayload,
  parseSentryEnvelope,
  parseSentrySessionItem,
  parseSentrySessionsAggregateItem,
  parseUnrealCrashReport,
  sanitizeAttachmentFilename,
  sanitizeMimeContentType,
  scrubAttachmentPayload,
  serializeBoundedJsonRecord,
  type NormalizedSentryEvent,
  type NormalizedSentryFeedback,
  type ParsedSentryEnvelope,
  type SessionReleaseDelta,
} from "./sentry-envelope";
import { hmacSha256, now, sha256Hex } from "./crypto";
import { buildUpsertIssueFacetStatements, extractEventFacets } from "./issue-facets";
import {
  authenticatedSettings,
  ensureProjectSettings,
  lookupToken,
  resolveProjectSourceMap,
  type IngestSettings,
} from "./sentry-project-store";
import {
  MAX_EVENTS_PER_ISSUE,
  SPIKE_THRESHOLD_DEFAULT,
  buildCulprit,
  buildFingerprintInputV3,
  buildIssueTitle,
  buildPlainIssuePresentation,
  classifyCrashCategory,
  parseStackFrames,
  sanitizeBreadcrumbs,
  sanitizeEngineContext,
  scrubPiiText,
  type EngineId,
  type EventAttachmentMeta,
  type FullEventPayload,
  type IngestEventInput,
  type IssueStatus,
  type StackFrame,
  type SymbolicationStatus,
} from "./clip-sentry";
import { symbolicateJsFrames } from "./sourcemap";
import { fingerprintOwnerCondition } from "./issue-fingerprint";
import {
  DEFAULT_DAILY_FEEDBACK_LIMIT,
  DEFAULT_DAILY_QUEUE_LIMIT,
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_DAILY_STORED_EVENT_LIMIT,
  DEFAULT_MAX_EVENTS_BYTES,
  DEFAULT_MAX_RAW_BYTES,
  DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT,
  DEFAULT_PROJECT_DAILY_QUEUE_LIMIT,
  acquireIsolateLease,
  enqueueR2DeletionStatements,
  isD1StorageThrottled,
  parsePositiveIntEnv,
  releaseExactBudget,
  releaseR2Bytes,
  reserveExactBudget,
  reserveR2Bytes,
} from "./budget-governor";
import { ApiError } from "./http";
import { symbolicateEventWithContainer } from "./symbolicator";
import { enrichIssueWithWorkersAi } from "./ai-explain";
import { recordReleaseSessionDelta } from "./sentry-release-store";
import { type ClipEnv, type IngestQueueMessage } from "./types";

const MINUTE_MS = 60_000;

export type IngestResult = Readonly<{
  issueId: string;
  eventId: string;
  externalId: string;
  acceptance: "stored" | "updated" | "duplicate" | "sampled_out";
}>;

async function storeNormalizedEvent(
  env: IngestEnv,
  scope: ProjectScope,
  event: NormalizedSentryEvent,
  options: {
    receivedAt?: number;
    minidumpBytes?: Uint8Array | null;
    attachments?: Array<{ filename: string; contentType: string; bytes: Uint8Array; sanitized: boolean }>;
    waitUntil?: WaitUntilFn;
  } = {},
): Promise<IngestResult> {
  const receivedAt = options.receivedAt ?? now();
  const occurredAt = event.occurredAt || receivedAt;
  const eventFacets = extractEventFacets(event);
  const upsertFacets = (issueId: string, occurrences = event.occurrences) =>
    buildUpsertIssueFacetStatements(env.DB, {
      projectId: scope.projectId, issueId, facets: eventFacets, occurrences, occurredAt,
    });

  const settingsRow = authenticatedSettings.get(scope) ?? await env.DB.prepare(
    "SELECT retain_raw_minidump, ai_explain_enabled, spike_threshold_per_min, last_symbol_uploaded_at FROM project_settings WHERE project_id = ?",
  ).bind(scope.projectId).first<IngestSettings>();
  const uploadedAt = settingsRow?.last_symbol_uploaded_at ?? null;
  let frames: StackFrame[] = [...event.frames];
  let stack = event.stack;
  let symbolicationStatus: SymbolicationStatus = event.symbolicationStatus;
  if (env.CLIP_SYMBOLS && uploadedAt !== 0 && frames.some((f) => /\.(?:m?js|cjs)$/iu.test(f.file.split("?", 1)[0] ?? ""))) {
    const sym = await symbolicateJsFrames(
      frames,
      (lookup) => resolveProjectSourceMap(env, scope.projectId, event.gameVersion, uploadedAt, lookup),
      event.debugIdByFilename,
    );
    if (sym.symbolizedCount > 0) {
      frames = sym.frames;
      stack = `${event.errorName}: ${event.message}\n${frames.map((f) => `    at ${f.fn || "<anonymous>"} (${f.file}${f.line !== null ? `:${f.line}${f.col !== null ? `:${f.col}` : ""}` : ""})`).join("\n")}`.slice(0, 16000);
      symbolicationStatus = "symbolized";
    }
  }

  const culprit = buildCulprit(event.engine, frames, event.context);
  const title = buildIssueTitle(event.errorName, event.message);
  const sample = { engine: event.engine, errorName: event.errorName, message: event.message, context: event.context, frames };
  const plain = buildPlainIssuePresentation(sample);

  const eventId = crypto.randomUUID();
  const hasIncomingMinidump = event.hasMinidump || Boolean(options.minidumpBytes && options.minidumpBytes.byteLength > 0);
  // Isolate pending minidumps with an event-unique placeholder fingerprint so they never
  // temporarily match or mutate existing open/resolved/ignored issues prior to symbolication.
  const fingerprint = hasIncomingMinidump && symbolicationStatus === "pending"
    ? await sha256Hex(`pending-minidump:${eventId}`)
    : await sha256Hex(buildFingerprintInputV3({
        ...sample,
        crashCategory: event.crashCategory,
        customFingerprint: event.customFingerprint,
      }));

  const reporterRaw = event.reporterId ?? `anon:${event.externalId}`;
  const reporterHash = await hmacSha256(
    `${scope.projectId}:${reporterRaw}`,
    env.TOKEN_ENCRYPTION_KEY,
    REPORTER_HASH_CONTEXT,
  );

  const windowMinute = Math.floor(receivedAt / MINUTE_MS);
  const bucketHour = Math.floor(occurredAt / HOUR_MS) * HOUR_MS;
  const findIssue = env.DB.prepare(
    `SELECT id, status, resolved_at, resolved_in_release, latest_version,
            symbolication_status, updated_at, occurrence_count, ai_summary_source
     FROM error_issues i WHERE ${fingerprintOwnerCondition}`,
  ).bind(scope.projectId, fingerprint);
  type IssueLookup = {
    id: string;
    status: IssueStatus;
    resolved_at: number | null;
    resolved_in_release: string | null;
    latest_version: string;
    symbolication_status: SymbolicationStatus | null;
    updated_at: number;
    occurrence_count: number;
    ai_summary_source: string | null;
  };
  function regression(issue: IssueLookup) {
    const isResolved = issue.status === "resolved";
    const afterResolve = issue.resolved_at === null || receivedAt >= issue.resolved_at;
    const differentRelease = !issue.resolved_in_release
      || !event.gameVersion
      || issue.resolved_in_release !== event.gameVersion;
    const regressed = isResolved && afterResolve && differentRelease;
    const nextStatus: IssueStatus = regressed ? "open" : issue.status;
    return { nextStatus, regressed };
  }
  type ExistingEvent = {
    id: string;
    issue_id: string;
    external_revision: number;
    occurrences: number;
  };
  const [events, issues, spikes] = await env.DB.batch<ExistingEvent | IssueLookup | { hit_count: number }>([
    env.DB.prepare(
      `SELECT id, issue_id, external_revision, occurrences
       FROM error_events WHERE project_id = ? AND external_id = ?`,
    ).bind(scope.projectId, event.externalId),
    findIssue,
    env.DB.prepare(
      `INSERT INTO issue_spike_windows (project_id, fingerprint, window_minute, hit_count)
       SELECT ?1, ?2, ?3, 1 WHERE NOT EXISTS (
         SELECT 1 FROM error_events WHERE project_id = ?1 AND external_id = ?4
       )
       ON CONFLICT(project_id, fingerprint, window_minute)
       DO UPDATE SET hit_count = hit_count + 1
       RETURNING hit_count`,
    ).bind(scope.projectId, fingerprint, windowMinute, event.externalId),
  ]);
  const existingEvent = events?.results[0];
  const existingIssueLookup = issues?.results[0];
  const spikeRow = spikes?.results[0];
  if (existingEvent && "issue_id" in existingEvent) {
    if (event.externalRevision <= existingEvent.external_revision) {
      return { issueId: existingEvent.issue_id, eventId: existingEvent.id, externalId: event.externalId, acceptance: "duplicate" };
    }
    const delta = Math.max(0, event.occurrences - existingEvent.occurrences);
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE error_events
         SET external_revision = ?, occurrences = ?, received_at = ?
         WHERE id = ? AND external_revision < ?`,
      ).bind(event.externalRevision, event.occurrences, receivedAt, existingEvent.id, event.externalRevision),
      env.DB.prepare(
        `UPDATE error_issues
         SET occurrence_count = occurrence_count + ?,
             last_seen_at = MAX(last_seen_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).bind(delta, occurredAt, receivedAt, existingEvent.issue_id),
      ...(delta > 0 ? upsertFacets(existingEvent.issue_id, delta) : []),
    ]);
    return { issueId: existingEvent.issue_id, eventId: existingEvent.id, externalId: event.externalId, acceptance: "updated" };
  }

  if (existingIssueLookup && !("status" in existingIssueLookup)) throw new Error("Invalid issue lookup");
  if (!spikeRow || !("hit_count" in spikeRow)) throw new Error("Missing spike count");
  const retainRawMinidump = (settingsRow?.retain_raw_minidump ?? 0) === 1;
  const aiExplainEnabled = (settingsRow?.ai_explain_enabled ?? 1) === 1;
  const spikeThreshold = Number(settingsRow?.spike_threshold_per_min ?? SPIKE_THRESHOLD_DEFAULT);
  const lastSymbolUploadedAt = Number(settingsRow?.last_symbol_uploaded_at ?? 0);
  const hitCount = spikeRow.hit_count;

  const countNewReporter = `affected_users_count + (NOT EXISTS (
    SELECT 1 FROM error_issue_reporters WHERE issue_id = error_issues.id AND reporter_hash = ?
  ))`;
  const insertReporter = (issueId: string) => env.DB.prepare(
    `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?)`,
  ).bind(issueId, reporterHash, occurredAt, occurredAt);
  const ingestStatus = `status = CASE WHEN status = 'ignored' THEN status ELSE ? END,
           resolved_at = CASE WHEN status = 'ignored' THEN resolved_at WHEN ? = 'open' THEN NULL ELSE resolved_at END,
           regressed_at = CASE WHEN status = 'ignored' THEN regressed_at WHEN ? = 1 THEN ? ELSE regressed_at END`;
  const isSpikeSampledOut = hitCount > spikeThreshold && hitCount % 100 !== 0;
  if (isSpikeSampledOut && existingIssueLookup) {
    const { nextStatus, regressed } = regression(existingIssueLookup);

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE error_issues
         SET ${ingestStatus},
             occurrence_count = occurrence_count + ?,
             affected_users_count = ${countNewReporter},
             latest_version = CASE WHEN ? <> '' THEN ? ELSE latest_version END,
             last_seen_at = MAX(last_seen_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).bind(
        nextStatus,
        nextStatus,
        regressed ? 1 : 0,
        regressed ? receivedAt : null,
        event.occurrences,
        reporterHash,
        event.gameVersion,
        event.gameVersion,
        occurredAt,
        receivedAt,
        existingIssueLookup.id,
      ),
      insertReporter(existingIssueLookup.id),
      env.DB.prepare(
        `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
           occurrence_count = occurrence_count + excluded.occurrence_count,
           sampled_dropped_count = sampled_dropped_count + excluded.sampled_dropped_count`,
      ).bind(scope.projectId, existingIssueLookup.id, bucketHour, event.occurrences, event.occurrences),
      ...upsertFacets(existingIssueLookup.id),
    ]);

    return {
      issueId: existingIssueLookup.id,
      eventId: "",
      externalId: event.externalId,
      acceptance: "sampled_out",
    };
  }

  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);
  const maxEventsBytes = parsePositiveIntEnv(env.CLIP_MAX_EVENTS_BYTES, DEFAULT_MAX_EVENTS_BYTES);
  const maxRawBytes = parsePositiveIntEnv(env.CLIP_MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);

  async function putObject(
    bucket: "events" | "ingest_raw", storage: R2Bucket, key: string,
    body: string | Uint8Array, contentType: string, filename?: string,
  ) {
    const allowed = await acquireIsolateLease(env.DB, { metric: "r2_puts", limit: r2PutLimit, blockSize: 100 });
    if (!allowed) return null;
    const size = typeof body === "string" ? new TextEncoder().encode(body).byteLength : body.byteLength;
    const limit = bucket === "events" ? maxEventsBytes : maxRawBytes;
    if (!await reserveR2Bytes(env.DB, bucket, size, limit)) return null;
    try {
      await storage.put(key, body, {
        httpMetadata: { contentType },
        customMetadata: { projectId: scope.projectId, eventId, ...(filename === undefined ? {} : { filename }) },
      });
      return size;
    } catch (error) {
      await releaseR2Bytes(env.DB, bucket, size).catch(() => undefined);
      throw error;
    }
  }

  let r2MinidumpKey: string | null = null;
  let r2MinidumpBytes = 0;
  if (retainRawMinidump && options.minidumpBytes?.byteLength && env.CLIP_INGEST_RAW) {
    const key = `minidumps/${scope.projectId}/${eventId}.dmp`;
    if (await putObject("ingest_raw", env.CLIP_INGEST_RAW, key, options.minidumpBytes, "application/octet-stream")) {
      r2MinidumpKey = key;
      r2MinidumpBytes = options.minidumpBytes.byteLength;
    }
  }

  const storedAttachments: EventAttachmentMeta[] = [];
  for (const { filename, contentType, bytes, sanitized } of options.attachments ?? []) {
    const r2Key = `attachments/${scope.projectId}/${eventId}/${filename}`;
    const mime = contentType || "application/octet-stream";
    if (env.CLIP_EVENTS && await putObject("events", env.CLIP_EVENTS, r2Key, bytes, mime, filename) === null) continue;
    storedAttachments.push({ filename, contentType: mime, sizeBytes: bytes.byteLength, r2Key, sanitized });
  }

  const hasMinidumpFlag = (hasIncomingMinidump || Boolean(r2MinidumpKey)) ? 1 : 0;
  const hasAttachmentsFlag = storedAttachments.length > 0 ? 1 : 0;
  const shouldStoreFullEventInR2 = storedAttachments.length > 0
    || hasMinidumpFlag === 1
    || event.threads.length > 0
    || event.debugMetaImages.length > 0
    || event.fullBreadcrumbs.length > event.breadcrumbs.length;

  let r2EventKey: string | null = null;
  let r2EventBytes = 0;
  if (env.CLIP_EVENTS && shouldStoreFullEventInR2) {
    const fullPayload: FullEventPayload = {
      threads: event.threads,
      tags: event.tags,
      contexts: event.contexts,
      debugMeta: event.debugMetaImages.length > 0 ? { images: event.debugMetaImages } : undefined,
      breadcrumbs: event.fullBreadcrumbs,
      attachments: storedAttachments,
    };
    const serializedFull = JSON.stringify(fullPayload);
    const key = `events/${scope.projectId}/${eventId}.json`;
    const size = await putObject("events", env.CLIP_EVENTS, key, serializedFull, "application/json; charset=utf-8");
    if (size !== null) {
      r2EventKey = key;
      r2EventBytes = size;
    }
  }

  const framesJson = JSON.stringify(frames);
  const contextJson = JSON.stringify(event.context);
  const breadcrumbsJson = JSON.stringify(event.breadcrumbs);
  const missingDebugIdsJson = JSON.stringify(event.missingDebugIds);
  const attachmentsJson = JSON.stringify(storedAttachments);
  const tagsJson = serializeBoundedJsonRecord(event.tags, MAX_EVENT_METADATA_JSON_BYTES);
  const customContextsJson = serializeBoundedJsonRecord(event.customContexts, MAX_EVENT_METADATA_JSON_BYTES);

  let issueRow = existingIssueLookup ?? null;

  let issueId: string;
  let createdNewIssue = false;
  let updateIssue: D1PreparedStatement | undefined;
  if (!issueRow) {
    issueId = crypto.randomUUID();
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO error_issues (
        id, circle_id, project_id, fingerprint, engine, status,
        error_name, message, title, plain_title, plain_summary, ai_explained_at, ai_summary_source, culprit,
        sample_stack, sample_frames_json, sample_context_json, sample_breadcrumbs_json,
        occurrence_count, event_count, affected_users_count,
        first_version, latest_version, first_seen_at, last_seen_at, resolved_at, note,
        grouping_version, crash_category, level, handled, environment,
        resolved_in_release, regressed_at, symbolication_status, missing_debug_ids_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, NULL, 'rule', ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, NULL, '', 3, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
    ).bind(
      issueId,
      scope.circleId,
      scope.projectId,
      fingerprint,
      event.engine,
      event.errorName,
      event.message,
      title,
      plain.plainTitle,
      plain.plainSummary,
      culprit,
      stack,
      framesJson,
      contextJson,
      breadcrumbsJson,
      event.occurrences,
      event.gameVersion,
      event.gameVersion,
      occurredAt,
      occurredAt,
      event.crashCategory,
      event.level,
      event.handled ? 1 : 0,
      event.environment,
      symbolicationStatus,
      missingDebugIdsJson,
      receivedAt,
      receivedAt,
    ).run();

    if ((inserted.meta.changes ?? 0) === 0) {
      issueRow = await findIssue.first<IssueLookup>();
      if (!issueRow) throw new ApiError(500, "ISSUE_UPSERT_FAILED", "エラーの保存に失敗しました。");
    } else {
      createdNewIssue = true;
    }
  }

  if (issueRow) {
    issueId = issueRow.id;
    const { nextStatus, regressed } = regression(issueRow);

    updateIssue = env.DB.prepare(
      `UPDATE error_issues
       SET ${ingestStatus},
           plain_title = CASE WHEN ai_summary_source = 'ai' THEN plain_title ELSE ? END,
           plain_summary = CASE WHEN ai_summary_source = 'ai' THEN plain_summary ELSE ? END,
           ai_summary_source = CASE WHEN ai_summary_source = 'ai' THEN 'ai' ELSE 'rule' END,
           culprit = CASE WHEN ? <> '' THEN ? ELSE culprit END,
           sample_stack = CASE WHEN ? <> '' THEN ? ELSE sample_stack END,
           sample_frames_json = CASE WHEN ? <> '[]' THEN ? ELSE sample_frames_json END,
           sample_context_json = ?,
           sample_breadcrumbs_json = ?,
           occurrence_count = occurrence_count + ?,
           event_count = event_count + 1,
           affected_users_count = ${countNewReporter},
           latest_version = CASE WHEN ? <> '' THEN ? ELSE latest_version END,
           first_version = CASE WHEN first_version = '' THEN ? ELSE first_version END,
           first_seen_at = MIN(first_seen_at, ?),
           last_seen_at = MAX(last_seen_at, ?),
           crash_category = ?,
           level = ?,
           environment = ?,
           symbolication_status = CASE WHEN ? <> 'not_needed' THEN ? ELSE symbolication_status END,
           missing_debug_ids_json = CASE WHEN ? <> '[]' THEN ? ELSE missing_debug_ids_json END,
           updated_at = ?
       WHERE id = ? RETURNING event_count`,
    ).bind(
      nextStatus,
      nextStatus,
      regressed ? 1 : 0,
      receivedAt,
      plain.plainTitle,
      plain.plainSummary,
      culprit,
      culprit,
      stack,
      stack,
      framesJson,
      framesJson,
      contextJson,
      breadcrumbsJson,
      event.occurrences,
      reporterHash,
      event.gameVersion,
      event.gameVersion,
      event.gameVersion,
      occurredAt,
      occurredAt,
      event.crashCategory,
      event.level,
      event.environment,
      symbolicationStatus,
      symbolicationStatus,
      missingDebugIdsJson,
      missingDebugIdsJson,
      receivedAt,
      issueId,
    );
  }

  const [issueUpdate] = await env.DB.batch<{ event_count: number }>([
    updateIssue ?? env.DB.prepare(
      `UPDATE error_issues SET affected_users_count = ${countNewReporter} WHERE id = ?`,
    ).bind(reporterHash, issueId!),
    env.DB.prepare(
      `INSERT INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(issue_id, reporter_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at
       WHERE last_seen_at < excluded.last_seen_at`,
    ).bind(issueId!, reporterHash, occurredAt, occurredAt),
    env.DB.prepare(
      `INSERT INTO error_events (
        id, issue_id, circle_id, project_id, external_id, external_revision,
        engine, engine_version, error_name, message, stack, frames_json,
        game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
        occurrences, reporter_hash, occurred_at, received_at,
        environment, os_name, os_version, gpu_name, crash_category, level, handled,
        has_minidump, has_attachments, symbolication_status, r2_event_key, r2_minidump_key,
        r2_event_bytes, r2_minidump_bytes, attachments_json, tags_json, custom_contexts_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      eventId,
      issueId!,
      scope.circleId,
      scope.projectId,
      event.externalId,
      event.externalRevision,
      event.engine,
      event.engineVersion,
      event.errorName,
      event.message,
      stack,
      framesJson,
      event.gameVersion,
      event.platform,
      event.userAgent,
      contextJson,
      breadcrumbsJson,
      event.occurrences,
      reporterHash,
      occurredAt,
      receivedAt,
      event.environment,
      event.osName,
      event.osVersion,
      event.gpuName,
      event.crashCategory,
      event.level,
      event.handled ? 1 : 0,
      hasMinidumpFlag,
      hasAttachmentsFlag,
      symbolicationStatus,
      r2EventKey,
      r2MinidumpKey,
      r2EventBytes,
      r2MinidumpBytes,
      attachmentsJson,
      tagsJson,
      customContextsJson,
    ),
    env.DB.prepare(
      `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
         occurrence_count = occurrence_count + excluded.occurrence_count`,
    ).bind(scope.projectId, issueId!, bucketHour, event.occurrences),
    ...upsertFacets(issueId!),
  ]);

  const followUpStmts: D1PreparedStatement[] = [];
  if (!createdNewIssue && Number(issueUpdate?.results[0]?.event_count) > MAX_EVENTS_PER_ISSUE) {
    const overflowRows = (await env.DB.prepare(
      `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events
       WHERE issue_id = ?
       ORDER BY received_at DESC, id DESC
       LIMIT -1 OFFSET ?`,
    ).bind(issueId!, MAX_EVENTS_PER_ISSUE).all<EventDeletionRow & { id: string }>()).results;

    if (overflowRows.length > 0) {
      followUpStmts.push(
        ...enqueueR2DeletionStatements(env.DB, collectEventR2DeletionEntries(overflowRows), receivedAt),
      );
      for (let i = 0; i < overflowRows.length; i += 50) {
        const slice = overflowRows.slice(i, i + 50);
        const placeholders = slice.map(() => "?").join(", ");
        followUpStmts.push(
          env.DB.prepare(`DELETE FROM error_events WHERE id IN (${placeholders})`)
            .bind(...slice.map((row) => row.id)),
        );
      }
    }
  }

  for (let i = 0; i < followUpStmts.length; i += 50) {
    await env.DB.batch(followUpStmts.slice(i, i + 50));
  }

  let finalEngine = event.engine;
  let finalErrorName = event.errorName;
  let finalMessage = event.message;
  let finalCulprit = culprit;
  let finalFrames = frames;
  let finalCrashCategory = event.crashCategory;
  let finalSymbolicationStatus = symbolicationStatus;

  const skipContainerDueToCache = Boolean(
    hasMinidumpFlag !== 1
    && issueRow
    && issueRow.latest_version === event.gameVersion
    && (
      issueRow.symbolication_status === "symbolized"
      || (
        issueRow.symbolication_status === "missing_symbols"
        && lastSymbolUploadedAt <= Number(issueRow.updated_at ?? 0)
      )
    ),
  );

  let mergedIntoExisting = false;
  let mergedTargetAiDone = false;
  let mergedTargetPrevOccurrences: number | undefined;
  if (
    !skipContainerDueToCache
    && (hasMinidumpFlag === 1 || (symbolicationStatus === "pending" && event.debugMetaImages.length > 0))
    && (env.SYMBOLICATOR || env.SYMBOLICATOR_URL)
  ) {
    const symOutcome = await symbolicateEventWithContainer(env, scope, {
      issueId: issueId!,
      eventId,
      engine: event.engine,
      errorName: event.errorName,
      message: event.message,
      gameVersion: event.gameVersion,
      context: event.context,
      hasMinidump: hasMinidumpFlag === 1,
      r2MinidumpKey,
      r2EventKey,
      minidumpBytes: options.minidumpBytes,
    });
    if (symOutcome.resolvedIssueId) {
      issueId = symOutcome.resolvedIssueId;
    }
    mergedIntoExisting = symOutcome.mergedIntoExisting;
    mergedTargetAiDone = Boolean(symOutcome.mergedTargetAiDone);
    mergedTargetPrevOccurrences = symOutcome.mergedTargetPrevOccurrences;
    if (symOutcome.attempted) {
      finalSymbolicationStatus = symOutcome.symbolicationStatus;
      finalCrashCategory = symOutcome.crashCategory;
      finalEngine = symOutcome.engine;
      finalErrorName = symOutcome.errorName;
      finalMessage = symOutcome.message;
      if (symOutcome.culprit) finalCulprit = symOutcome.culprit;
      if (symOutcome.frames.length > 0) finalFrames = symOutcome.frames;
    }
  }

  if (env.CLIP_METRICS) {
    const metric = recordMetric(env, scope,
      ["event", finalEngine, finalCrashCategory, event.environment, event.gameVersion],
      [event.occurrences, 1],
    );
    if (options.waitUntil) options.waitUntil(metric);
    else await metric;
  }

  const effectiveCreatedNewIssue = createdNewIssue && !mergedIntoExisting;
  const prevOccurrenceCount = effectiveCreatedNewIssue
    ? 0
    : (mergedIntoExisting && mergedTargetPrevOccurrences !== undefined
      ? mergedTargetPrevOccurrences
      : Number(issueRow?.occurrence_count ?? 0));
  const newOccurrenceCount = prevOccurrenceCount + event.occurrences;
  const aiAlreadyExplained = mergedTargetAiDone || issueRow?.ai_summary_source === "ai";
  const shouldTriggerAi = !aiAlreadyExplained
    && (
      (effectiveCreatedNewIssue && hasMinidumpFlag === 1)
      || (!effectiveCreatedNewIssue && prevOccurrenceCount < 2 && newOccurrenceCount >= 2)
    );
  const readyForAiExplain = finalSymbolicationStatus !== "pending" && finalSymbolicationStatus !== "missing_symbols";
  if (aiExplainEnabled && shouldTriggerAi && readyForAiExplain && options.waitUntil) {
    options.waitUntil(
      enrichIssueWithWorkersAi(env, {
        issueId: issueId!,
        projectId: scope.projectId,
        engine: finalEngine,
        errorName: finalErrorName,
        message: finalMessage,
        culprit: finalCulprit,
        context: event.context,
        frames: finalFrames,
        breadcrumbs: event.breadcrumbs,
      }),
    );
  }

  return { issueId: issueId!, eventId, externalId: event.externalId, acceptance: "stored" };
}

export async function storeErrorEvent(
  env: IngestEnv,
  scope: ProjectScope,
  input: IngestEventInput,
  waitUntil?: WaitUntilFn,
): Promise<IngestResult> {
  const receivedAt = now();
  const occurredAt = input.occurredAt ?? receivedAt;
  const externalId = input.externalId ?? crypto.randomUUID().replaceAll("-", "");
  const errorName = scrubPiiText(input.error.name ?? "Error").replace(/[\r\n\u0000]/gu, " ").trim().slice(0, 200) || "Error";
  const message = scrubPiiText(input.error.message).trim().slice(0, 4000) || "Error";
  const stack = input.error.stack ? scrubPiiText(input.error.stack).slice(0, 16000) : "";
  const frames = parseStackFrames(stack, errorName, message);
  const context = sanitizeEngineContext(input.context);
  const breadcrumbs = sanitizeBreadcrumbs(input.breadcrumbs);
  const engineVersion = input.engineVersion ? scrubPiiText(input.engineVersion).slice(0, 100) : "";
  const gameVersion = input.gameVersion ? scrubPiiText(input.gameVersion).slice(0, 100) : "";
  const platform = input.environment?.platform ? scrubPiiText(input.environment.platform).slice(0, 100) : "";
  const userAgent = input.environment?.userAgent ? scrubPiiText(input.environment.userAgent).slice(0, 300) : "";
  const crashCategory = classifyCrashCategory({
    engine: input.engine,
    errorName,
    message,
    frames,
  });

  const normalized: NormalizedSentryEvent = {
    eventId: crypto.randomUUID(),
    externalId,
    externalRevision: input.externalRevision ?? 1,
    occurrences: input.occurrences ?? 1,
    engine: input.engine,
    engineVersion,
    gameVersion,
    environment: "production",
    level: "error",
    handled: false,
    errorName,
    message,
    stack,
    frames,
    threads: [],
    context,
    breadcrumbs,
    fullBreadcrumbs: breadcrumbs,
    tags: {},
    contexts: { [input.engine]: context },
    customContexts: {},
    debugMetaImages: [],
    debugIdByFilename: new Map(),
    missingDebugIds: [],
    symbolicationStatus: "not_needed",
    crashCategory,
    osName: platform,
    osVersion: "",
    gpuName: "",
    platform,
    userAgent,
    reporterId: input.reporterId,
    occurredAt,
    hasMinidump: false,
  };

  return storeNormalizedEvent(env, scope, normalized, { receivedAt, waitUntil });
}

export async function ingestPublicErrorEvent(
  env: IngestEnv,
  projectId: string,
  token: string,
  input: IngestEventInput,
  waitUntil?: WaitUntilFn,
): Promise<IngestResult> {
  if (!token.startsWith(TOKEN_PREFIX)) {
    throw new ApiError(401, "INVALID_INGEST_TOKEN", "送信専用トークンが無効です。");
  }
  const scope = await lookupToken(env, projectId, token);
  if (!scope) {
    throw new ApiError(401, "INVALID_INGEST_TOKEN", "送信専用トークンが正しくないか、再発行により無効になっています。");
  }
  return storeErrorEvent(env, scope, input, waitUntil);
}

export type SentryIngestOutcome = {
  id: string;
  queued: boolean;
  issueId?: string;
  eventId?: string;
  feedbackId?: string;
  acceptance?: "stored" | "updated" | "duplicate" | "sampled_out";
  sessionsRecorded?: number;
  feedbackRecorded?: number;
};

type FeedbackStoreResult = {
  feedbackId: string;
  externalId: string;
  acceptance: "stored" | "duplicate";
};

async function storeFeedbackReport(
  env: IngestEnv,
  scope: ProjectScope,
  feedback: NormalizedSentryFeedback,
  receivedAt: number,
): Promise<FeedbackStoreResult> {
  const findFeedback = () => env.DB.prepare(
    "SELECT id FROM feedback_reports WHERE project_id = ? AND external_id = ?",
  ).bind(scope.projectId, feedback.externalId).first<{ id: string }>();
  const duplicate = (feedbackId: string): FeedbackStoreResult => ({
    feedbackId, externalId: feedback.externalId, acceptance: "duplicate",
  });
  const existing = await findFeedback();
  if (existing) return duplicate(existing.id);

  const dailyFeedbackLimit = parsePositiveIntEnv(env.CLIP_DAILY_FEEDBACK_LIMIT, DEFAULT_DAILY_FEEDBACK_LIMIT);
  const projectFeedbackLimit = Math.min(
    dailyFeedbackLimit,
    parsePositiveIntEnv(env.CLIP_PROJECT_DAILY_FEEDBACK_LIMIT, DEFAULT_PROJECT_DAILY_FEEDBACK_LIMIT),
  );
  const projectMetric = `feedback_reports:${scope.projectId}`;
  const budget = { scope: "daily", units: 1, nowMs: receivedAt } as const;
  const release = (metric: string) => releaseExactBudget(env.DB, { ...budget, metric }).catch(() => undefined);
  const reserve = (metric: string, limit: number) => reserveExactBudget(env.DB, { ...budget, metric, limit });
  const rateLimited = () => new ApiError(
    429, "RATE_LIMITED", "フィードバックの受付上限に達しました。しばらくしてから再送してください。",
    { sentryRateLimits: "3600:feedback", retryAfter: "60" },
  );
  if (!await reserve(projectMetric, projectFeedbackLimit)) throw rateLimited();
  if (!await reserve("feedback_reports", dailyFeedbackLimit)) {
    await release(projectMetric);
    throw rateLimited();
  }

  const contextsJson = serializeBoundedJsonRecord(feedback.contexts, MAX_EVENT_METADATA_JSON_BYTES);
  const tagsJson = serializeBoundedJsonRecord(feedback.tags, MAX_EVENT_METADATA_JSON_BYTES);
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO feedback_reports (
      id, circle_id, project_id, external_id, associated_event_id,
      message, contact_name, contact_email, game_version, environment, engine,
      contexts_json, tags_json, status, note, occurred_at, received_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?, ?, ?)`,
  ).bind(
    feedback.feedbackId,
    scope.circleId,
    scope.projectId,
    feedback.externalId,
    feedback.associatedEventId,
    feedback.message,
    feedback.contactName,
    feedback.contactEmail,
    feedback.gameVersion,
    feedback.environment,
    feedback.engine,
    contextsJson,
    tagsJson,
    feedback.occurredAt,
    receivedAt,
    receivedAt,
    receivedAt,
  ).run();

  if ((inserted.meta.changes ?? 0) === 0) {
    await Promise.all([release(projectMetric), release("feedback_reports")]);
    const raced = await findFeedback();
    return duplicate(raced?.id ?? feedback.feedbackId);
  }

  return {
    feedbackId: feedback.feedbackId,
    externalId: feedback.externalId,
    acceptance: "stored",
  };
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function makeUniqueAttachmentFilename(baseName: string, used: Set<string>): string {
  if (!used.has(baseName)) {
    used.add(baseName);
    return baseName;
  }
  const dotIdx = baseName.lastIndexOf(".");
  const hasExt = dotIdx > 0 && dotIdx < baseName.length - 1;
  const stem = hasExt ? baseName.slice(0, dotIdx) : baseName;
  const ext = hasExt ? baseName.slice(dotIdx) : "";
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tag = `-${suffix}`;
    const candidate = `${stem.slice(0, Math.max(1, 120 - ext.length - tag.length))}${tag}${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `${crypto.randomUUID().slice(0, 8)}${ext}`;
  used.add(fallback);
  return fallback;
}

async function recordSessions(
  env: IngestEnv,
  scope: ProjectScope,
  sessions: SessionReleaseDelta[],
  receivedAt: number,
  options: Parameters<typeof recordReleaseSessionDelta>[4],
) {
  for (let i = 0; i < sessions.length; i += 4) {
    await Promise.all(sessions.slice(i, i + 4).map(delta =>
      recordReleaseSessionDelta(env, scope, delta, receivedAt, options),
    ));
  }
}

export async function processSentryEnvelopeBytes(
  env: IngestEnv,
  scope: ProjectScope,
  bytes: Uint8Array,
  meta: { receivedAt?: number; fallbackUserAgent?: string; waitUntil?: WaitUntilFn; parsedEnvelope?: ParsedSentryEnvelope } = {},
): Promise<SentryIngestOutcome> {
  const receivedAt = meta.receivedAt ?? now();
  const parsed = meta.parsedEnvelope ?? parseSentryEnvelope(bytes);

  const eventPayloads: Array<Record<string, unknown>> = [];
  const feedbackPayloads: Array<Record<string, unknown>> = [];
  let minidumpBytes: Uint8Array | null = null;
  let unrealReport: ReturnType<typeof parseUnrealCrashReport> = null;
  const attachments: Array<{ filename: string; contentType: string; bytes: Uint8Array; sanitized: boolean }> = [];
  const usedFilenames = new Set<string>();
  let attachmentTotalBytes = 0;
  const sessions: SessionReleaseDelta[] = [];
  let feedbackRecorded = 0;

  for (const item of parsed.items) {
    const itemType = item.header.type.toLowerCase();
    if (itemType === "event" || itemType === "feedback") {
      if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", `${itemType} アイテムが 1MiB の上限を超えています。`);
      }
      const payloads = itemType === "event" ? eventPayloads : feedbackPayloads;
      if (payloads.length >= MAX_EVENTS_PER_ENVELOPE) continue;
      const json = parseJsonSafe<unknown>(utf8Decoder.decode(item.payload), null);
      if (json && typeof json === "object" && !Array.isArray(json)) payloads.push(json as Record<string, unknown>);
    } else if (itemType === "session" || itemType === "sessions") {
      const parse = itemType === "session" ? parseSentrySessionItem : parseSentrySessionsAggregateItem;
      const delta = parse(item.payload);
      if (delta) sessions.push(delta);
    } else if (itemType === "minidump" || item.header.attachment_type === "event.minidump") {
      if (item.payload.byteLength <= MINIDUMP_MAX_BYTES && isMinidumpBytes(item.payload)) {
        minidumpBytes = item.payload;
      }
    } else if (itemType === "unreal_report" || item.header.attachment_type === "event.unreal_report") {
      if (item.payload.byteLength > UNREAL_REPORT_MAX_BYTES) {
        throw new ApiError(413, "UNREAL_REPORT_TOO_LARGE", "unreal_report アイテムが 22MiB の上限を超えています。");
      }
      unrealReport = parseUnrealCrashReport(item.payload);
      if (unrealReport?.embeddedMinidump && !minidumpBytes) {
        minidumpBytes = unrealReport.embeddedMinidump;
      }
    } else if (itemType === "attachment") {
      if (item.payload.byteLength === 0 || item.payload.byteLength > ATTACHMENT_FILE_MAX_BYTES) continue;
      if (attachmentTotalBytes + item.payload.byteLength > ATTACHMENT_TOTAL_MAX_BYTES) continue;
      const baseFilename = sanitizeAttachmentFilename(item.header.filename, attachments.length + 1);
      const filename = makeUniqueAttachmentFilename(baseFilename, usedFilenames);
      const contentType = sanitizeMimeContentType(item.header.content_type);
      const scrubbed = scrubAttachmentPayload(item.payload, filename, contentType);
      attachmentTotalBytes += scrubbed.bytes.byteLength;
      attachments.push({
        filename,
        contentType,
        bytes: scrubbed.bytes,
        sanitized: scrubbed.sanitized,
      });
    }
  }

  await recordSessions(env, scope, sessions, receivedAt, { waitUntil: meta.waitUntil });
  const sessionsRecorded = sessions.length;
  let lastResult: IngestResult | null = null;
  if (eventPayloads.length > 0) {
    for (let idx = 0; idx < eventPayloads.length; idx += 1) {
      const rawEvent = eventPayloads[idx]!;
      const attachMinidump = idx === 0 ? minidumpBytes : null;
      const attachFiles = idx === 0 ? attachments : [];
      const normalized = normalizeSentryEventPayload(rawEvent, {
        envelopeHeader: parsed.header,
        fallbackUserAgent: meta.fallbackUserAgent,
        receivedAt,
        hasMinidump: Boolean(attachMinidump),
        inheritEnvelopeEventId: idx === 0,
      });
      lastResult = await storeNormalizedEvent(env, scope, normalized, {
        receivedAt,
        minidumpBytes: attachMinidump,
        attachments: attachFiles,
        waitUntil: meta.waitUntil,
      });
    }
  } else if (unrealReport || minidumpBytes) {
    const serverEventId = crypto.randomUUID();
    const frames = unrealReport ? parseStackFrames(unrealReport.callStack, "UnrealCrash", unrealReport.errorMessage) : [];
    const hasMinidump = Boolean(minidumpBytes);
    const synthesized: NormalizedSentryEvent = {
      eventId: serverEventId,
      externalId: normalizeSentryExternalId(parsed.header.event_id, serverEventId),
      externalRevision: 1,
      occurrences: 1,
      engine: unrealReport ? "unreal" : "custom",
      engineVersion: unrealReport?.engineVersion ?? "",
      gameVersion: unrealReport?.buildVersion ?? "",
      environment: "production",
      level: "fatal",
      handled: false,
      errorName: unrealReport ? "UnrealCrash" : "NativeCrash",
      message: unrealReport?.errorMessage ?? "Minidump crash report received (pending symbolication)",
      stack: unrealReport?.callStack ?? "",
      frames,
      threads: [],
      context: unrealReport ? sanitizeEngineContext({
        ...(unrealReport.engineVersion ? { engineVersion: unrealReport.engineVersion } : {}),
        ...(unrealReport.gpuBrand ? { gpu: unrealReport.gpuBrand } : {}),
      }) : {},
      breadcrumbs: [],
      fullBreadcrumbs: [],
      tags: {},
      contexts: unrealReport ? {
        unreal: { engineVersion: unrealReport.engineVersion, buildVersion: unrealReport.buildVersion },
        gpu: unrealReport.gpuBrand ? { name: unrealReport.gpuBrand } : {},
      } : {},
      customContexts: {},
      debugMetaImages: [],
      debugIdByFilename: new Map(),
      missingDebugIds: [],
      symbolicationStatus: minidumpBytes ? "pending" : "not_needed",
      crashCategory: unrealReport ? classifyCrashCategory({
        engine: "unreal",
        errorName: "UnrealCrash",
        message: unrealReport.errorMessage,
        frames,
        hasMinidump,
      }) : "native_crash",
      osName: unrealReport?.platformName ?? "",
      osVersion: "",
      gpuName: unrealReport?.gpuBrand ?? "",
      platform: unrealReport ? unrealReport.platformName || "Windows" : "",
      userAgent: meta.fallbackUserAgent ?? "",
      occurredAt: receivedAt,
      hasMinidump,
    };
    lastResult = await storeNormalizedEvent(env, scope, synthesized, {
      receivedAt,
      minidumpBytes,
      attachments,
      waitUntil: meta.waitUntil,
    });
  }

  let lastFeedbackResult: FeedbackStoreResult | null = null;
  for (let idx = 0; idx < feedbackPayloads.length; idx += 1) {
    const rawFeedback = feedbackPayloads[idx]!;
    const normalizedFeedback = normalizeSentryFeedbackPayload(rawFeedback, {
      envelopeHeader: parsed.header,
      receivedAt,
      inheritEnvelopeEventId: idx === 0,
    });
    if (!normalizedFeedback) continue;
    lastFeedbackResult = await storeFeedbackReport(env, scope, normalizedFeedback, receivedAt);
    feedbackRecorded += 1;
  }

  const responseId = lastResult?.externalId
    ?? lastFeedbackResult?.externalId
    ?? normalizeSentryExternalId(parsed.header.event_id, crypto.randomUUID());

  return {
    id: responseId,
    queued: false,
    ...(lastResult
      ? { issueId: lastResult.issueId, eventId: lastResult.eventId, acceptance: lastResult.acceptance }
      : lastFeedbackResult
        ? { feedbackId: lastFeedbackResult.feedbackId, acceptance: lastFeedbackResult.acceptance }
        : {}),
    sessionsRecorded,
    feedbackRecorded,
  };
}

export async function processSentryStoreBytes(
  env: IngestEnv,
  scope: ProjectScope,
  bytes: Uint8Array,
  meta: { receivedAt?: number; fallbackUserAgent?: string; waitUntil?: WaitUntilFn } = {},
): Promise<SentryIngestOutcome> {
  if (bytes.byteLength > EVENT_ITEM_MAX_BYTES) {
    throw new ApiError(413, "EVENT_TOO_LARGE", "イベントペイロードが 1MiB の上限を超えています。");
  }
  const receivedAt = meta.receivedAt ?? now();
  let rawJson: Record<string, unknown>;
  try {
    const parsed = JSON.parse(utf8Decoder.decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Body must be JSON object");
    }
    rawJson = parsed as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Sentry Store ペイロードの JSON が不正です。");
  }

  const normalized = normalizeSentryEventPayload(rawJson, {
    fallbackUserAgent: meta.fallbackUserAgent,
    receivedAt,
    hasMinidump: false,
  });
  const result = await storeNormalizedEvent(env, scope, normalized, {
    receivedAt,
    waitUntil: meta.waitUntil,
  });
  return {
    id: result.externalId,
    queued: false,
    issueId: result.issueId,
    eventId: result.eventId,
    acceptance: result.acceptance,
  };
}

function storedEventLease(env: IngestEnv, nowMs: number) {
  return acquireIsolateLease(env.DB, {
    metric: "stored_events",
    limit: parsePositiveIntEnv(env.CLIP_DAILY_STORED_EVENT_LIMIT, DEFAULT_DAILY_STORED_EVENT_LIMIT),
    blockSize: 500,
    nowMs,
  });
}

async function requireStoredEvent(env: IngestEnv, receivedAt: number) {
  if (!await storedEventLease(env, receivedAt)) {
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "本日のエラー受付上限に達しました。しばらくしてから再送してください。",
      { sentryRateLimits: "600:default", retryAfter: "60" },
    );
  }
}

export async function enqueueOrProcessSentryPayload(
  env: IngestEnv,
  scope: ProjectScope,
  kind: "sentry_envelope" | "sentry_store",
  bytes: Uint8Array,
  meta: {
    contentType: string;
    userAgent?: string;
    waitUntil?: WaitUntilFn;
    parsedEnvelope?: ParsedSentryEnvelope;
  },
): Promise<SentryIngestOutcome> {
  const receivedAt = now();
  if (env.DB && await isD1StorageThrottled(env.DB, receivedAt)) {
    throw new ApiError(
      429,
      "STORAGE_THROTTLED",
      "ストレージ保護のため新規エラー受付を一時的に制限しています。",
      { sentryRateLimits: "600:default", retryAfter: "60" },
    );
  }

  const queueLimit = parsePositiveIntEnv(env.CLIP_DAILY_QUEUE_LIMIT, DEFAULT_DAILY_QUEUE_LIMIT);
  const projectQueueLimit = Math.min(
    queueLimit,
    parsePositiveIntEnv(env.CLIP_PROJECT_DAILY_QUEUE_LIMIT, DEFAULT_PROJECT_DAILY_QUEUE_LIMIT),
  );
  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);
  const maxRawBytes = parsePositiveIntEnv(env.CLIP_MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);

  let parsedEnvelope: ParsedSentryEnvelope | null = null;
  let hasEvent = false;
  let hasFeedback = false;
  let hasSession = false;
  let hasMinidump = false;
  let hasUnrealReport = false;
  let hasAttachment = false;

  if (kind === "sentry_envelope") {
    parsedEnvelope = meta.parsedEnvelope ?? parseSentryEnvelope(bytes);
    for (const item of parsedEnvelope.items) {
      const t = item.header.type.toLowerCase();
      if (t === "event" || t === "feedback") {
        if (item.payload.byteLength > EVENT_ITEM_MAX_BYTES) {
          throw new ApiError(413, "EVENT_TOO_LARGE", `${t} アイテムが 1MiB の上限を超えています。`);
        }
        if (t === "event") hasEvent = true;
        else hasFeedback = true;
      } else if (t === "session" || t === "sessions") {
        hasSession = true;
      } else if (t === "minidump" || item.header.attachment_type === "event.minidump") {
        hasMinidump = true;
      } else if (t === "unreal_report" || item.header.attachment_type === "event.unreal_report") {
        if (item.payload.byteLength > UNREAL_REPORT_MAX_BYTES) {
          throw new ApiError(413, "UNREAL_REPORT_TOO_LARGE", "unreal_report アイテムが 22MiB の上限を超えています。");
        }
        hasUnrealReport = true;
      } else if (t === "attachment") {
        hasAttachment = true;
      }
    }
  } else if (bytes.byteLength > EVENT_ITEM_MAX_BYTES) {
    throw new ApiError(413, "EVENT_TOO_LARGE", "イベントペイロードが 1MiB の上限を超えています。");
  }

  const onlyMetadata = !hasEvent && !hasMinidump && !hasUnrealReport && !hasAttachment;
  const isSessionOnly = onlyMetadata && hasSession && !hasFeedback;
  const isFeedbackOnly = onlyMetadata && hasFeedback && !hasSession && bytes.byteLength <= INLINE_JSON_MAX_BYTES;

  if (isSessionOnly && parsedEnvelope) {
    let sampleScale = 1;
    let skipMetrics = false;
    if (env.DB) {
      const leaseOk = await storedEventLease(env, receivedAt);
      if (!leaseOk) {
        const storedEventLimit = parsePositiveIntEnv(env.CLIP_DAILY_STORED_EVENT_LIMIT, DEFAULT_DAILY_STORED_EVENT_LIMIT);
        skipMetrics = true;
        const overflowOk = await acquireIsolateLease(env.DB, {
          metric: "session_overflow",
          limit: Math.max(10_000, Math.floor(storedEventLimit / 10)),
          blockSize: 100,
          nowMs: receivedAt,
        });
        if (!overflowOk) {
          throw new ApiError(
            429,
            "RATE_LIMITED",
            "セッション受付上限に達しました。しばらくしてから再送してください。",
            { sentryRateLimits: "3600:session", retryAfter: "60" },
          );
        }
        if (Math.random() >= 0.1) {
          const responseId = normalizeSentryExternalId(parsedEnvelope.header.event_id, crypto.randomUUID());
          return { id: responseId, queued: false, sessionsRecorded: 0 };
        }
        sampleScale = 10;
      }
    }
    const sessions: SessionReleaseDelta[] = [];
    for (const item of parsedEnvelope.items) {
      const itemType = item.header.type.toLowerCase();
      if (itemType !== "session" && itemType !== "sessions") continue;
      const parse = itemType === "session" ? parseSentrySessionItem : parseSentrySessionsAggregateItem;
      const delta = parse(item.payload);
      if (delta) sessions.push(delta);
    }
    await recordSessions(env, scope, sessions, receivedAt, { skipMetrics, scale: sampleScale, waitUntil: meta.waitUntil });
    const sessionsRecorded = sessions.length;
    const responseId = normalizeSentryExternalId(parsedEnvelope.header.event_id, crypto.randomUUID());
    return { id: responseId, queued: false, sessionsRecorded };
  }

  const inlineMeta = { parsedEnvelope: parsedEnvelope ?? undefined, receivedAt, fallbackUserAgent: meta.userAgent, waitUntil: meta.waitUntil };
  if (isFeedbackOnly) return processSentryEnvelopeBytes(env, scope, bytes, inlineMeta);

  const isHeavyPayload = hasMinidump
    || hasUnrealReport
    || hasAttachment
    || bytes.byteLength > INLINE_JSON_MAX_BYTES;

  if (isHeavyPayload && env.CLIP_INGEST_RAW && env.CLIP_INGEST_QUEUE) {
    let reservedRawBytes = 0;
    if (env.DB) {
      const lease = (metric: string, limit: number, blockSize: number) =>
        acquireIsolateLease(env.DB, { metric, limit, blockSize, nowMs: receivedAt });
      const r2PutAllowed = await lease(`queue_msgs:${scope.projectId}`, projectQueueLimit, 25)
        && await lease("queue_msgs", queueLimit, 50)
        && await lease("r2_puts", r2PutLimit, 100);
      const rawSpaceOk = r2PutAllowed && await reserveR2Bytes(env.DB, "ingest_raw", bytes.byteLength, maxRawBytes);
      if (!rawSpaceOk) {
        throw new ApiError(
          429,
          "RATE_LIMITED",
          "クラッシュダンプ・添付ファイルの受付上限に達しました。しばらくしてから再送してください。",
          { sentryRateLimits: "1800:attachment, 600:error", retryAfter: "60" },
        );
      }
      reservedRawBytes = bytes.byteLength;
    }

    const envelopeId = crypto.randomUUID();
    const responseId = parsedEnvelope
      ? normalizeSentryExternalId(parsedEnvelope.header.event_id, envelopeId)
      : envelopeId.replaceAll("-", "");
    const rawKey = `raw/${scope.projectId}/${envelopeId}.bin`;
    let rawPutDone = false;
    try {
      await env.CLIP_INGEST_RAW.put(rawKey, bytes, {
        httpMetadata: { contentType: sanitizeMimeContentType(meta.contentType) },
        customMetadata: { projectId: scope.projectId, kind },
      });
      rawPutDone = true;
      const message: IngestQueueMessage = {
        kind,
        projectId: scope.projectId,
        circleId: scope.circleId,
        rawKey,
        eventId: envelopeId,
        receivedAt,
        contentType: meta.contentType,
        userAgent: meta.userAgent,
      };
      await env.CLIP_INGEST_QUEUE.send(message);
    } catch (err) {
      if (rawPutDone) {
        await env.CLIP_INGEST_RAW.delete(rawKey).catch(() => undefined);
      }
      if (reservedRawBytes > 0 && env.DB) {
        await releaseR2Bytes(env.DB, "ingest_raw", reservedRawBytes).catch(() => undefined);
      }
      throw err;
    }
    return { id: responseId, queued: true };
  }

  if (env.DB) await requireStoredEvent(env, receivedAt);

  const process = kind === "sentry_envelope" ? processSentryEnvelopeBytes : processSentryStoreBytes;
  return process(env, scope, bytes, inlineMeta);
}

const QUEUE_MAX_RETRIES = 1; // Matches wrangler.jsonc queues.consumers[0].max_retries
const QUEUE_MAX_ATTEMPTS = QUEUE_MAX_RETRIES + 1;

async function deleteRawEnvelopes(bucket: R2Bucket, sizes: Map<string, number>) {
  const keys = [...sizes.keys()];
  if (!keys.length) return 0;
  try {
    await bucket.delete(keys.length === 1 ? keys[0]! : keys);
    return [...sizes.values()].reduce((sum, size) => sum + size, 0);
  } catch {
    return null;
  }
}

export async function handleIngestQueueBatch(
  batch: MessageBatch<IngestQueueMessage>,
  env: ClipEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise);
  const sizes = new Map<string, number>();
  let discardedBytes = 0;
  const consume = async (message: Message<IngestQueueMessage>) => {
    const payload = message.body;
    let objSizeBytes = 0;
    try {
      if (sizes.has(payload?.rawKey) || !env.CLIP_INGEST_RAW) {
        message.ack();
        return;
      }
      const obj = await env.CLIP_INGEST_RAW.get(payload.rawKey);
      if (!obj) {
        message.ack();
        return;
      }
      objSizeBytes = typeof obj.size === "number" ? obj.size : 0;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (objSizeBytes === 0) objSizeBytes = bytes.byteLength;
      const scope: ProjectScope = { circleId: payload.circleId, projectId: payload.projectId };
      await requireStoredEvent(env, payload.receivedAt);
      const process = payload.kind === "sentry_envelope" ? processSentryEnvelopeBytes : processSentryStoreBytes;
      await process(env, scope, bytes, {
        receivedAt: payload.receivedAt,
        fallbackUserAgent: payload.userAgent,
        waitUntil,
      });
      sizes.set(payload.rawKey, objSizeBytes);
      message.ack();
    } catch (err) {
      const permanent = err instanceof ApiError && err.status >= 400 && err.status < 500;
      const attempts = typeof message.attempts === "number" ? message.attempts : 1;
      const bucket = env.CLIP_INGEST_RAW;
      if (bucket && payload?.rawKey && (permanent || attempts >= QUEUE_MAX_ATTEMPTS)) {
        if (!objSizeBytes && typeof bucket.head === "function") {
          objSizeBytes = (await bucket.head(payload.rawKey).catch(() => null))?.size ?? 0;
        }
        const freed = await deleteRawEnvelopes(bucket, new Map([[payload.rawKey, objSizeBytes]]));
        if (freed === null) {
          message.retry();
          return;
        }
        discardedBytes += freed;
      }
      if (permanent) message.ack();
      else message.retry();
    }
  };
  const projects = new Map<string, Message<IngestQueueMessage>[]>();
  for (const message of batch.messages) {
    const key = message.body?.projectId;
    const messages = projects.get(key) ?? [];
    messages.push(message);
    projects.set(key, messages);
  }
  const pending = projects.values();
  async function drain() {
    for (const messages of pending) {
      for (const message of messages) await consume(message);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, projects.size) }, drain));
  const processedBytes = env.CLIP_INGEST_RAW ? await deleteRawEnvelopes(env.CLIP_INGEST_RAW, sizes) : 0;
  const bytes = (processedBytes ?? 0) + discardedBytes;
  if (bytes > 0) await releaseR2Bytes(env.DB, "ingest_raw", bytes).catch(() => undefined);
}

function buildTestErrorSample(engine: EngineId, t: number): IngestEventInput {
  const sample = (
    engine: EngineId, engineVersion: string, sender: string,
    error: IngestEventInput["error"], context: IngestEventInput["context"], breadcrumbs: IngestEventInput["breadcrumbs"],
  ): IngestEventInput => ({
    engine, engineVersion, gameVersion: "1.0.0", error, context, breadcrumbs,
    environment: { platform: engine === "web" ? "Web" : "Windows", userAgent: `Clip Test Sender (${sender})` },
    reporterId: "00000000000000000000000000000001",
    occurredAt: t,
  });

  switch (engine) {
    case "tyrano":
      return sample("tyrano", "520", "TyranoScript",
        {
          name: "ReferenceError",
          message: "sampleFlag is not defined (Clip テスト送信)",
          stack: "ReferenceError: sampleFlag is not defined (Clip テスト送信)\n    at eval (data/scenario/chapter01.ks:42:5)\n    at Object.start (tyrano/libs/kag.tag.js:812:14)",
        },
        {
          scenario: "chapter01.ks",
          label: "opening",
          tagName: "eval",
          tagIndex: 18,
          line: 42,
        },
        [
          { t: t - 4000, category: "tag", message: "[jump] chapter01.ks *opening", data: { scenario: "first.ks", storage: "chapter01.ks" } },
          { t: t - 1500, category: "tag", message: "[bg] room_night.jpg", data: { scenario: "chapter01.ks" } },
          { t: t - 200, category: "tag", message: "[eval]", data: { scenario: "chapter01.ks" } },
        ],
      );
    case "unity":
      return sample("unity", "2022.3.40f1", "Unity",
        {
          name: "NullReferenceException",
          message: "Object reference not set to an instance of an object (Clip テスト送信)",
          stack: "PlayerController.TakeDamage () (at Assets/Scripts/PlayerController.cs:42)\nEnemyHitbox.OnTriggerEnter2D () (at Assets/Scripts/EnemyHitbox.cs:27)",
        },
        {
          scene: "Stage01_Forest",
          object: "Player",
          script: "Assets/Scripts/PlayerController.cs",
        },
        [
          { t: t - 4000, category: "scene", message: "LoadScene Stage01_Forest" },
          { t: t - 500, category: "combat", message: "EnemyHitbox triggered on Player" },
        ],
      );
    case "godot":
      return sample("godot", "4.3", "Godot",
        {
          name: "GDScriptError",
          message: "Invalid get index 'hp' (on base: 'null instance') (Clip テスト送信)",
          stack: "res://scripts/player.gd:42 - at function: _physics_process\nres://scenes/stage_01.gd:19 - at function: _on_enemy_hit",
        },
        {
          scene: "res://scenes/stage_01.tscn",
          node: "Player",
          script: "res://scripts/player.gd",
        },
        [
          { t: t - 3500, category: "scene", message: "change_scene_to_file res://scenes/stage_01.tscn" },
          { t: t - 400, category: "signal", message: "enemy_hit emitted" },
        ],
      );
    case "unreal":
      return sample("unreal", "5.4", "Unreal Engine",
        {
          name: "EnsureFailed",
          message: "Ensure condition failed: TargetActor != nullptr (Clip テスト送信)",
          stack: "AMyHeroCharacter::Interact() [Source/MyGame/MyHeroCharacter.cpp:88]\nAMyPlayerController::InputInteract() [Source/MyGame/MyPlayerController.cpp:134]",
        },
        {
          level: "L_ForestEntrance",
          object: "BP_Hero",
          script: "Source/MyGame/MyHeroCharacter.cpp",
        },
        [
          { t: t - 4200, category: "level", message: "OpenLevel L_ForestEntrance" },
          { t: t - 300, category: "input", message: "Interact pressed" },
        ],
      );
    case "web":
      return sample("web", "HTML5", "Web",
        {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'score') (Clip テスト送信)",
          stack: "TypeError: Cannot read properties of undefined (reading 'score') (Clip テスト送信)\n    at renderHud (src/ui/hud.ts:29:14)\n    at tick (src/game/loop.ts:61:5)",
        },
        {
          route: "/play/stage-1",
          script: "src/ui/hud.ts",
        },
        [
          { t: t - 3000, category: "navigation", message: "enter /play/stage-1" },
          { t: t - 250, category: "ui", message: "renderHud" },
        ],
      );
    case "custom":
      return sample("custom", "custom", "Custom",
        {
          name: "RuntimeError",
          message: "Unexpected state in battle loop (Clip テスト送信)",
          stack: "at update_battle (src/battle.py:64)",
        },
        {
          scene: "BattleLoop",
          script: "src/battle.py",
        },
        [
          { t: t - 1200, category: "state", message: "enter BattleLoop" },
        ],
      );
    default:
      return sample("rpgmaker", "1.8.1", "RPG Maker MZ",
        {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'hp') (Clip テスト送信)",
          stack: "TypeError: Cannot read properties of undefined (reading 'hp') (Clip テスト送信)\n    at Game_Interpreter.command355 (js/plugins/SampleBattle.js:84:19)\n    at Game_Interpreter.executeCommand (js/rmmz_objects.js:9124:22)",
        },
        {
          makerName: "MZ",
          scene: "Scene_Map",
          mapId: 7,
          mapName: "森の入口",
          eventId: 4,
          commonEventId: 0,
        },
        [
          { t: t - 5000, category: "scene", message: "goto Scene_Map", data: { scene: "Scene_Map" } },
          { t: t - 3000, category: "map", message: "Map 7 (森の入口)", data: { mapId: 7 } },
          { t: t - 500, category: "event", message: "Event 4", data: { eventId: 4 } },
        ],
      );
  }
}

export async function sendTestError(
  env: StoreEnv,
  scope: ProjectScope,
  engine: EngineId = "rpgmaker",
  waitUntil?: WaitUntilFn,
): Promise<IngestResult> {
  const settings = await ensureProjectSettings(env, scope);
  if (settings.enabled !== 1) {
    throw new ApiError(409, "INGEST_DISABLED", "エラー受付が停止中のためテスト送信できません。受付を有効にしてから実行してください。");
  }
  const sample = buildTestErrorSample(engine, now());
  return storeErrorEvent(env, scope, sample, waitUntil);
}
