import {
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_MAX_SYMBOLS_BYTES,
  DEFAULT_PROJECT_SYMBOLS_MAX_BYTES,
  acquireIsolateLease,
  enqueueR2DeletionStatements,
  parsePositiveIntEnv,
  releaseR2Bytes,
  reserveR2Bytes,
} from "./budget-governor";
import { planAndRotateProjectSymbols } from "./symbol-rotation";
import { now } from "./crypto";
import { ApiError } from "./http";
import { normalizeDebugIdKey } from "./symbol-proxy";
import type { ClipEnv, ClipProjectScope } from "./types";
import type { DebugFileType } from "./clip-sentry";

export type SymbolStorage = Pick<
  ClipEnv,
  | "DB"
  | "CLIP_SYMBOLS"
  | "CLIP_MAX_SYMBOLS_BYTES"
  | "CLIP_PROJECT_SYMBOLS_MAX_BYTES"
  | "CLIP_DAILY_R2_PUT_LIMIT"
>;

type DebugFile = {
  bytes: Uint8Array;
  debugId: string;
  objectName: string;
  sha256: string;
  release: string;
} & (
  | { kind: "map"; fileType: "sourcemap"; codeId: null; arch: "js" }
  | { kind: "binary"; fileType: DebugFileType; codeId: string | null; arch: string | null }
);

