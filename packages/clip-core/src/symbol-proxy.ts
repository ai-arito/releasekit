import type { DebugFileType } from "./clip-sentry";
import { hmacSha256Bytes, timingSafeEqual } from "./crypto";
import { ApiError } from "./http";
import type { ClipEnv } from "./types";

export const SYMBOL_PROXY_TOKEN_TTL_SEC = 120;
export const SYMBOL_UPLOAD_TOKEN_TTL_SEC = 3600;
export const SYMBOL_UPLOAD_TOKEN_PREFIX = "clip_sym_";

const UUID_PART_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type TokenEnv = Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">;
type UploadScope = Readonly<{ circleId: string; projectId: string; tokenRotatedAt: number }>;

async function signature(env: TokenEnv, value: string, context: string): Promise<string> {
  const sig = await hmacSha256Bytes(value, env.TOKEN_ENCRYPTION_KEY, context);
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function proxySignature(env: TokenEnv, projectId: string, expires: number) {
  return signature(env, projectId, `clip-v3:symbol-proxy:${projectId}:${expires}`);
}

function uploadSignature(env: TokenEnv, { circleId, projectId, tokenRotatedAt }: UploadScope, expires: number) {
  return signature(env, `${circleId}:${projectId}:${tokenRotatedAt}`,
    `clip-v3:symbol-upload:${circleId}:${projectId}:${expires}:${tokenRotatedAt}`);
}

export async function issueSymbolProxyToken(
  env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">,
  projectId: string,
  ttlSeconds = SYMBOL_PROXY_TOKEN_TTL_SEC,
  nowUnixSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const expires = nowUnixSec + Math.max(1, Math.trunc(ttlSeconds));
  const sig = await proxySignature(env, projectId, expires);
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
  const expectedSig = await proxySignature(env, projectId, expires);
  const valid = await timingSafeEqual(providedSig, expectedSig);
  if (!valid) {
    throw new ApiError(403, "SYMBOL_TOKEN_FORBIDDEN", "この作品のシンボルへアクセスする権限がありません。");
  }
}

export async function issueSymbolUploadToken(
  env: Pick<ClipEnv, "TOKEN_ENCRYPTION_KEY">,
  scope: UploadScope,
  ttlSeconds = SYMBOL_UPLOAD_TOKEN_TTL_SEC,
  nowUnixSec = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number }> {
  if (!Number.isSafeInteger(scope.tokenRotatedAt) || scope.tokenRotatedAt < 0) {
    throw new Error("tokenRotatedAt must be a non-negative safe integer.");
  }
  const clampedTtl = Math.min(Math.max(60, Math.trunc(ttlSeconds)), 24 * 3600);
  const expires = nowUnixSec + clampedTtl;
  const sig = await uploadSignature(env, scope, expires);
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
  const [circleId, projectId, expStr, rotatedStr, providedSig, extra] =
    trimmed.slice(SYMBOL_UPLOAD_TOKEN_PREFIX.length).split(".", 6);
  if (
    !trimmed.startsWith(SYMBOL_UPLOAD_TOKEN_PREFIX) || extra !== undefined
    || !circleId || !UUID_PART_RE.test(circleId)
    || !projectId || !UUID_PART_RE.test(projectId)
    || !expStr || !/^\d{9,12}$/u.test(expStr)
    || !rotatedStr || !/^\d{1,16}$/u.test(rotatedStr)
    || !providedSig || !/^[a-f0-9]{64}$/u.test(providedSig)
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
  const expectedSig = await uploadSignature(env, { circleId, projectId, tokenRotatedAt }, expires);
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
