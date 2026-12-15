import type { Context, Hono } from "hono";
import { z } from "zod";
import { DEBUG_FILE_TYPES, type DebugFileType } from "../../shared/clip-sentry";
import { readBoundedJson } from "../core/bounded-json";
import {
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_MAX_SYMBOLS_BYTES,
  DEFAULT_PROJECT_SYMBOLS_MAX_BYTES,
  acquireIsolateLease,
  parsePositiveIntEnv,
  releaseR2Bytes,
  reserveR2Bytes,
} from "../core/budget-governor";
import { planAndRotateProjectSymbols } from "../core/symbol-rotation";
import { now } from "../core/crypto";
import { ApiError } from "../core/http";
import { parseIl2CppLineMap } from "../core/il2cpp-map";
import { readStreamWithLimit } from "../core/sentry-envelope";
import { parseSourceMapV3 } from "../core/sourcemap";
import {
  extractSymbolUploadBearerToken,
  fetchInternalProjectSymbol,
  normalizeDebugIdKey,
  verifySymbolProxyToken,
  verifySymbolUploadToken,
} from "../core/symbol-proxy";
import type { AppEnv, Bindings } from "../types";

export const CHUNK_SIZE_BYTES = 8 * 1024 * 1024;
export const CHUNK_MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
export const CHUNK_MAX_REQUEST_DECOMPRESSED_BYTES = 32 * 1024 * 1024;
export const CHUNKS_PER_REQUEST = 64;
export const CHUNK_MAX_REQUEST_BYTES = 32 * 1024 * 1024;
export const DIRECT_DIF_MAX_BYTES = 50 * 1024 * 1024;
export const ASSEMBLE_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const JSON_SYMBOL_MAX_BYTES = 20 * 1024 * 1024;
export const DIF_JSON_API_MAX_BYTES = 256 * 1024;
export const ASSEMBLE_MAX_FILES = 20;
export const BREAKPAD_GZIP_HEADER_MAX_BYTES = 16 * 1024;
export const BREAKPAD_GZIP_MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

const SHA1_RE = /^[a-f0-9]{40}$/u;
const SAFE_DEBUG_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const utf8Encoder = new TextEncoder();
const MAX_MULTIPART_PARTS = 128;
const MAX_MULTIPART_PART_HEADER_BYTES = 16 * 1024;

export type SymbolRouteHelpers = {
  assertNotStopped: (env: Bindings) => void;
};

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function gunzipBounded(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(bytes as BufferSource);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("gzip"));

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(413, "CHUNK_TOO_LARGE", "チャンクの展開サイズが上限を超えています。");
      }
      chunks.push(value);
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
  return out;
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export async function streamGunzipHead(
  bytes: Uint8Array,
  maxBytes = BREAKPAD_GZIP_HEADER_MAX_BYTES,
  maxDecompressedBytes = BREAKPAD_GZIP_MAX_DECOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (!isGzipBytes(bytes)) {
    throw new ApiError(400, "INVALID_GZIP", "有効な gzip データではありません。");
  }
  const safeMaxBytes = Math.max(1, Math.trunc(maxBytes));
  const safeMaxDecompressed = Math.max(safeMaxBytes, Math.trunc(maxDecompressedBytes));
  const sliceSize = 16 * 1024;
  let offset = 0;

  const compressedStream = new ReadableStream<BufferSource>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.byteLength, offset + sliceSize);
      controller.enqueue(bytes.subarray(offset, end) as BufferSource);
      offset = end;
    },
  });

  const reader = compressedStream
    .pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<BufferSource, Uint8Array>)
    .getReader();

  const headChunks: Uint8Array[] = [];
  let headTotal = 0;
  let totalDecompressed = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalDecompressed += value.byteLength;
      if (totalDecompressed > safeMaxDecompressed) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(
          413,
          "DEBUG_FILE_TOO_LARGE",
          `gzip 展開後のシンボルサイズが上限（${Math.round(safeMaxDecompressed / (1024 * 1024))}MiB）を超えています。`,
        );
      }
      if (headTotal < safeMaxBytes) {
        const take = Math.min(safeMaxBytes - headTotal, value.byteLength);
        headChunks.push(value.slice(0, take));
        headTotal += take;
      }
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, "INVALID_GZIP", "gzip データの展開に失敗しました。");
  } finally {
    reader.releaseLock();
  }

  if (totalDecompressed === 0 || headTotal === 0) {
    throw new ApiError(400, "INVALID_GZIP", "gzip データが空または破損しています。");
  }

  if (headChunks.length === 1) return headChunks[0]!;
  const out = new Uint8Array(headTotal);
  let pos = 0;
  for (const chunk of headChunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, fromIndex = 0): number {
  const nLen = needle.byteLength;
  if (nLen === 0 || fromIndex < 0 || fromIndex + nLen > haystack.byteLength) return -1;
  const first = needle[0]!;
  const maxStart = haystack.byteLength - nLen;
  let pos = fromIndex;
  while (pos <= maxStart) {
    const idx = haystack.indexOf(first, pos);
    if (idx === -1 || idx > maxStart) return -1;
    let matched = true;
    for (let i = 1; i < nLen; i += 1) {
      if (haystack[idx + i] !== needle[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return idx;
    pos = idx + 1;
  }
  return -1;
}

function unescapeQuotedParam(raw: string): string {
  return raw.replace(/\\(.)/gu, "$1");
}

function parseContentDispositionParams(headerValue: string): {
  name?: string;
  filename?: string;
} {
  const nameMatch = /(?:^|;\s*)name=(?:"((?:\\.|[^"\\])*)"|([^;\s"]+))/iu.exec(headerValue);
  const name = nameMatch
    ? (nameMatch[1] !== undefined ? unescapeQuotedParam(nameMatch[1]) : nameMatch[2])
    : undefined;

  let filename: string | undefined;
  const filenameExtMatch = /(?:^|;\s*)filename\*=[^']*'[^']*'([^;\s]+)/iu.exec(headerValue);
  if (filenameExtMatch?.[1]) {
    try {
      filename = decodeURIComponent(filenameExtMatch[1]);
    } catch {
      filename = filenameExtMatch[1];
    }
  }
  if (filename === undefined) {
    const filenameMatch = /(?:^|;\s*)filename=(?:"((?:\\.|[^"\\])*)"|([^;\s"]+))/iu.exec(headerValue);
    if (filenameMatch) {
      filename = filenameMatch[1] !== undefined ? unescapeQuotedParam(filenameMatch[1]) : filenameMatch[2];
    }
  }
  return { name, filename };
}

