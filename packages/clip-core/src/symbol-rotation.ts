import { ApiError } from "./http";
import { enqueueR2DeletionStatements, releaseR2Bytes } from "./budget-governor";
import type { ClipEnv } from "./types";

const D1_BATCH_CHUNK_SIZE = 50;

export type PlanAndRotateInput = {
  projectId: string;
  incomingBytes: number;
  existingSize: number;
  extraProjectBytes?: number;
  excludeDebugFileId?: string | null;
  incomingRelease: string;
  projectMaxBytes: number;
  globalMaxBytes: number;
  preserveR2Key?: string | null;
  nowMs?: number;
};

export type PlanAndRotateResult = {
  evictedCount: number;
  freedBytes: number;
};

type EvictionCandidateRow = {
  id: string;
  r2_key: string;
  size_bytes: number;
  release: string;
  uploaded_at: number;
};

export async function planAndRotateProjectSymbols(
  env: Pick<ClipEnv, "DB" | "CLIP_SYMBOLS">,
  input: PlanAndRotateInput,
): Promise<PlanAndRotateResult> {
  const projectMaxMiB = Math.max(1, Math.round(input.projectMaxBytes / (1024 * 1024)));
  if (input.incomingBytes > input.projectMaxBytes) {
    throw new ApiError(
      413,
      "SYMBOL_QUOTA_EXCEEDED",
      `この作品のデバッグシンボル容量上限（${projectMaxMiB}MiB）を超えています。`,
    );
  }

  const totalRow = await env.DB.prepare(
    "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM debug_files WHERE project_id = ?",
  ).bind(input.projectId).first<{ total_bytes: number }>();
  const projectDebugTotal = Number(totalRow?.total_bytes ?? 0);
  const extraBytes = Math.max(0, Number(input.extraProjectBytes ?? 0));
  const projectedProjectTotal = projectDebugTotal + extraBytes - input.existingSize + input.incomingBytes;
  const bytesToFree = Math.max(0, projectedProjectTotal - input.projectMaxBytes);

  if (bytesToFree === 0) {
    return { evictedCount: 0, freedBytes: 0 };
  }

  const incomingRelease = input.incomingRelease.trim();
  const candidates = (await env.DB.prepare(
    `SELECT id, r2_key, size_bytes, release, uploaded_at
     FROM debug_files
     WHERE project_id = ?1
       AND (?2 IS NULL OR id <> ?2)
       AND ((release <> '' AND release <> ?3) OR release = '')
     ORDER BY
       CASE WHEN release <> '' THEN 0 ELSE 1 END ASC,
       uploaded_at ASC,
       id ASC`,
  ).bind(
    input.projectId,
    input.excludeDebugFileId ?? null,
    incomingRelease,
  ).all<EvictionCandidateRow>()).results;

  const toEvict: EvictionCandidateRow[] = [];
  let freedBytes = 0;
  for (const row of candidates) {
    if (freedBytes >= bytesToFree) break;
    toEvict.push(row);
    freedBytes += Math.max(0, Number(row.size_bytes ?? 0));
  }

  if (freedBytes < bytesToFree) {
    throw new ApiError(
      413,
      "SYMBOL_QUOTA_EXCEEDED",
      `この作品のデバッグシンボル容量上限（${projectMaxMiB}MiB）を超えています。`,
    );
  }

  const deltaBytes = Math.max(0, input.incomingBytes - input.existingSize);
  const globalRow = await env.DB.prepare(
    "SELECT COALESCE(total_bytes, 0) AS total_bytes FROM r2_storage_usage WHERE bucket = 'symbols'",
  ).first<{ total_bytes: number }>();
  const currentGlobalBytes = Number(globalRow?.total_bytes ?? 0);
  if (currentGlobalBytes - freedBytes + deltaBytes > input.globalMaxBytes) {
    throw new ApiError(413, "SYMBOL_STORAGE_FULL", "デバッグシンボルストレージの全体容量上限に達しています。");
  }

  const actuallyEvicted: Array<{ id: string; r2_key: string; size_bytes: number }> = [];
  for (let i = 0; i < toEvict.length; i += D1_BATCH_CHUNK_SIZE) {
    const slice = toEvict.slice(i, i + D1_BATCH_CHUNK_SIZE);
    const placeholders = slice.map(() => "?").join(", ");
    const deletedRes = await env.DB.prepare(
      `DELETE FROM debug_files
       WHERE project_id = ? AND id IN (${placeholders})
       RETURNING id, r2_key, size_bytes`,
    ).bind(input.projectId, ...slice.map((row) => row.id)).all<{
      id: string;
      r2_key: string;
      size_bytes: number;
    }>();
    actuallyEvicted.push(...(deletedRes.results ?? []));
  }

  const actualFreedBytes = actuallyEvicted.reduce(
    (sum, row) => sum + Math.max(0, Number(row.size_bytes ?? 0)),
    0,
  );
  const evictedByKey = new Map<string, number>();
  for (const row of actuallyEvicted) {
    if (!row.r2_key || row.r2_key === input.preserveR2Key) continue;
    evictedByKey.set(row.r2_key, (evictedByKey.get(row.r2_key) ?? 0) + Math.max(0, Number(row.size_bytes ?? 0)));
  }
  const keysToDelete = [...evictedByKey.keys()];
  const preservedBytes = actualFreedBytes - [...evictedByKey.values()].reduce((sum, n) => sum + n, 0);

  if (env.CLIP_SYMBOLS && keysToDelete.length > 0) {
    try {
      await env.CLIP_SYMBOLS.delete(keysToDelete);
      if (actualFreedBytes > 0) {
        await releaseR2Bytes(env.DB, "symbols", actualFreedBytes);
      }
    } catch {
      if (preservedBytes > 0) {
        await releaseR2Bytes(env.DB, "symbols", preservedBytes);
      }
      const fallbackStmts = enqueueR2DeletionStatements(
        env.DB,
        [...evictedByKey.entries()].map(([r2Key, sizeBytes]) => ({
          bucket: "symbols" as const,
          r2Key,
          sizeBytes,
        })),
        input.nowMs ?? Date.now(),
      );
      for (let i = 0; i < fallbackStmts.length; i += D1_BATCH_CHUNK_SIZE) {
        await env.DB.batch(fallbackStmts.slice(i, i + D1_BATCH_CHUNK_SIZE));
      }
    }
  } else if (actualFreedBytes > 0) {
    await releaseR2Bytes(env.DB, "symbols", actualFreedBytes);
  }

  if (actualFreedBytes < bytesToFree) {
    const remainingTotalRow = await env.DB.prepare(
      "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM debug_files WHERE project_id = ?",
    ).bind(input.projectId).first<{ total_bytes: number }>();
    const remainingProjected = Number(remainingTotalRow?.total_bytes ?? 0)
      + extraBytes
      - input.existingSize
      + input.incomingBytes;
    if (remainingProjected > input.projectMaxBytes) {
      throw new ApiError(
        409,
        "SYMBOL_ROTATION_CONFLICT",
        "同時アップロードによりシンボル容量の確保に失敗しました。再試行してください。",
      );
    }
  }

  return {
    evictedCount: actuallyEvicted.length,
    freedBytes: actualFreedBytes,
  };
}
