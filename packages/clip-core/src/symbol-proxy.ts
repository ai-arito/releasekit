import type { DebugFileType } from "./clip-sentry";
import { fromBase64Url, timingSafeEqual } from "./crypto";
import { ApiError } from "./http";
import type { ClipEnv } from "./types";

export const SYMBOL_PROXY_TOKEN_TTL_SEC = 120;
export const SYMBOL_UPLOAD_TOKEN_TTL_SEC = 3600;
export const SYMBOL_UPLOAD_TOKEN_PREFIX = "clip_sym_";

const UUID_PART_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const encoder = new TextEncoder();

async function hmacSha256Hex(value: string, encodedKey: string, context: string): Promise<string> {
  const secret = fromBase64Url(encodedKey);
  if (secret.byteLength !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must contain 32 bytes.");
  }
  const contextBytes = encoder.encode(context);
  const keyMaterial = new Uint8Array(contextBytes.byteLength + 1 + secret.byteLength);
  keyMaterial.set(contextBytes);
  keyMaterial[contextBytes.byteLength] = 0;
  keyMaterial.set(secret, contextBytes.byteLength + 1);
  const derived = await crypto.subtle.digest("SHA-256", keyMaterial);
  const key = await crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function issueSymbolProxyToken(
  env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">,
  projectId: string,
  ttlSeconds = SYMBOL_PROXY_TOKEN_TTL_SEC,
  nowUnixSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const expires = nowUnixSec + Math.max(1, Math.trunc(ttlSeconds));
  const context = `clip-v3:symbol-proxy:${projectId}:${expires}`;
  const sig = await hmacSha256Hex(projectId, env.TOKEN_ENCRYPTION_KEY, context);
  return `${expires}.${sig}`;
}

export async function verifySymbolProxyToken(
  env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">,
  projectId: string,
  rawToken: string | null | undefined,
  nowUnixSec = Math.floor(Date.now() / 1000),
): Promise<void> {
  const trimmed = rawToken?.trim() ?? "";
  if (!trimmed) {
    throw new ApiError(401, "SYMBOL_TOKEN_REQUIRED", "シンボル取得トークンが必要です。");
  }
  const match = /^(\d{9,12})\.([a-f0-9]{64})$/u.exec(trimmed);
  if (!match) {
    throw new ApiError(401, "SYMBOL_TOKEN_INVALID", "シンボル取得トークンの形式が不正です。");
  }
  const expires = Number(match[1]);
  const providedSig = match[2]!;
  if (!Number.isSafeInteger(expires) || expires < nowUnixSec) {
    throw new ApiError(401, "SYMBOL_TOKEN_EXPIRED", "シンボル取得トークンの有効期限が切れています。");
  }
  const context = `clip-v3:symbol-proxy:${projectId}:${expires}`;
  const expectedSig = await hmacSha256Hex(projectId, env.TOKEN_ENCRYPTION_KEY, context);
  const valid = await timingSafeEqual(providedSig, expectedSig);
  if (!valid) {
    throw new ApiError(403, "SYMBOL_TOKEN_FORBIDDEN", "この作品のシンボルへアクセスする権限がありません。");
  }
}

export async function issueSymbolUploadToken(
  env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">,
  scope: Readonly<{ circleId: string; projectId: string; tokenRotatedAt: number }>,
  ttlSeconds = SYMBOL_UPLOAD_TOKEN_TTL_SEC,
  nowUnixSec = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number }> {
  if (!Number.isSafeInteger(scope.tokenRotatedAt) || scope.tokenRotatedAt < 0) {
    throw new Error("tokenRotatedAt must be a non-negative safe integer.");
  }
  const clampedTtl = Math.min(Math.max(60, Math.trunc(ttlSeconds)), 24 * 3600);
  const expires = nowUnixSec + clampedTtl;
  const context = `clip-v3:symbol-upload:${scope.circleId}:${scope.projectId}:${expires}:${scope.tokenRotatedAt}`;
  const sig = await hmacSha256Hex(
    `${scope.circleId}:${scope.projectId}:${scope.tokenRotatedAt}`,
    env.TOKEN_ENCRYPTION_KEY,
    context,
  );
  return {
    token: `${SYMBOL_UPLOAD_TOKEN_PREFIX}${scope.circleId}.${scope.projectId}.${expires}.${scope.tokenRotatedAt}.${sig}`,
    expiresAt: expires * 1000,
  };
}

export function extractSymbolUploadBearerToken(request: Request): string | null {
  const auth = request.headers.get("Authorization")?.trim() ?? "";
  const match = /^Bearer\s+(clip_sym_\S+)$/iu.exec(auth);
  return match?.[1] ?? null;
}

export async function verifySymbolUploadToken(
  env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY" | "DB">,
  rawToken: string | null | undefined,
  expected: Readonly<{ circleId: string; projectId?: string } | { circleId?: string; projectId: string }>,
  nowUnixSec = Math.floor(Date.now() / 1000),
): Promise<{ circleId: string; projectId: string; expiresAt: number }> {
  const trimmed = rawToken?.trim() ?? "";
  if (!trimmed.startsWith(SYMBOL_UPLOAD_TOKEN_PREFIX)) {
    throw new ApiError(401, "UPLOAD_TOKEN_INVALID", "シンボルアップロードトークンの形式が不正です。");
  }
  const rest = trimmed.slice(SYMBOL_UPLOAD_TOKEN_PREFIX.length);
  const parts = rest.split(".");
  if (parts.length !== 5) {
    throw new ApiError(401, "UPLOAD_TOKEN_INVALID", "シンボルアップロードトークンの形式が不正です。");
  }
  const [circleId, projectId, expStr, rotatedStr, providedSig] = parts as [string, string, string, string, string];
  if (
    !UUID_PART_RE.test(circleId)
    || !UUID_PART_RE.test(projectId)
    || !/^\d{9,12}$/u.test(expStr)
    || !/^\d{1,16}$/u.test(rotatedStr)
    || !/^[a-f0-9]{64}$/u.test(providedSig)
  ) {
    throw new ApiError(401, "UPLOAD_TOKEN_INVALID", "シンボルアップロードトークンの形式が不正です。");
  }
  const expires = Number(expStr);
  const tokenRotatedAt = Number(rotatedStr);
  if (!Number.isSafeInteger(expires) || expires < nowUnixSec) {
    throw new ApiError(401, "UPLOAD_TOKEN_EXPIRED", "シンボルアップロードトークンの有効期限が切れています。");
  }
  if (!Number.isSafeInteger(tokenRotatedAt) || tokenRotatedAt < 0) {
    throw new ApiError(401, "UPLOAD_TOKEN_INVALID", "シンボルアップロードトークンの形式が不正です。");
  }
  const context = `clip-v3:symbol-upload:${circleId}:${projectId}:${expires}:${tokenRotatedAt}`;
  const expectedSig = await hmacSha256Hex(
    `${circleId}:${projectId}:${tokenRotatedAt}`,
    env.TOKEN_ENCRYPTION_KEY,
    context,
  );
  const valid = await timingSafeEqual(providedSig, expectedSig);
  if (!valid) {
    throw new ApiError(403, "UPLOAD_TOKEN_FORBIDDEN", "シンボルアップロードトークンの署名が一致しません。");
  }
  if (
    (!expected.circleId && !expected.projectId)
    || (expected.circleId && circleId !== expected.circleId)
    || (expected.projectId && projectId !== expected.projectId)
  ) {
    throw new ApiError(403, "PERMISSION_REQUIRED", "トークンの対象サークルまたは作品が一致しません。");
  }
  const active = await env.DB.prepare(
    `SELECT project_id
     FROM project_settings
     WHERE project_id = ? AND circle_id = ? AND enabled = 1 AND token_rotated_at = ?
     LIMIT 1`,
  ).bind(projectId, circleId, tokenRotatedAt).first<{ project_id: string }>();
  if (!active) {
    throw new ApiError(401, "UPLOAD_TOKEN_REVOKED", "シンボルアップロードトークンは失効または無効化されています。");
  }
  return { circleId, projectId, expiresAt: expires * 1000 };
}

export function normalizeDebugIdKey(raw: string): string {
  return raw.trim().toLowerCase().replaceAll("-", "");
}

const SYMBOLICATOR_FILETYPE_MAP = new Map<string, readonly DebugFileType[]>([
  ["debuginfo", ["pdb", "dsym", "elf", "breakpad"]],
  ["executable", ["pe", "elf", "dsym"]],
  ["breakpad", ["breakpad"]],
  ["portablepdb", ["pdb"]],
  ["pdb", ["pdb"]],
  ["pe", ["pe"]],
  ["dsym", ["dsym"]],
  ["elf", ["elf"]],
  ["sourcemap", ["sourcemap"]],
  ["proguard", ["proguard"]],
  ["il2cpp", ["il2cpp_map"]],
  ["il2cpp_map", ["il2cpp_map"]],
]);

export type ParsedNativeSymbolPath = Readonly<{
  debugIdNormalized: string;
  fileTypes: readonly DebugFileType[];
}>;

export function parseNativeSymbolRequestPath(rawSubpath: string): ParsedNativeSymbolPath {
  const decoded = (() => {
    try {
      return decodeURIComponent(rawSubpath);
    } catch {
      throw new ApiError(400, "INVALID_SYMBOL_PATH", "シンボルパスが不正です。");
    }
  })();

  if (
    !decoded
    || decoded.includes("..")
    || decoded.includes("\\")
    || /[\u0000-\u001f\u007f]/u.test(decoded)
  ) {
    throw new ApiError(400, "INVALID_SYMBOL_PATH", "不正なシンボルパスです。");
  }

  const segments = decoded.replace(/^\/+|\/+$/gu, "").split("/").filter(Boolean);
  if (segments.length < 2 || segments.length > 3) {
    throw new ApiError(404, "SYMBOL_NOT_FOUND", "シンボルが見つかりません。");
  }

  let rawDebugId = "";
  let rawType = "";
  if (segments.length === 3) {
    const [prefix, rest, filetype] = segments as [string, string, string];
    if (!/^[a-f0-9]{2}$/iu.test(prefix) || !/^[a-z0-9._-]{4,126}$/iu.test(rest)) {
      throw new ApiError(400, "INVALID_SYMBOL_PATH", "シンボル ID の形式が不正です。");
    }
    rawDebugId = `${prefix}${rest}`;
    rawType = filetype.toLowerCase();
  } else {
    const [idSeg, filetype] = segments as [string, string];
    if (!/^[a-z0-9._-]{6,128}$/iu.test(idSeg)) {
      throw new ApiError(400, "INVALID_SYMBOL_PATH", "シンボル ID の形式が不正です。");
    }
    rawDebugId = idSeg;
    rawType = filetype.toLowerCase();
  }

  const fileTypes = SYMBOLICATOR_FILETYPE_MAP.get(rawType);
  if (!fileTypes) {
    throw new ApiError(404, "SYMBOL_NOT_FOUND", "指定されたシンボル種別が見つかりません。");
  }

  const debugIdNormalized = normalizeDebugIdKey(rawDebugId);
  if (!debugIdNormalized) {
    throw new ApiError(400, "INVALID_SYMBOL_PATH", "シンボル ID の形式が不正です。");
  }

  return {
    debugIdNormalized,
    fileTypes,
  };
}

export async function fetchInternalProjectSymbol(
  env: Pick<ClipEnv, "DB" | "CLIP_SYMBOLS">,
  projectId: string,
  rawSubpath: string,
): Promise<{ body: ReadableStream | ArrayBuffer; contentType: string; sizeBytes: number }> {
  const parsed = parseNativeSymbolRequestPath(rawSubpath);
  const placeholders = parsed.fileTypes.map(() => "?").join(", ");
  const row = await env.DB.prepare(
    `SELECT r2_key, file_type, size_bytes, uploaded_at, match_priority
     FROM (
       SELECT r2_key, file_type, size_bytes, uploaded_at, 0 AS match_priority
       FROM debug_files
       WHERE project_id = ?
         AND file_type IN (${placeholders})
         AND debug_id_norm = ?
       UNION ALL
       SELECT r2_key, file_type, size_bytes, uploaded_at, 1 AS match_priority
       FROM debug_files
       WHERE project_id = ?
         AND file_type IN (${placeholders})
         AND code_id_norm <> ''
         AND code_id_norm = ?
     )
     ORDER BY match_priority ASC, uploaded_at DESC
     LIMIT 1`,
  ).bind(
    projectId,
    ...parsed.fileTypes,
    parsed.debugIdNormalized,
    projectId,
    ...parsed.fileTypes,
    parsed.debugIdNormalized,
  ).first<{ r2_key: string; file_type: string; size_bytes: number }>();

  if (!row) {
    throw new ApiError(404, "SYMBOL_NOT_FOUND", "該当するデバッグシンボルが見つかりません。");
  }
  if (!env.CLIP_SYMBOLS) {
    throw new ApiError(503, "SYMBOL_STORAGE_UNAVAILABLE", "シンボルストレージが利用できません。");
  }
  const obj = await env.CLIP_SYMBOLS.get(row.r2_key);
  if (!obj) {
    throw new ApiError(404, "SYMBOL_NOT_FOUND", "デバッグシンボル本体が見つかりません。");
  }
  return {
    body: obj.body,
    contentType: "application/octet-stream",
    sizeBytes: row.size_bytes,
  };
}