function parseRawMultipartFormData(rawBodyBytes: Uint8Array, rawContentType: string): FormData {
  const boundaryMatch = /;\s*boundary=(?:"([^"\r\n]{1,70})"|([^\s;"\r\n]{1,70}))/iu.exec(rawContentType);
  const boundary = (boundaryMatch?.[1] ?? boundaryMatch?.[2] ?? "").trim();
  if (!boundary) {
    throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の boundary 指定が不正です。");
  }

  const delimiter = utf8Encoder.encode(`--${boundary}`);
  const firstIdx = indexOfBytes(rawBodyBytes, delimiter, 0);
  if (firstIdx === -1) {
    throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の境界が見つかりません。");
  }

  const afterFirst = firstIdx + delimiter.byteLength;
  const usesCrlf = rawBodyBytes[afterFirst] === 0x0d && rawBodyBytes[afterFirst + 1] === 0x0a;
  const eol = usesCrlf ? new Uint8Array([0x0d, 0x0a]) : new Uint8Array([0x0a]);
  const headerSep = usesCrlf ? new Uint8Array([0x0d, 0x0a, 0x0d, 0x0a]) : new Uint8Array([0x0a, 0x0a]);
  const nextDelimiter = new Uint8Array(eol.byteLength + delimiter.byteLength);
  nextDelimiter.set(eol, 0);
  nextDelimiter.set(delimiter, eol.byteLength);

  const form = new FormData();
  let cursor = afterFirst;
  let partCount = 0;
  let closed = false;

  while (cursor < rawBodyBytes.byteLength) {
    if (rawBodyBytes[cursor] === 0x2d && rawBodyBytes[cursor + 1] === 0x2d) {
      closed = true;
      break;
    }
    if (usesCrlf) {
      if (rawBodyBytes[cursor] !== 0x0d || rawBodyBytes[cursor + 1] !== 0x0a) {
        throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の形式が不正です。");
      }
      cursor += 2;
    } else {
      if (rawBodyBytes[cursor] !== 0x0a) {
        throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の形式が不正です。");
      }
      cursor += 1;
    }

    partCount += 1;
    if (partCount > MAX_MULTIPART_PARTS) {
      throw new ApiError(413, "TOO_MANY_MULTIPART_PARTS", "multipart/form-data のパート数が上限を超えています。");
    }

    const headerEnd = indexOfBytes(rawBodyBytes, headerSep, cursor);
    if (headerEnd === -1 || headerEnd - cursor > MAX_MULTIPART_PART_HEADER_BYTES) {
      throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data のパートヘッダが不正です。");
    }
    const headerText = utf8Decoder.decode(rawBodyBytes.subarray(cursor, headerEnd));
    const bodyStart = headerEnd + headerSep.byteLength;
    const nextIdx = indexOfBytes(rawBodyBytes, nextDelimiter, bodyStart);
    if (nextIdx === -1) {
      throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の終端境界が見つかりません。");
    }
    const bodySlice = rawBodyBytes.subarray(bodyStart, nextIdx);
    cursor = nextIdx + nextDelimiter.byteLength;

    let disposition = "";
    let partContentType = "";
    for (const line of headerText.split(/\r?\n/u)) {
      const colonIdx = line.indexOf(":");
      if (colonIdx <= 0) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const value = line.slice(colonIdx + 1).trim();
      if (key === "content-disposition") disposition = value;
      else if (key === "content-type") partContentType = value;
    }
    if (!disposition) {
      throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data に Content-Disposition がありません。");
    }
    const { name, filename } = parseContentDispositionParams(disposition);
    if (!name) {
      throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の name パラメータがありません。");
    }

    const isBinaryPart = filename !== undefined
      || (partContentType.length > 0 && !partContentType.toLowerCase().startsWith("text/"));
    if (isBinaryPart) {
      form.append(
        name,
        new File([bodySlice as BlobPart], filename || "upload.bin", {
          type: partContentType || "application/octet-stream",
        }),
      );
    } else {
      form.append(name, utf8Decoder.decode(bodySlice));
    }
  }

  if (!closed || partCount === 0) {
    throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の解析に失敗しました。");
  }
  return form;
}

export async function parseMultipartFormDataTolerant(
  rawBodyBytes: Uint8Array,
  rawContentType: string,
): Promise<FormData> {
  try {
    return await new Response(rawBodyBytes as BodyInit, {
      headers: { "Content-Type": rawContentType },
    }).formData();
  } catch {
    return parseRawMultipartFormData(rawBodyBytes, rawContentType);
  }
}

function validateSafeDebugId(raw: string): string {
  const trimmed = raw.trim();
  if (!SAFE_DEBUG_ID_RE.test(trimmed) || trimmed.includes("..") || trimmed.startsWith(".")) {
    throw new ApiError(422, "INVALID_DEBUG_ID", "debugId の形式が不正です。");
  }
  return trimmed;
}

function cleanMetadataText(raw: string, maxLen: number): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/gu, "").trim().slice(0, maxLen);
}

function cleanAsciiMeta(raw: string, maxLen: number): string {
  return cleanMetadataText(raw, maxLen).replace(/[^\x20-\x7e]/gu, "_");
}

