import {
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_MAX_SYMBOLS_BYTES,
  DEFAULT_PROJECT_SYMBOLS_MAX_BYTES,
  acquireIsolateLease,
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

  const existingRow = await env.DB.prepare(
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

  const canonicalDebugId = existingRow?.debug_id ?? debugId;
  const canonicalNormalizedId = normalizeDebugIdKey(canonicalDebugId);
  const r2Key = fileType === "sourcemap"
    ? `symbols/${scope.projectId}/sourcemap/${canonicalDebugId}.map`
    : `symbols/${scope.projectId}/difs/${canonicalNormalizedId}/${fileType}`;
  const existingSize = Math.max(0, Number(existingRow?.size_bytes ?? 0));

  await planAndRotateProjectSymbols(env, {
    projectId: scope.projectId,
    incomingBytes: bytes.byteLength,
    existingSize,
    excludeDebugFileId: existingRow?.id ?? null,
    incomingRelease: release,
    projectMaxBytes,
    globalMaxBytes,
    preserveR2Key: r2Key,
  });

  const deltaBytes = Math.max(0, bytes.byteLength - existingSize);
  let reservedDelta = 0;
  if (deltaBytes > 0) {
    const ok = await reserveR2Bytes(env.DB, "symbols", deltaBytes, globalMaxBytes);
    if (!ok) {
      throw new ApiError(413, "SYMBOL_STORAGE_FULL", "デバッグシンボルストレージの全体容量上限に達しています。");
    }
    reservedDelta = deltaBytes;
  }

  const isExactDuplicate = Boolean(
    existingRow
    && existingRow.sha256 === sha256
    && existingRow.r2_key === r2Key
    && existingSize === bytes.byteLength,
  );
  if (env.CLIP_SYMBOLS) {
    const alreadyInR2 = isExactDuplicate && typeof env.CLIP_SYMBOLS.head === "function"
      ? Boolean(await env.CLIP_SYMBOLS.head(r2Key).catch(() => null))
      : false;
    if (!alreadyInR2) {
      const putAllowed = await acquireIsolateLease(env.DB, {
        metric: "r2_puts",
        limit: r2PutLimit,
        blockSize: 100,
      });
      if (!putAllowed) {
        if (reservedDelta > 0) await releaseR2Bytes(env.DB, "symbols", reservedDelta).catch(() => undefined);
        throw new ApiError(429, "RATE_LIMITED", "本日のストレージ書き込み上限に達しています。しばらくしてからやり直してください。");
      }
      try {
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
      } catch (err) {
        if (reservedDelta > 0) await releaseR2Bytes(env.DB, "symbols", reservedDelta).catch(() => undefined);
        throw err;
      }
    }
  }

  const id = existingRow?.id ?? crypto.randomUUID();
  const uploadedAt = now();
  await env.DB.batch([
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
    env.DB.prepare(
      "UPDATE project_settings SET last_symbol_uploaded_at = ? WHERE project_id = ?",
    ).bind(uploadedAt, scope.projectId),
  ]);

  if (existingSize > bytes.byteLength) {
    await releaseR2Bytes(env.DB, "symbols", existingSize - bytes.byteLength).catch(() => undefined);
  }

  return {
    id,
    debugId: canonicalDebugId,
    codeId,
    fileType,
    arch,
    objectName,
    release,
    sizeBytes: bytes.byteLength,
    sha256,
    uploadedAt,
  };
}
