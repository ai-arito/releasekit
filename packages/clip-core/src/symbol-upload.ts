import { DEBUG_FILE_TYPES, type DebugFileType } from "./clip-sentry";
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
import { parseIl2CppLineMap } from "./il2cpp-map";
import { readStreamWithLimit } from "./sentry-envelope";
import { parseSourceMapV3 } from "./sourcemap";
import { normalizeDebugIdKey } from "./symbol-proxy";
import type { ClipEnv } from "./types";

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

const SAFE_DEBUG_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const utf8Encoder = new TextEncoder();
const MAX_MULTIPART_PARTS = 128;
const MAX_MULTIPART_PART_HEADER_BYTES = 16 * 1024;


export async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function gunzipBounded(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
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

export async function applySymbolUploadLimiter(limiter: RateLimit | undefined, key: string): Promise<void> {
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

export async function storeDebugFileBinary(
  env: Pick<
    ClipEnv,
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

export function rejectPublicDsnAuthOnSymbolRoutes(request: Request): void {
  const sentryAuth = request.headers.get("X-Sentry-Auth");
  const auth = request.headers.get("Authorization") ?? "";
  if (sentryAuth) {
    throw new ApiError(403, "DSN_KEY_FORBIDDEN", "公開 DSN キーではシンボル操作を実行できません。");
  }
  if (/^Bearer\s+(?:clip_tok_|[a-f0-9]{32}$)/iu.test(auth.trim())) {
    throw new ApiError(403, "DSN_KEY_FORBIDDEN", "公開送信キーではシンボル操作を実行できません。");
  }
}

export async function readBoundedRequestBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", `送信サイズが上限（${Math.round(maxBytes / (1024 * 1024))}MiB）を超えています。`);
  }
  if (!request.body) return new Uint8Array(0);
  return readStreamWithLimit(request.body, maxBytes, request.signal);
}