export function parseBreakpadHeader(text: string): {
  arch: string;
  debugId: string;
  objectName: string;
  codeId?: string;
} | null {
  const lines = text.split(/\r?\n/u, 32);
  const firstLine = lines[0]?.trim() ?? "";
  const match = /^MODULE\s+\S+\s+(\S+)\s+([A-Fa-f0-9-]{8,64})\s+(.+)$/u.exec(firstLine);
  if (!match) return null;
  let codeId: string | undefined;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? "";
    if (!line) continue;
    if (/^(?:FILE|FUNC|PUBLIC|STACK)\b/u.test(line)) break;
    const codeIdMatch = /^INFO\s+CODE_ID\s+([A-Fa-f0-9-]{4,64})(?:\s+.*)?$/iu.exec(line);
    if (codeIdMatch) {
      codeId = codeIdMatch[1]!.toLowerCase();
      break;
    }
  }
  return {
    arch: cleanMetadataText(match[1]!, 32),
    debugId: match[2]!.toLowerCase(),
    objectName: cleanMetadataText(match[3]!, 200),
    ...(codeId ? { codeId } : {}),
  };
}

export type DetectedDebugFileFormat = {
  fileType: DebugFileType;
  extractedDebugId?: string;
  extractedCodeId?: string;
  extractedArch?: string;
  extractedObjectName?: string;
};

export function detectDebugFileFormat(
  bytes: Uint8Array,
  filename: string,
  declaredType?: string,
): DetectedDebugFileFormat {
  const lowerName = filename.toLowerCase();
  const explicit = declaredType && (DEBUG_FILE_TYPES as readonly string[]).includes(declaredType)
    ? (declaredType as DebugFileType)
    : null;

  if (bytes.byteLength >= 24) {
    const headAscii = utf8Decoder.decode(bytes.subarray(0, 28));
    if (headAscii.startsWith("Microsoft C/C++ MSF 7.00")) {
      return { fileType: "pdb" };
    }
  }
  if (bytes.byteLength >= 4) {
    if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
      return { fileType: "elf" };
    }
    const u32be = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
    if (
      u32be === 0xcffaedfe
      || u32be === 0xfeedfacf
      || u32be === 0xcefaedfe
      || u32be === 0xfeedface
      || u32be === 0xcafebabe
      || u32be === 0xbebafeca
    ) {
      return { fileType: "dsym" };
    }
    if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
      return { fileType: "pe" };
    }
  }

  const headText = utf8Decoder.decode(bytes.subarray(0, Math.min(bytes.byteLength, BREAKPAD_GZIP_HEADER_MAX_BYTES)));
  if (headText.startsWith("MODULE ")) {
    const bp = parseBreakpadHeader(headText);
    return {
      fileType: "breakpad",
      ...(bp
        ? {
            extractedDebugId: bp.debugId,
            ...(bp.codeId ? { extractedCodeId: bp.codeId } : {}),
            extractedArch: bp.arch,
            extractedObjectName: bp.objectName,
          }
        : {}),
    };
  }

  if (
    explicit === "il2cpp_map"
    || lowerName.includes("linenumbermappings")
    || lowerName.endsWith(".il2cpp.json")
  ) {
    if (bytes.byteLength > JSON_SYMBOL_MAX_BYTES) {
      throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "IL2CPP マップは 20MiB 以下にしてください。");
    }
    const fullText = utf8Decoder.decode(bytes);
    parseIl2CppLineMap(fullText);
    return { fileType: "il2cpp_map" };
  }

  if (explicit === "sourcemap" || lowerName.endsWith(".map") || lowerName.endsWith(".js.map")) {
    if (bytes.byteLength > JSON_SYMBOL_MAX_BYTES) {
      throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "Source Map は 20MiB 以下にしてください。");
    }
    const fullText = utf8Decoder.decode(bytes);
    const parsed = parseSourceMapV3(fullText);
    return { fileType: "sourcemap", ...(parsed.debugId ? { extractedDebugId: parsed.debugId } : {}) };
  }

  const trimmedHead = headText.trimStart();
  if (trimmedHead.startsWith("{")) {
    if (bytes.byteLength > JSON_SYMBOL_MAX_BYTES) {
      throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "JSON 形式のシンボルは 20MiB 以下にしてください。");
    }
    const fullText = utf8Decoder.decode(bytes);
    try {
      const parsedMap = parseSourceMapV3(fullText);
      return { fileType: "sourcemap", ...(parsedMap.debugId ? { extractedDebugId: parsedMap.debugId } : {}) };
    } catch {
      try {
        parseIl2CppLineMap(fullText);
        return { fileType: "il2cpp_map" };
      } catch {
      }
    }
  }

  if (explicit) return { fileType: explicit };
  if (lowerName.endsWith(".pdb")) return { fileType: "pdb" };
  if (lowerName.endsWith(".sym")) return { fileType: "breakpad" };
  if (lowerName.endsWith(".dsym") || lowerName.endsWith(".dwarf")) return { fileType: "dsym" };
  if (lowerName.endsWith(".so") || lowerName.endsWith(".elf") || lowerName.endsWith(".debug")) return { fileType: "elf" };
  if (lowerName.endsWith(".dll") || lowerName.endsWith(".exe")) return { fileType: "pe" };
  if (lowerName.endsWith(".txt") && lowerName.includes("mapping")) return { fileType: "proguard" };

  throw new ApiError(422, "UNSUPPORTED_DEBUG_FILE", "対応していないデバッグシンボル形式です。");
}

async function detectDebugFileFormatOrGzip(
  bytes: Uint8Array,
  filename: string,
  declaredType?: string,
): Promise<DetectedDebugFileFormat> {
  const lowerName = filename.toLowerCase();
  if (isGzipBytes(bytes)) {
    const headBytes = await streamGunzipHead(bytes, BREAKPAD_GZIP_HEADER_MAX_BYTES);
    const headText = utf8Decoder.decode(headBytes);
    const bp = parseBreakpadHeader(headText);
    if (!bp) {
      throw new ApiError(
        422,
        "UNSUPPORTED_DEBUG_FILE",
        "gzip 圧縮シンボルに有効な Breakpad MODULE ヘッダが見つかりません。",
      );
    }
    return {
      fileType: "breakpad",
      extractedDebugId: bp.debugId,
      ...(bp.codeId ? { extractedCodeId: bp.codeId } : {}),
      extractedArch: bp.arch,
      extractedObjectName: bp.objectName,
    };
  }
  if (lowerName.endsWith(".sym.gz")) {
    throw new ApiError(400, "INVALID_GZIP", ".sym.gz ファイルは有効な gzip 形式である必要があります。");
  }
  return detectDebugFileFormat(bytes, filename, declaredType);
}

