import {
  D1_PHYSICAL_STORAGE_LIMIT_BYTES,
  collectEventR2DeletionEntries,
  enqueueR2DeletionStatements,
  now,
  releaseR2Bytes,
  setD1StorageThrottled,
  symbolicateEventWithContainer,
  type BudgetR2Bucket,
  type SymbolicatorEnv,
  utcDayKey,
  utcMonthKey,
} from "@service-arito/clip-core/worker";
import type { EngineContext, EngineId } from "../../shared/clip-sentry";
import type { Bindings } from "../types";

const ONE_MINUTE_MS = 60_000;
const ONE_DAY_MS = 86_400_000;
const FOURTEEN_DAYS_MS = 14 * ONE_DAY_MS;
const PENDING_MINIDUMP_RETRY_MIN_AGE_MS = 2 * ONE_MINUTE_MS;
const PENDING_MINIDUMP_RETRY_LIMIT = 2;
const STALE_OPEN_ISSUE_PRUNE_LIMIT = 50;
const R2_DRAIN_LIMIT = 500;
const D1_BATCH_CHUNK_SIZE = 50;
const INGEST_RAW_LIST_LIMIT = 200;

export type ScheduledCleanupEnv = Pick<
  Bindings,
  "DB" | "CLIP_INGEST_RAW" | "CLIP_EVENTS" | "CLIP_SYMBOLS"
> & Partial<
  Pick<
    Bindings,
    | "TOKEN_ENCRYPTION_KEY"
    | "APP_ORIGIN"
    | "SYMBOLICATOR"
    | "SYMBOLICATOR_URL"
    | "CLIP_DAILY_CONTAINER_GIB_S_LIMIT"
    | "CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT"
    | "CLIP_DAILY_R2_PUT_LIMIT"
    | "CLIP_MAX_RAW_BYTES"
    | "CLIP_MAX_EVENTS_BYTES"
  >
>;

function logCleanupError(step: string, error: unknown): void {
  console.error(JSON.stringify({
    event: "clip_scheduled_cleanup_step_failed",
    step,
    error: error instanceof Error ? error.message : String(error),
  }));
}

async function runBatchChunked(db: D1Database, stmts: readonly D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += D1_BATCH_CHUNK_SIZE) {
    await db.batch(stmts.slice(i, i + D1_BATCH_CHUNK_SIZE));
  }
}