export async function persistDebugFile(env: SymbolStorage, scope: ClipProjectScope, file: DebugFile) {
  const { bytes, debugId, objectName, sha256, release, fileType, codeId, arch } = file;
  // Standalone maps replace even an empty release and preserve the existing architecture.
  const sourceMap = file.kind === "map";
  const ascii = (value: string) => (sourceMap ? value : value.trim()).replace(/[^\x20-\x7e]/gu, "_");
  const normalizedId = normalizeDebugIdKey(debugId);
  const normalizedCodeId = codeId ? normalizeDebugIdKey(codeId) : "";

  const projectMaxBytes = parsePositiveIntEnv(env.CLIP_PROJECT_SYMBOLS_MAX_BYTES, DEFAULT_PROJECT_SYMBOLS_MAX_BYTES);
  const globalMaxBytes = parsePositiveIntEnv(env.CLIP_MAX_SYMBOLS_BYTES, DEFAULT_MAX_SYMBOLS_BYTES);
  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);

  const lookup = () => env.DB.prepare(
    `SELECT id, debug_id, size_bytes, r2_key, sha256
     FROM debug_files
     WHERE project_id = ? AND file_type = ? AND (debug_id = ? OR debug_id_norm = ?)
     ORDER BY CASE WHEN debug_id = ? THEN 0 ELSE 1 END ASC
     LIMIT 1`,
  ).bind(scope.projectId, fileType, debugId, normalizedId, debugId).first<{
    id: string;
    debug_id: string;
    size_bytes: number;
    r2_key: string;
    sha256: string;
  }>();

  const existingRow = await lookup();
  const canonicalDebugId = existingRow?.debug_id ?? debugId;
  const canonicalNormalizedId = normalizeDebugIdKey(canonicalDebugId);
  const uploadedAt = now();
  const result = (id: string) => ({
    id, debugId: canonicalDebugId, codeId, fileType, arch, objectName, release,
    sizeBytes: bytes.byteLength, sha256, uploadedAt,
  });
  const rotate = (row: typeof existingRow, globalReserveBytes: number) => planAndRotateProjectSymbols(env, {
    projectId: scope.projectId,
    incomingBytes: bytes.byteLength,
    existingSize: row?.size_bytes ?? 0,
    excludeDebugFileId: row?.id ?? null,
    incomingRelease: release,
    projectMaxBytes,
    globalMaxBytes,
    globalReserveBytes,
  });

  let candidate = existingRow;
  if (existingRow && existingRow.sha256 === sha256 && existingRow.size_bytes === bytes.byteLength
    && await env.CLIP_SYMBOLS?.head(existingRow.r2_key)) {
    await rotate(existingRow, 0);
    const [reuse] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE debug_files SET
           code_id = COALESCE(?, code_id), debug_id_norm = ?,
           code_id_norm = COALESCE(NULLIF(?, ''), code_id_norm),
           arch = CASE WHEN ? THEN arch ELSE COALESCE(?, arch) END,
           object_name = ?, release = CASE WHEN ? OR ? <> '' THEN ? ELSE release END,
           uploaded_at = ?
         WHERE id = ? AND r2_key = ? AND sha256 = ? AND size_bytes = ?
           AND NOT EXISTS (SELECT 1 FROM r2_deletion_queue
             WHERE bucket = 'symbols' AND r2_key = debug_files.r2_key)`,
      ).bind(codeId, canonicalNormalizedId, normalizedCodeId, Number(sourceMap), arch, objectName,
        Number(sourceMap), release, release, uploadedAt, existingRow.id, existingRow.r2_key, sha256, bytes.byteLength),
      env.DB.prepare(
        "UPDATE project_settings SET last_symbol_uploaded_at = ? WHERE project_id = ? AND changes() = 1",
      ).bind(uploadedAt, scope.projectId),
    ]);
    if (reuse?.meta.changes === 1) return result(existingRow.id);
    candidate = await lookup();
  }

  const r2Key = fileType === "sourcemap"
    ? `symbols/${scope.projectId}/sourcemap/${canonicalDebugId}-${crypto.randomUUID()}.map`
    : `symbols/${scope.projectId}/difs/${canonicalNormalizedId}/${fileType}-${crypto.randomUUID()}`;
  await rotate(candidate, bytes.byteLength);
  if (!await reserveR2Bytes(env.DB, "symbols", bytes.byteLength, globalMaxBytes)) {
    throw new ApiError(413, "SYMBOL_STORAGE_FULL", "デバッグシンボルストレージの全体容量上限に達しています。");
  }

  const removeObject = async (key: string, sizeBytes: number) => {
    try {
      await env.CLIP_SYMBOLS?.delete(key);
    } catch {
      await env.DB.batch(enqueueR2DeletionStatements(env.DB, [{ bucket: "symbols", r2Key: key, sizeBytes }], now()));
      return;
    }
    await releaseR2Bytes(env.DB, "symbols", sizeBytes);
  };

  type Previous = Pick<NonNullable<typeof existingRow>, "id" | "r2_key" | "size_bytes">;
  let previous: Previous | undefined;
  const id = crypto.randomUUID();
  let stored = false;
  try {
    if (env.CLIP_SYMBOLS) {
      const putAllowed = await acquireIsolateLease(env.DB, {
        metric: "r2_puts",
        limit: r2PutLimit,
        blockSize: 100,
      });
      if (!putAllowed) {
        throw new ApiError(429, "RATE_LIMITED", "本日のストレージ書き込み上限に達しています。しばらくしてからやり直してください。");
      }
      await env.CLIP_SYMBOLS.put(r2Key, bytes as BufferSource, {
        httpMetadata: {
          contentType: fileType === "sourcemap" || fileType === "il2cpp_map"
            ? "application/json; charset=utf-8"
            : "application/octet-stream",
        },
        customMetadata: {
          projectId: scope.projectId,
          debugId: canonicalDebugId,
          ...(sourceMap ? {} : { fileType }),
          objectName: ascii(objectName),
          release: ascii(release),
        },
      });
      stored = true;
    }
    const [snapshot] = await env.DB.batch<Previous>([
      env.DB.prepare(
        "SELECT id, r2_key, size_bytes FROM debug_files WHERE project_id = ? AND debug_id = ? AND file_type = ?",
      ).bind(scope.projectId, canonicalDebugId, fileType),
      env.DB.prepare(
        `DELETE FROM r2_deletion_queue WHERE bucket = 'symbols' AND r2_key IN (
           SELECT r2_key FROM debug_files WHERE project_id = ? AND debug_id = ? AND file_type = ?
         )`,
      ).bind(scope.projectId, canonicalDebugId, fileType),
      env.DB.prepare(
        `INSERT INTO debug_files (
          id, project_id, circle_id, debug_id, code_id, debug_id_norm, code_id_norm, file_type, arch,
          object_name, release, r2_key, size_bytes, sha256, uploaded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, debug_id, file_type) DO UPDATE SET
          code_id = COALESCE(excluded.code_id, debug_files.code_id),
          debug_id_norm = excluded.debug_id_norm,
          code_id_norm = CASE WHEN excluded.code_id_norm <> '' THEN excluded.code_id_norm ELSE debug_files.code_id_norm END,
          arch = CASE WHEN ? THEN debug_files.arch ELSE COALESCE(excluded.arch, debug_files.arch) END,
          object_name = excluded.object_name,
          release = CASE WHEN ? OR excluded.release <> '' THEN excluded.release ELSE debug_files.release END,
          r2_key = excluded.r2_key,
          size_bytes = excluded.size_bytes,
          sha256 = excluded.sha256,
          uploaded_at = excluded.uploaded_at`,
      ).bind(
        id,
        scope.projectId,
        scope.circleId,
        canonicalDebugId,
        codeId,
        canonicalNormalizedId,
        normalizedCodeId,
        fileType,
        arch,
        objectName,
        release,
        r2Key,
        bytes.byteLength,
        sha256,
        uploadedAt,
        Number(sourceMap),
        Number(sourceMap),
      ),
      env.DB.prepare("DELETE FROM r2_deletion_queue WHERE bucket = 'symbols' AND r2_key = ?").bind(r2Key),
      env.DB.prepare(
        "UPDATE project_settings SET last_symbol_uploaded_at = ? WHERE project_id = ?",
      ).bind(uploadedAt, scope.projectId),
    ]);
    previous = snapshot?.results[0];
  } catch (error) {
    if (stored) await removeObject(r2Key, bytes.byteLength);
    else await releaseR2Bytes(env.DB, "symbols", bytes.byteLength);
    throw error;
  }

  if (previous) await removeObject(previous.r2_key, previous.size_bytes);
  return result(previous?.id ?? id);
}