async function applySymbolUploadLimiter(limiter: RateLimit | undefined, key: string): Promise<void> {
  if (!limiter) return;
  let allowed = false;
  try {
    allowed = (await limiter.limit({ key })).success;
  } catch {
    throw new ApiError(503, "UPLOAD_LIMITER_UNAVAILABLE", "いまはシンボルをアップロードできません。しばらくしてからやり直してください。");
  }
  if (!allowed) {
    throw new ApiError(429, "RATE_LIMITED", "シンボルのアップロードが多すぎます。しばらくしてからやり直してください。");
  }
}

async function storeDebugFileBinary(
  env: Pick<
    Bindings,
    | "DB"
    | "CLIP_SYMBOLS"
    | "CLIP_MAX_SYMBOLS_BYTES"
    | "CLIP_PROJECT_SYMBOLS_MAX_BYTES"
    | "CLIP_DAILY_R2_PUT_LIMIT"
  >,
  scope: { circleId: string; projectId: string },
  input: {
    bytes: Uint8Array;
    name: string;
    debugId?: string;
    codeId?: string;
    fileType?: string;
    arch?: string;
    release?: string;
  },
) {
  if (input.bytes.byteLength === 0) {
    throw new ApiError(422, "EMPTY_DEBUG_FILE", "デバッグシンボルが空です。");
  }
  if (input.bytes.byteLength > DIRECT_DIF_MAX_BYTES) {
    throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "デバッグシンボルは 50MiB 以下にしてください。");
  }

  let detected: DetectedDebugFileFormat;
  try {
    detected = await detectDebugFileFormatOrGzip(input.bytes, input.name, input.fileType);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(422, "INVALID_DEBUG_FILE", err instanceof Error ? err.message : "デバッグシンボルの形式が不正です。");
  }

  const sha256 = await sha256HexBytes(input.bytes);
  const rawDebugId = input.debugId?.trim() || detected.extractedDebugId || sha256.slice(0, 32);
  const debugId = validateSafeDebugId(rawDebugId);
  const rawCodeId = input.codeId?.trim() || detected.extractedCodeId || "";
  const codeId = rawCodeId ? validateSafeDebugId(rawCodeId) : null;
  const objectName = cleanMetadataText(
    (detected.extractedObjectName || input.name).replaceAll("\\", "/").split("/").pop() || "symbol",
    200,
  );
  const release = cleanMetadataText(input.release ?? "", 100);
  const arch = cleanMetadataText(input.arch ?? detected.extractedArch ?? "", 32) || null;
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
  ).bind(scope.projectId, detected.fileType, debugId, normalizedId, debugId).first<{
    id: string;
    debug_id: string;
    size_bytes: number;
    r2_key: string;
    sha256: string;
  }>();

  const canonicalDebugId = existingRow?.debug_id ?? debugId;
  const canonicalNormalizedId = normalizeDebugIdKey(canonicalDebugId);
  const r2Key = detected.fileType === "sourcemap"
    ? `symbols/${scope.projectId}/sourcemap/${canonicalDebugId}.map`
    : `symbols/${scope.projectId}/difs/${canonicalNormalizedId}/${detected.fileType}`;
  const existingSize = Math.max(0, Number(existingRow?.size_bytes ?? 0));

  await planAndRotateProjectSymbols(env, {
    projectId: scope.projectId,
    incomingBytes: input.bytes.byteLength,
    existingSize,
    excludeDebugFileId: existingRow?.id ?? null,
    incomingRelease: release,
    projectMaxBytes,
    globalMaxBytes,
    preserveR2Key: r2Key,
  });

  const deltaBytes = Math.max(0, input.bytes.byteLength - existingSize);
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
    && existingSize === input.bytes.byteLength,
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
        await env.CLIP_SYMBOLS.put(r2Key, input.bytes as BufferSource, {
          httpMetadata: {
            contentType: detected.fileType === "sourcemap" || detected.fileType === "il2cpp_map"
              ? "application/json; charset=utf-8"
              : "application/octet-stream",
          },
          customMetadata: {
            projectId: scope.projectId,
            debugId: canonicalDebugId,
            fileType: detected.fileType,
            objectName: cleanAsciiMeta(objectName, 200),
            release: cleanAsciiMeta(release, 100),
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
        arch = COALESCE(excluded.arch, debug_files.arch),
        object_name = excluded.object_name,
        release = CASE WHEN excluded.release <> '' THEN excluded.release ELSE debug_files.release END,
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
      detected.fileType,
      arch,
      objectName,
      release,
      r2Key,
      input.bytes.byteLength,
      sha256,
      uploadedAt,
    ),
    env.DB.prepare(
      "UPDATE project_settings SET last_symbol_uploaded_at = ? WHERE project_id = ?",
    ).bind(uploadedAt, scope.projectId),
  ]);

  if (existingSize > input.bytes.byteLength) {
    await releaseR2Bytes(env.DB, "symbols", existingSize - input.bytes.byteLength).catch(() => undefined);
  }

  return {
    id,
    debugId: canonicalDebugId,
    codeId,
    fileType: detected.fileType,
    arch,
    objectName,
    release,
    sizeBytes: input.bytes.byteLength,
    sha256,
    uploadedAt,
  };
}