export async function drainR2DeletionQueue(
  env: Pick<Bindings, "DB" | "CLIP_INGEST_RAW" | "CLIP_EVENTS" | "CLIP_SYMBOLS">,
  limit = R2_DRAIN_LIMIT,
): Promise<{ deletedCount: number }> {
  const bindings: Record<BudgetR2Bucket, R2Bucket | undefined> = {
    ingest_raw: env.CLIP_INGEST_RAW,
    events: env.CLIP_EVENTS,
    symbols: env.CLIP_SYMBOLS,
  };
  const available = Object.entries(bindings).filter(([, binding]) => binding).map(([name]) => name);
  if (available.length === 0) return { deletedCount: 0 };

  const rows = (await env.DB.prepare(
    `SELECT bucket, r2_key, size_bytes
     FROM r2_deletion_queue
     WHERE bucket IN (${available.map(() => "?").join(", ")})
     ORDER BY enqueued_at ASC
     LIMIT ?`,
  ).bind(...available, limit).all<{ bucket: BudgetR2Bucket; r2_key: string; size_bytes: number }>()).results;

  if (rows.length === 0) return { deletedCount: 0 };

  const grouped = new Map<BudgetR2Bucket, Array<{ r2Key: string; sizeBytes: number }>>();
  for (const row of rows) {
    const list = grouped.get(row.bucket) ?? [];
    list.push({ r2Key: row.r2_key, sizeBytes: Math.max(0, Number(row.size_bytes ?? 0)) });
    grouped.set(row.bucket, list);
  }

  let deletedCount = 0;
  for (const [bucketName, queued] of grouped.entries()) {
    const binding = bindings[bucketName];
    if (!binding) continue;
    const live = new Set<string>();
    if (bucketName === "symbols") {
      for (let i = 0; i < queued.length; i += D1_BATCH_CHUNK_SIZE) {
        const keys = queued.slice(i, i + D1_BATCH_CHUNK_SIZE).map(entry => entry.r2Key);
        const rows = await env.DB.prepare(
          `SELECT r2_key FROM debug_files WHERE r2_key IN (${keys.map(() => "?").join(", ")})`,
        ).bind(...keys).all<{ r2_key: string }>();
        for (const row of rows.results) live.add(row.r2_key);
      }
    }
    const entries = queued.filter(entry => !live.has(entry.r2Key));
    if (typeof binding.head === "function") {
      for (const entry of entries) {
        if (entry.sizeBytes === 0) {
          try {
            const head = await binding.head(entry.r2Key);
            if (head && typeof head.size === "number" && head.size > 0) {
              entry.sizeBytes = head.size;
            }
          } catch (err) {
            logCleanupError(`r2_head:${bucketName}`, err);
          }
        }
      }
    }
    if (entries.length > 0) await binding.delete(entries.map((entry) => entry.r2Key));

    const deleteStmts = queued.map((entry) =>
      env.DB.prepare(
        "DELETE FROM r2_deletion_queue WHERE bucket = ? AND r2_key = ?",
      ).bind(bucketName, entry.r2Key),
    );
    await runBatchChunked(env.DB, deleteStmts);

    const totalBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
    if (totalBytes > 0) {
      try {
        await releaseR2Bytes(env.DB, bucketName, totalBytes);
      } catch (err) {
        logCleanupError(`r2_release_bytes:${bucketName}`, err);
      }
    }
    deletedCount += entries.length;
  }

  return { deletedCount };
}

type EventStorage = {
  r2_event_key: string | null;
  r2_minidump_key: string | null;
  r2_event_bytes: number | null;
  r2_minidump_bytes: number | null;
  attachments_json: string | null;
};

async function pruneIssuesByStatusAndCutoff(
  db: D1Database,
  statuses: readonly ("open" | "resolved" | "ignored")[],
  cutoffMs: number,
  limit: number,
  nowMs: number,
): Promise<number> {
  if (statuses.length === 0) return 0;
  const statusPlaceholders = statuses.map(() => "?").join(", ");
  const issueRows = (await db.prepare(
    `SELECT id FROM error_issues
     WHERE status IN (${statusPlaceholders}) AND last_seen_at < ?
     ORDER BY last_seen_at ASC
     LIMIT ?`,
  ).bind(...statuses, cutoffMs, limit).all<{ id: string }>()).results;

  if (issueRows.length === 0) return 0;

  const issueIds = issueRows.map((row) => row.id);
  for (let i = 0; i < issueIds.length; i += D1_BATCH_CHUNK_SIZE) {
    const chunkIds = issueIds.slice(i, i + D1_BATCH_CHUNK_SIZE);
    const placeholders = chunkIds.map(() => "?").join(", ");
    const eventRows = (await db.prepare(
      `SELECT r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events
       WHERE issue_id IN (${placeholders})`,
    ).bind(...chunkIds).all<EventStorage>()).results;

    const cleanupStmts: D1PreparedStatement[] = [
      ...enqueueR2DeletionStatements(db, collectEventR2DeletionEntries(eventRows), nowMs),
      db.prepare(`DELETE FROM issue_facets WHERE issue_id IN (${placeholders})`).bind(...chunkIds),
      db.prepare(`DELETE FROM error_issue_reporters WHERE issue_id IN (${placeholders})`).bind(...chunkIds),
      db.prepare(`DELETE FROM issue_hourly_buckets WHERE issue_id IN (${placeholders})`).bind(...chunkIds),
      db.prepare(`DELETE FROM error_events WHERE issue_id IN (${placeholders})`).bind(...chunkIds),
      db.prepare(`DELETE FROM issue_fingerprint_aliases WHERE target_issue_id IN (${placeholders})`).bind(...chunkIds),
      db.prepare(`DELETE FROM error_issues WHERE id IN (${placeholders})`).bind(...chunkIds),
    ];
    await runBatchChunked(db, cleanupStmts);
  }
  return issueIds.length;
}