function rejectPublicDsnAuthOnSymbolRoutes(request: Request): void {
  const sentryAuth = request.headers.get("X-Sentry-Auth");
  const auth = request.headers.get("Authorization") ?? "";
  if (sentryAuth) {
    throw new ApiError(403, "DSN_KEY_FORBIDDEN", "公開 DSN キーではシンボル操作を実行できません。");
  }
  if (/^Bearer\s+(?:clip_tok_|[a-f0-9]{32}$)/iu.test(auth.trim())) {
    throw new ApiError(403, "DSN_KEY_FORBIDDEN", "公開送信キーではシンボル操作を実行できません。");
  }
}

const difCheckSchema = z.object({
  debug_ids: z.array(z.string().min(1).max(128)).max(500),
}).strict();

const difAssembleFileSchema = z.object({
  name: z.string().min(1).max(255),
  chunks: z.array(z.string().regex(SHA1_RE)).min(1).max(CHUNKS_PER_REQUEST),
  debug_id: z.string().min(1).max(128).optional(),
  code_id: z.string().min(1).max(128).optional(),
  file_type: z.enum(DEBUG_FILE_TYPES).optional(),
  arch: z.string().min(1).max(32).optional(),
  release: z.string().max(100).optional(),
}).strict();

const difAssembleSchema = z.record(
  z.string().regex(SHA1_RE),
  difAssembleFileSchema,
).refine((obj) => Object.keys(obj).length >= 1 && Object.keys(obj).length <= ASSEMBLE_MAX_FILES, "1〜20件まで指定できます。");

async function readBoundedRequestBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", `送信サイズが上限（${Math.round(maxBytes / (1024 * 1024))}MiB）を超えています。`);
  }
  if (!request.body) return new Uint8Array(0);
  return readStreamWithLimit(request.body, maxBytes, request.signal);
}

async function readBoundedSymbolJson(request: Request): Promise<unknown> {
  if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new ApiError(415, "JSON_REQUIRED", "Content-Type: application/json が必要です。");
  }
  return readBoundedJson(request, DIF_JSON_API_MAX_BYTES, request.signal);
}

async function authorizeSentryCliCircle(
  c: Context<AppEnv>,
  circleIdParam: string,
): Promise<{ circleId: string; ownerId: string }> {
  const parsedCircle = z.uuid().safeParse(circleIdParam);
  if (!parsedCircle.success) {
    throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  }
  const uploadBearer = !c.req.header("Cookie") ? extractSymbolUploadBearerToken(c.req.raw) : null;
  if (!uploadBearer) {
    throw new ApiError(401, "AUTHENTICATION_REQUIRED", "シンボルアップロード用トークンが必要です。");
  }
  const verified = await verifySymbolUploadToken(c.env, uploadBearer, { circleId: parsedCircle.data });
  return { circleId: verified.circleId, ownerId: verified.projectId };
}

async function authorizeSentryCliProject(
  c: Context<AppEnv>,
  circleIdParam: string,
  projectIdParam: string,
): Promise<{ circleId: string; projectId: string }> {
  const parsedCircle = z.uuid().safeParse(circleIdParam);
  const parsedProject = z.uuid().safeParse(projectIdParam);
  if (!parsedCircle.success) {
    throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  }
  if (!parsedProject.success) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
  }
  const uploadBearer = !c.req.header("Cookie") ? extractSymbolUploadBearerToken(c.req.raw) : null;
  if (!uploadBearer) {
    throw new ApiError(401, "AUTHENTICATION_REQUIRED", "シンボルアップロード用トークンが必要です。");
  }
  const verified = await verifySymbolUploadToken(c.env, uploadBearer, {
    circleId: parsedCircle.data,
    projectId: parsedProject.data,
  });
  return { circleId: verified.circleId, projectId: verified.projectId };
}

export function registerSymbolRoutes(app: Hono<AppEnv>, helpers: SymbolRouteHelpers): void {
  app.get("/internal/symbols/:projectId/*", async (c) => {
    helpers.assertNotStopped(c.env);
    const parsedProjectId = z.uuid().safeParse(c.req.param("projectId"));
    if (!parsedProjectId.success) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
    }
    const token = c.req.header("X-Clip-Symbol-Token");
    await verifySymbolProxyToken(c.env, parsedProjectId.data, token);

    const prefix = `/internal/symbols/${c.req.param("projectId")}/`;
    const fullPath = new URL(c.req.url).pathname;
    const rawSubpath = fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : "";
    const symbol = await fetchInternalProjectSymbol(c.env, parsedProjectId.data, rawSubpath);
    return new Response(symbol.body, {
      status: 200,
      headers: {
        "Content-Type": symbol.contentType,
        "Content-Length": String(symbol.sizeBytes),
        "Cache-Control": "private, no-store",
        "Cloudflare-CDN-Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  for (const path of [
    "/api/0/organizations/:circleId/chunk-upload",
    "/api/0/organizations/:circleId/chunk-upload/",
  ] as const) {
    app.get(path, async (c) => {
      helpers.assertNotStopped(c.env);
      rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
      const { circleId } = await authorizeSentryCliCircle(c, c.req.param("circleId") ?? "");
      const origin = c.env.APP_ORIGIN.replace(/\/+$/u, "");
      return c.json({
        url: `${origin}/api/0/organizations/${encodeURIComponent(circleId)}/chunk-upload/`,
        chunkSize: CHUNK_SIZE_BYTES,
        chunksPerRequest: CHUNKS_PER_REQUEST,
        maxFileSize: DIRECT_DIF_MAX_BYTES,
        maxRequestSize: CHUNK_MAX_REQUEST_BYTES,
        concurrency: 4,
        hashAlgorithm: "sha1",
        compression: ["gzip"],
        accept: ["debug_files", "release_files"],
      });
    });

    app.post(path, async (c) => {
      helpers.assertNotStopped(c.env);
      rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
      const { ownerId } = await authorizeSentryCliCircle(c, c.req.param("circleId") ?? "");
      await applySymbolUploadLimiter(c.env.SYMBOL_UPLOAD_LIMITER, ownerId);
      return handleChunkUpload(c.env, c.req.raw, ownerId);
    });
  }

  for (const path of [
    "/api/0/projects/:circleId/:projectId/files/difs/check",
    "/api/0/projects/:circleId/:projectId/files/difs/check/",
  ] as const) {
    app.post(path, async (c) => {
      helpers.assertNotStopped(c.env);
      rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
      const { circleId, projectId } = await authorizeSentryCliProject(
        c,
        c.req.param("circleId") ?? "",
        c.req.param("projectId") ?? "",
      );

      const rawBody = await readBoundedSymbolJson(c.req.raw);
      const parsed = difCheckSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ApiError(422, "VALIDATION_ERROR", "debug_ids を確認してください。");
      }

      const existingRows = (await c.env.DB.prepare(
        `SELECT id, debug_id, code_id, file_type, arch, object_name, release, size_bytes, sha256, uploaded_at
         FROM debug_files WHERE project_id = ? AND circle_id = ?`,
      ).bind(projectId, circleId).all<{
        id: string;
        debug_id: string;
        code_id: string | null;
        file_type: DebugFileType;
        arch: string | null;
        object_name: string;
        release: string;
        size_bytes: number;
        sha256: string;
        uploaded_at: number;
      }>()).results;

      const byNorm = new Map(existingRows.map((r) => [normalizeDebugIdKey(r.debug_id), r]));
      const missing: string[] = [];
      const found: Record<string, unknown> = {};
      for (const id of parsed.data.debug_ids) {
        const hit = byNorm.get(normalizeDebugIdKey(id));
        if (hit) {
          found[id] = {
            id: hit.id,
            debugId: hit.debug_id,
            fileType: hit.file_type,
            objectName: hit.object_name,
            sizeBytes: hit.size_bytes,
          };
        } else {
          missing.push(id);
        }
      }
      return c.json({ missing, found });
    });
  }

  for (const path of [
    "/api/0/projects/:circleId/:projectId/files/difs/assemble",
    "/api/0/projects/:circleId/:projectId/files/difs/assemble/",
  ] as const) {
    app.post(path, async (c) => {
      helpers.assertNotStopped(c.env);
      rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
      const { circleId, projectId } = await authorizeSentryCliProject(
        c,
        c.req.param("circleId") ?? "",
        c.req.param("projectId") ?? "",
      );
      await applySymbolUploadLimiter(c.env.SYMBOL_UPLOAD_LIMITER, projectId);

      const rawBody = await readBoundedSymbolJson(c.req.raw);
      const parsed = difAssembleSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ApiError(422, "VALIDATION_ERROR", "assemble リクエストの形式を確認してください。");
      }
      if (!c.env.CLIP_SYMBOLS) {
        throw new ApiError(503, "SYMBOL_STORAGE_UNAVAILABLE", "シンボルストレージが利用できません。");
      }

      const results: Record<string, unknown> = {};
      const succeededChunks = new Map<string, { sha1: string; r2Key: string; sizeBytes: number; projectId: string }>();
      const retainedSha1s = new Set<string>();
      let cumulativeAssembledBytes = 0;

      for (const [expectedSha1, spec] of Object.entries(parsed.data)) {
        const markRetained = () => {
          for (const chunkSha1 of spec.chunks) retainedSha1s.add(chunkSha1);
        };
        const chunkMetas: Array<{ r2Key: string; sizeBytes: number; sha1: string; projectId: string }> = [];
        const missingChunks: string[] = [];
        let totalBytes = 0;

        for (const chunkSha1 of spec.chunks) {
          const chunkRow = await c.env.DB.prepare(
            `SELECT project_id, r2_key, size_bytes FROM symbol_upload_chunks
             WHERE sha1 = ? AND project_id IN (?, ?)
             ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END, uploaded_at DESC LIMIT 1`,
          ).bind(chunkSha1, projectId, circleId, projectId).first<{
            project_id: string;
            r2_key: string;
            size_bytes: number;
          }>();

          if (!chunkRow) {
            missingChunks.push(chunkSha1);
            continue;
          }
          const chunkSize = Number(chunkRow.size_bytes);
          if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
            missingChunks.push(chunkSha1);
            continue;
          }
          totalBytes += chunkSize;
          if (totalBytes > DIRECT_DIF_MAX_BYTES) {
            results[expectedSha1] = {
              state: "error",
              missingChunks: [],
              detail: "Assembled file exceeds 50MiB limit",
            };
            break;
          }
          chunkMetas.push({
            r2Key: chunkRow.r2_key,
            sizeBytes: chunkSize,
            sha1: chunkSha1,
            projectId: chunkRow.project_id,
          });
        }

        if (results[expectedSha1]) {
          markRetained();
          continue;
        }
        if (missingChunks.length > 0) {
          results[expectedSha1] = { state: "not_found", missingChunks, detail: null };
          markRetained();
          continue;
        }
        if (cumulativeAssembledBytes + totalBytes > ASSEMBLE_MAX_TOTAL_BYTES) {
          results[expectedSha1] = {
            state: "error",
            missingChunks: [],
            detail: "Total assemble size per request exceeds 64MiB limit",
          };
          markRetained();
          continue;
        }
        cumulativeAssembledBytes += totalBytes;

        const assembled = new Uint8Array(totalBytes);
        let offset = 0;
        let sizeMismatch = false;
        for (const meta of chunkMetas) {
          const obj = await c.env.CLIP_SYMBOLS.get(meta.r2Key);
          if (!obj) {
            missingChunks.push(meta.sha1);
            continue;
          }
          const buf = new Uint8Array(await obj.arrayBuffer());
          if (buf.byteLength !== meta.sizeBytes || offset + buf.byteLength > totalBytes) {
            sizeMismatch = true;
            break;
          }
          assembled.set(buf, offset);
          offset += buf.byteLength;
        }

        if (missingChunks.length > 0) {
          results[expectedSha1] = { state: "not_found", missingChunks, detail: null };
          markRetained();
          continue;
        }
        if (sizeMismatch || offset !== totalBytes) {
          results[expectedSha1] = {
            state: "error",
            missingChunks: [],
            detail: "Chunk size verification failed",
          };
          markRetained();
          continue;
        }

        const actualSha1 = await sha1Hex(assembled);
        if (actualSha1 !== expectedSha1) {
          results[expectedSha1] = {
            state: "error",
            missingChunks: [],
            detail: `SHA-1 checksum mismatch (expected ${expectedSha1}, got ${actualSha1})`,
          };
          markRetained();
          continue;
        }

        try {
          const dif = await storeDebugFileBinary(c.env, { circleId, projectId }, {
            bytes: assembled,
            name: spec.name,
            debugId: spec.debug_id,
            codeId: spec.code_id,
            fileType: spec.file_type,
            arch: spec.arch,
            release: spec.release,
          });
          results[expectedSha1] = { state: "ok", missingChunks: [], detail: null, dif };
          for (const meta of chunkMetas) {
            succeededChunks.set(`${meta.projectId}:${meta.sha1}`, meta);
          }
        } catch (err) {
          results[expectedSha1] = {
            state: "error",
            missingChunks: [],
            detail: err instanceof ApiError ? err.message : "シンボルの結合に失敗しました。",
          };
          markRetained();
        }
      }

      const deletableChunks = [...succeededChunks.values()].filter((meta) => !retainedSha1s.has(meta.sha1));
      if (deletableChunks.length > 0) {
        try {
          const uniqueKeys = [...new Set(deletableChunks.map((m) => m.r2Key))];
          if (uniqueKeys.length > 0) {
            await c.env.CLIP_SYMBOLS.delete(uniqueKeys);
          }
          let releasedBytes = 0;
          for (let i = 0; i < deletableChunks.length; i += 50) {
            const slice = deletableChunks.slice(i, i + 50);
            const batchRes = await c.env.DB.batch(
              slice.map((m) =>
                c.env.DB.prepare(
                  "DELETE FROM symbol_upload_chunks WHERE sha1 = ? AND project_id = ?",
                ).bind(m.sha1, m.projectId),
              ),
            );
            for (let j = 0; j < slice.length; j += 1) {
              const changes = Number(batchRes[j]?.meta?.changes ?? 0);
              if (changes > 0) {
                releasedBytes += slice[j]!.sizeBytes * changes;
              }
            }
          }
          if (releasedBytes > 0) {
            await releaseR2Bytes(c.env.DB, "symbols", releasedBytes).catch(() => undefined);
          }
        } catch (err) {
          console.error(JSON.stringify({
            event: "clip_assemble_chunk_cleanup_failed",
            projectId,
            error: err instanceof Error ? err.message : String(err),
          }));
        }
      }

      return c.json(results);
    });
  }

  app.post("/api/v1/projects/:projectId/symbols/dif", async (c) => {
    helpers.assertNotStopped(c.env);
    rejectPublicDsnAuthOnSymbolRoutes(c.req.raw);
    const parsedProject = z.uuid().safeParse(c.req.param("projectId") ?? "");
    if (!parsedProject.success) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
    }

    const uploadBearer = !c.req.header("Cookie") ? extractSymbolUploadBearerToken(c.req.raw) : null;
    if (!uploadBearer) {
      throw new ApiError(401, "AUTHENTICATION_REQUIRED", "シンボルアップロード用トークンが必要です。");
    }
    const verified = await verifySymbolUploadToken(c.env, uploadBearer, {
      projectId: parsedProject.data,
    });
    const circleId = verified.circleId;
    const projectId = verified.projectId;
    await applySymbolUploadLimiter(c.env.SYMBOL_UPLOAD_LIMITER, projectId);

    const rawCt = c.req.header("Content-Type") ?? "";
    const ct = rawCt.toLowerCase();
    const rawBodyBytes = await readBoundedRequestBytes(c.req.raw, DIRECT_DIF_MAX_BYTES + 1024 * 1024);

    let bytes: Uint8Array;
    let name = c.req.query("name")?.trim() || c.req.query("objectName")?.trim() || "symbol.bin";
    let fileType = c.req.query("fileType")?.trim() || undefined;
    let debugId = c.req.query("debugId")?.trim() || undefined;
    let codeId = c.req.query("codeId")?.trim() || undefined;
    let arch = c.req.query("arch")?.trim() || undefined;
    let release = c.req.query("release")?.trim() || "";

    if (ct.includes("multipart/form-data")) {
      const form = await parseMultipartFormDataTolerant(rawBodyBytes, rawCt);
      const fileEntry = form.get("file");
      if (!(fileEntry instanceof File)) {
        throw new ApiError(422, "FILE_REQUIRED", "file フィールドにシンボルファイルを指定してください。");
      }
      if (fileEntry.size > DIRECT_DIF_MAX_BYTES) {
        throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "デバッグシンボルは 50MiB 以下にしてください。");
      }
      bytes = new Uint8Array(await fileEntry.arrayBuffer());
      name = (typeof form.get("name") === "string" && String(form.get("name")).trim()) || fileEntry.name || name;
      if (typeof form.get("fileType") === "string" && String(form.get("fileType")).trim()) fileType = String(form.get("fileType")).trim();
      if (typeof form.get("debugId") === "string" && String(form.get("debugId")).trim()) debugId = String(form.get("debugId")).trim();
      if (typeof form.get("codeId") === "string" && String(form.get("codeId")).trim()) codeId = String(form.get("codeId")).trim();
      if (typeof form.get("arch") === "string" && String(form.get("arch")).trim()) arch = String(form.get("arch")).trim();
      if (typeof form.get("release") === "string") release = String(form.get("release")).trim();
    } else {
      if (rawBodyBytes.byteLength > DIRECT_DIF_MAX_BYTES) {
        throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "デバッグシンボルは 50MiB 以下にしてください。");
      }
      bytes = rawBodyBytes;
    }

    const uploaded = await storeDebugFileBinary(c.env, { circleId, projectId }, {
      bytes,
      name,
      fileType,
      debugId,
      codeId,
      arch,
      release,
    });
    return c.json({ data: uploaded }, 201);
  });
}