export async function pruneExpiredIngestRawObjects(
  env: Pick<Bindings, "DB" | "CLIP_INGEST_RAW">,
  nowMs = now(),
): Promise<{
  deletedRawCount: number;
  deletedMinidumpCount: number;
  releasedBytes: number;
  exactRemainingBytes: number | null;
}> {
  if (!env.CLIP_INGEST_RAW || typeof env.CLIP_INGEST_RAW.list !== "function") {
    return { deletedRawCount: 0, deletedMinidumpCount: 0, releasedBytes: 0, exactRemainingBytes: null };
  }

  const rawCutoff = nowMs - ONE_DAY_MS;
  const minidumpCutoff = nowMs - FOURTEEN_DAYS_MS;

  const [rawListed, minidumpListed] = await Promise.all([
    env.CLIP_INGEST_RAW.list({ prefix: "raw/", limit: INGEST_RAW_LIST_LIMIT }),
    env.CLIP_INGEST_RAW.list({ prefix: "minidumps/", limit: INGEST_RAW_LIST_LIMIT }),
  ]);

  const toDeleteRaw: string[] = [];
  const toDeleteMinidumps: string[] = [];
  let releasedBytes = 0;
  let remainingBytes = 0;

  const parseUploadedMs = (uploaded: unknown): number => {
    if (uploaded instanceof Date) return uploaded.getTime();
    if (typeof uploaded === "number" && Number.isFinite(uploaded)) return uploaded;
    if (typeof uploaded === "string") {
      const parsed = Date.parse(uploaded);
      if (Number.isFinite(parsed)) return parsed;
    }
    return nowMs;
  };

  for (const obj of rawListed.objects ?? []) {
    const size = Math.max(0, Number(obj.size ?? 0));
    if (parseUploadedMs(obj.uploaded) < rawCutoff) {
      toDeleteRaw.push(obj.key);
      releasedBytes += size;
    } else {
      remainingBytes += size;
    }
  }

  for (const obj of minidumpListed.objects ?? []) {
    const size = Math.max(0, Number(obj.size ?? 0));
    if (parseUploadedMs(obj.uploaded) < minidumpCutoff) {
      toDeleteMinidumps.push(obj.key);
      releasedBytes += size;
    } else {
      remainingBytes += size;
    }
  }

  const allDeleteKeys = [...toDeleteRaw, ...toDeleteMinidumps];
  if (allDeleteKeys.length > 0) {
    await env.CLIP_INGEST_RAW.delete(allDeleteKeys);
  }

  if (toDeleteMinidumps.length > 0) {
    for (let i = 0; i < toDeleteMinidumps.length; i += D1_BATCH_CHUNK_SIZE) {
      const slice = toDeleteMinidumps.slice(i, i + D1_BATCH_CHUNK_SIZE);
      const placeholders = slice.map(() => "?").join(", ");
      await env.DB.prepare(
        `UPDATE error_events
         SET r2_minidump_key = NULL, r2_minidump_bytes = 0
         WHERE r2_minidump_key IN (${placeholders})`,
      ).bind(...slice).run();
    }
  }

  if (releasedBytes > 0) {
    await releaseR2Bytes(env.DB, "ingest_raw", releasedBytes);
  }

  const exactRemainingBytes = !rawListed.truncated && !minidumpListed.truncated
    ? remainingBytes
    : null;

  return {
    deletedRawCount: toDeleteRaw.length,
    deletedMinidumpCount: toDeleteMinidumps.length,
    releasedBytes,
    exactRemainingBytes,
  };
}

export async function retryPendingStagedMinidumps(
  env: ScheduledCleanupEnv,
  nowMs = now(),
  limit = PENDING_MINIDUMP_RETRY_LIMIT,
): Promise<{ attemptedCount: number; resolvedCount: number }> {
  if (
    !(env.SYMBOLICATOR_URL?.trim() || env.SYMBOLICATOR)
    || !env.TOKEN_ENCRYPTION_KEY?.trim()
    || !env.APP_ORIGIN?.trim()
    || !env.CLIP_INGEST_RAW
  ) {
    return { attemptedCount: 0, resolvedCount: 0 };
  }

  const maxReceivedCutoff = nowMs - PENDING_MINIDUMP_RETRY_MIN_AGE_MS;
  const minReceivedCutoff = nowMs - FOURTEEN_DAYS_MS;
  const rows = (await env.DB.prepare(
    `SELECT id, circle_id, project_id, issue_id, engine, error_name, message,
            game_version, engine_context_json, has_minidump, r2_minidump_key, r2_event_key
     FROM error_events
     WHERE r2_minidump_key IS NOT NULL
       AND symbolication_status = 'pending'
       AND received_at < ?
       AND received_at >= ?
     ORDER BY received_at ASC, id ASC
     LIMIT ?`,
  ).bind(maxReceivedCutoff, minReceivedCutoff, limit).all<{
    id: string;
    circle_id: string;
    project_id: string;
    issue_id: string;
    engine: EngineId;
    error_name: string;
    message: string;
    game_version: string;
    engine_context_json: string;
    has_minidump: number;
    r2_minidump_key: string;
    r2_event_key: string | null;
  }>()).results;

  let attemptedCount = 0;
  let resolvedCount = 0;
  for (const row of rows) {
    let context: EngineContext = {};
    try { context = JSON.parse(row.engine_context_json) as EngineContext; } catch {}
    const outcome = await symbolicateEventWithContainer(
      env as SymbolicatorEnv,
      { circleId: row.circle_id, projectId: row.project_id },
      {
        issueId: row.issue_id,
        eventId: row.id,
        engine: row.engine,
        errorName: row.error_name,
        message: row.message,
        gameVersion: row.game_version,
        context,
        hasMinidump: row.has_minidump === 1 || Boolean(row.r2_minidump_key),
        r2MinidumpKey: row.r2_minidump_key,
        r2EventKey: row.r2_event_key,
      },
    );
    if (!outcome.attempted) {
      break;
    }
    attemptedCount += 1;
    if (outcome.symbolicationStatus === "pending") {
      break;
    }
    resolvedCount += 1;
  }

  return { attemptedCount, resolvedCount };
}

async function cleanupStep<T>(step: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    logCleanupError(step, error);
    return null;
  }
}