async function handleChunkUpload(
  env: Bindings,
  request: Request,
  scopeOwnerId: string,
): Promise<Response> {
  if (!env.CLIP_SYMBOLS) {
    throw new ApiError(503, "SYMBOL_STORAGE_UNAVAILABLE", "シンボルストレージが利用できません。");
  }
  const rawCt = request.headers.get("Content-Type") ?? "";
  if (!rawCt.toLowerCase().includes("multipart/form-data")) {
    throw new ApiError(415, "MULTIPART_REQUIRED", "multipart/form-data で送信してください。");
  }
  const rawBodyBytes = await readBoundedRequestBytes(request, CHUNK_MAX_REQUEST_BYTES);
  const form = await parseMultipartFormDataTolerant(rawBodyBytes, rawCt);

  const uploaded: Array<{ sha1: string; sizeBytes: number }> = [];
  let count = 0;
  let totalDecompressedBytes = 0;

  for (const [fieldName, entry] of form.entries()) {
    if (!(entry instanceof File)) continue;
    if (fieldName !== "file" && fieldName !== "file_gzip") continue;
    count += 1;
    if (count > CHUNKS_PER_REQUEST) {
      throw new ApiError(413, "TOO_MANY_CHUNKS", `1リクエストあたり最大 ${CHUNKS_PER_REQUEST} チャンクまでです。`);
    }
    const rawBytes = new Uint8Array(await entry.arrayBuffer());
    const remainingBudget = CHUNK_MAX_REQUEST_DECOMPRESSED_BYTES - totalDecompressedBytes;
    const perChunkCap = Math.min(CHUNK_MAX_DECOMPRESSED_BYTES, remainingBudget);
    if (perChunkCap <= 0) {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "1リクエストあたりの展開後チャンク合計が上限（32MiB）を超えています。");
    }
    const bytes = fieldName === "file_gzip"
      ? await gunzipBounded(rawBytes, perChunkCap)
      : rawBytes;
    if (bytes.byteLength === 0 || bytes.byteLength > perChunkCap) {
      throw new ApiError(413, "CHUNK_TOO_LARGE", "チャンクサイズが不正または上限超過です。");
    }
    totalDecompressedBytes += bytes.byteLength;

    const sha1 = await sha1Hex(bytes);
    const r2Key = `chunks/${scopeOwnerId}/${sha1}`;
    const projectMaxBytes = parsePositiveIntEnv(env.CLIP_PROJECT_SYMBOLS_MAX_BYTES, DEFAULT_PROJECT_SYMBOLS_MAX_BYTES);
    const globalMaxBytes = parsePositiveIntEnv(env.CLIP_MAX_SYMBOLS_BYTES, DEFAULT_MAX_SYMBOLS_BYTES);
    const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);

    const [existingChunkRow, debugTotalRow, chunkTotalRow] = await env.DB.batch([
      env.DB.prepare(
        "SELECT size_bytes FROM symbol_upload_chunks WHERE project_id = ? AND sha1 = ?",
      ).bind(scopeOwnerId, sha1),
      env.DB.prepare(
        "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM debug_files WHERE project_id = ?",
      ).bind(scopeOwnerId),
      env.DB.prepare(
        "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM symbol_upload_chunks WHERE project_id = ?",
      ).bind(scopeOwnerId),
    ]);
    const existingChunkSize = Number(((existingChunkRow?.results ?? [])[0] as { size_bytes?: number } | undefined)?.size_bytes ?? 0);
    const debugTotal = Number(((debugTotalRow?.results ?? [])[0] as { total_bytes?: number } | undefined)?.total_bytes ?? 0);
    const chunkTotal = Number(((chunkTotalRow?.results ?? [])[0] as { total_bytes?: number } | undefined)?.total_bytes ?? 0);

    if (debugTotal + chunkTotal - existingChunkSize + bytes.byteLength > projectMaxBytes) {
      await planAndRotateProjectSymbols(env, {
        projectId: scopeOwnerId,
        incomingBytes: bytes.byteLength,
        existingSize: existingChunkSize,
        extraProjectBytes: chunkTotal,
        incomingRelease: "",
        projectMaxBytes,
        globalMaxBytes,
      });
    }

    const deltaBytes = Math.max(0, bytes.byteLength - existingChunkSize);
    let reservedDelta = 0;
    if (deltaBytes > 0) {
      const spaceOk = await reserveR2Bytes(env.DB, "symbols", deltaBytes, globalMaxBytes);
      if (!spaceOk) {
        throw new ApiError(413, "SYMBOL_STORAGE_FULL", "デバッグシンボルストレージの全体容量上限に達しています。");
      }
      reservedDelta = deltaBytes;
    }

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
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: { owner: scopeOwnerId, sha1 },
      });
      await env.DB.prepare(
        `INSERT INTO symbol_upload_chunks (project_id, sha1, r2_key, size_bytes, uploaded_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, sha1) DO UPDATE SET
           r2_key = excluded.r2_key,
           size_bytes = excluded.size_bytes,
           uploaded_at = excluded.uploaded_at`,
      ).bind(scopeOwnerId, sha1, r2Key, bytes.byteLength, now()).run();
    } catch (err) {
      if (reservedDelta > 0) await releaseR2Bytes(env.DB, "symbols", reservedDelta).catch(() => undefined);
      throw err;
    }
    if (existingChunkSize > bytes.byteLength) {
      await releaseR2Bytes(env.DB, "symbols", existingChunkSize - bytes.byteLength).catch(() => undefined);
    }

    uploaded.push({ sha1, sizeBytes: bytes.byteLength });
  }

  if (uploaded.length === 0) {
    throw new ApiError(422, "CHUNKS_REQUIRED", "file または file_gzip チャンクを指定してください。");
  }

  return Response.json({ uploaded }, {
    status: 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