export async function runScheduledCleanup(
  env: ScheduledCleanupEnv,
  scheduledTimeMs = now(),
): Promise<void> {
  const nowMs = now();
  const nowMinute = Math.floor(nowMs / ONE_MINUTE_MS);

  await cleanupStep("drain_r2_deletion_queue", () => drainR2DeletionQueue(env, R2_DRAIN_LIMIT));

  const ingestRawCleanup = await cleanupStep("prune_expired_ingest_raw",
    () => pruneExpiredIngestRawObjects(env, nowMs),
  );

  // 1. Expired sessions & SSO flows & short-lived spike windows & old hourly buckets
  const thirtyDaysCutoff = nowMs - 30 * ONE_DAY_MS;
  const ninetyDaysCutoff = nowMs - 90 * ONE_DAY_MS;
  const oneEightyDaysCutoff = nowMs - 180 * ONE_DAY_MS;
  const dayBudgetCutoff = utcDayKey(nowMs - 35 * ONE_DAY_MS);
  const monthBudgetCutoff = utcMonthKey(nowMs - 400 * ONE_DAY_MS);

  await cleanupStep("prune_ephemeral_tables", () => env.DB.batch([
    env.DB.prepare(
      "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at <= ? LIMIT 1000)",
    ).bind(nowMs),
    env.DB.prepare(
      "DELETE FROM sso_flows WHERE state_hash IN (SELECT state_hash FROM sso_flows WHERE expires_at <= ? LIMIT 1000)",
    ).bind(nowMs),
    env.DB.prepare(
      "DELETE FROM issue_spike_windows WHERE rowid IN (SELECT rowid FROM issue_spike_windows WHERE window_minute < ? LIMIT 2000)",
    ).bind(nowMinute - 10),
    env.DB.prepare(
      "DELETE FROM issue_hourly_buckets WHERE rowid IN (SELECT rowid FROM issue_hourly_buckets WHERE bucket_hour < ? LIMIT 2000)",
    ).bind(thirtyDaysCutoff),
    env.DB.prepare(
      "DELETE FROM releases WHERE id IN (SELECT id FROM releases WHERE last_seen_at < ? LIMIT 500)",
    ).bind(oneEightyDaysCutoff),
    env.DB.prepare(
      "DELETE FROM feedback_reports WHERE id IN (SELECT id FROM feedback_reports WHERE received_at < ? LIMIT 500)",
    ).bind(oneEightyDaysCutoff),
    env.DB.prepare(
      "DELETE FROM session_dedup WHERE (project_id, sid_hash, status) IN (SELECT project_id, sid_hash, status FROM session_dedup WHERE expires_at <= ? LIMIT 2000)",
    ).bind(nowMs),
    env.DB.prepare(
      "DELETE FROM resource_daily_budgets WHERE day <> 'global' AND day < ?",
    ).bind(dayBudgetCutoff),
    env.DB.prepare(
      "DELETE FROM resource_monthly_budgets WHERE month < ?",
    ).bind(monthBudgetCutoff),
  ]));

  // 2. Orphan symbol upload chunks (>24h)
  try {
    const chunkCutoff = nowMs - ONE_DAY_MS;
    const orphanChunks = (await env.DB.prepare(
      `SELECT project_id, sha1, r2_key, size_bytes
       FROM symbol_upload_chunks
       WHERE uploaded_at < ?
       ORDER BY uploaded_at ASC
       LIMIT 200`,
    ).bind(chunkCutoff).all<{ project_id: string; sha1: string; r2_key: string; size_bytes: number }>()).results;

    if (env.CLIP_SYMBOLS && orphanChunks.length > 0) {
      const uniqueKeys = [...new Set(orphanChunks.map((row) => row.r2_key).filter(Boolean))];
      if (uniqueKeys.length > 0) {
        await env.CLIP_SYMBOLS.delete(uniqueKeys);
      }
      const chunkDeleteStmts = orphanChunks.map((row) =>
        env.DB.prepare(
          "DELETE FROM symbol_upload_chunks WHERE project_id = ? AND sha1 = ?",
        ).bind(row.project_id, row.sha1),
      );
      await runBatchChunked(env.DB, chunkDeleteStmts);
      const releasedChunkBytes = orphanChunks.reduce((sum, row) => sum + Math.max(0, Number(row.size_bytes ?? 0)), 0);
      if (releasedChunkBytes > 0) {
        await releaseR2Bytes(env.DB, "symbols", releasedChunkBytes);
      }
    }
  } catch (err) {
    logCleanupError("prune_orphan_symbol_chunks", err);
  }

  // 3. Old error_events (>90d) — enqueue R2 keys BEFORE deleting rows
  try {
    const oldEvents = (await env.DB.prepare(
      `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
       FROM error_events
       WHERE received_at < ?
       ORDER BY received_at ASC
       LIMIT 500`,
    ).bind(ninetyDaysCutoff).all<EventStorage & { id: string }>()).results;

    if (oldEvents.length > 0) {
      const enqueueStmts = enqueueR2DeletionStatements(env.DB, collectEventR2DeletionEntries(oldEvents), nowMs);
      await runBatchChunked(env.DB, enqueueStmts);
      for (let i = 0; i < oldEvents.length; i += D1_BATCH_CHUNK_SIZE) {
        const slice = oldEvents.slice(i, i + D1_BATCH_CHUNK_SIZE);
        const placeholders = slice.map(() => "?").join(", ");
        await env.DB.prepare(`DELETE FROM error_events WHERE id IN (${placeholders})`)
          .bind(...slice.map((row) => row.id))
          .run();
      }
    }
  } catch (err) {
    logCleanupError("prune_old_error_events", err);
  }

  // 4. Old resolved/ignored error_issues (>90d) and stale open issues (>180d) — enqueue R2 keys BEFORE deleting rows
  await cleanupStep("prune_old_resolved_issues",
    () => pruneIssuesByStatusAndCutoff(env.DB, ["resolved", "ignored"], ninetyDaysCutoff, 200, nowMs),
  );

  await cleanupStep("prune_stale_open_issues", () => pruneIssuesByStatusAndCutoff(
      env.DB,
      ["open"],
      oneEightyDaysCutoff,
      STALE_OPEN_ISSUE_PRUNE_LIMIT,
      nowMs,
    ));

  // 5. Hourly checks (minute < 15): reconcile symbol storage bytes + D1 physical size guard (2.1 GB)
  const utcMinutes = new Date(scheduledTimeMs).getUTCMinutes();
  if (utcMinutes < 15) {
    try {
      await env.DB.prepare(
        `INSERT INTO r2_storage_usage (bucket, total_bytes)
         VALUES (
           'symbols',
           COALESCE((SELECT SUM(size_bytes) FROM debug_files), 0)
             + COALESCE((SELECT SUM(size_bytes) FROM symbol_upload_chunks), 0)
         )
         ON CONFLICT(bucket) DO UPDATE SET total_bytes = excluded.total_bytes`,
      ).run();
    } catch (err) {
      logCleanupError("reconcile_symbols_storage_usage", err);
    }

    if (ingestRawCleanup && ingestRawCleanup.exactRemainingBytes !== null) {
      try {
        await env.DB.prepare(
          `INSERT INTO r2_storage_usage (bucket, total_bytes)
           VALUES ('ingest_raw', ?1)
           ON CONFLICT(bucket) DO UPDATE SET total_bytes = excluded.total_bytes`,
        ).bind(ingestRawCleanup.exactRemainingBytes).run();
      } catch (err) {
        logCleanupError("reconcile_ingest_raw_storage_usage", err);
      }
    }

    try {
      const probe = await env.DB.prepare("SELECT 1").run();
      const dbBytes = Number((probe.meta as { size_after?: number } | undefined)?.size_after ?? 0);

      if (dbBytes > D1_PHYSICAL_STORAGE_LIMIT_BYTES) {
        try {
          await pruneIssuesByStatusAndCutoff(env.DB, ["resolved", "ignored"], thirtyDaysCutoff, 500, nowMs);
        } catch (err) {
          logCleanupError("d1_emergency_prune_issues", err);
        }
        await setD1StorageThrottled(env.DB, true);
      } else {
        await setD1StorageThrottled(env.DB, false);
      }
    } catch (err) {
      logCleanupError("d1_physical_storage_guard", err);
    }
  }

  // 6. Retry up to 2 staged pending minidumps (older than 2m, within 14d retention)
  await cleanupStep("retry_pending_minidumps",
    () => retryPendingStagedMinidumps(env, nowMs, PENDING_MINIDUMP_RETRY_LIMIT),
  );
}
