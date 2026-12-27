import { z } from "zod";
import { IMAGE_INPUT_CONTENT_TYPES, IMAGE_INPUT_MAX_BYTES } from "../../shared/media";
import type { Context } from "hono";
import type { AppEnv, Bindings } from "../types";
import { now } from "./crypto";
import { positiveIntegerEnv } from "./db";
import { ApiError, matchesETag } from "./http";

export type MediaUpload = { bytes: Uint8Array; contentType: string };

const heifBrands = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "mif2", "msf1"]);

function matchesImageType({ bytes, contentType }: MediaUpload): boolean {
  const fourCC = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  switch (contentType) {
    case "image/png":
      return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value);
    case "image/jpeg":
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/webp":
      return fourCC(0) === "RIFF" && fourCC(8) === "WEBP";
    case "image/heic":
    case "image/heif": {
      if (bytes.length < 16 || fourCC(4) !== "ftyp") return false;
      const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
      if (size < 16 || size > bytes.length || (size - 16) % 4 !== 0) return false;
      if (heifBrands.has(fourCC(8))) return true;
      for (let offset = 16; offset < size; offset += 4) {
        if (heifBrands.has(fourCC(offset))) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

function invalidImageType(): never {
  throw new ApiError(422, "INVALID_IMAGE_TYPE", "JPEG、PNG、WebP、HEIC画像を選択してください。");
}

function checkSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 0 || size > IMAGE_INPUT_MAX_BYTES) {
    throw new ApiError(413, "IMAGE_TOO_LARGE", "画像は10MB以下にしてください。");
  }
}

function validateImage(image: MediaUpload): MediaUpload {
  checkSize(image.bytes.byteLength);
  if (!matchesImageType(image)) invalidImageType();
  return image;
}

export type DeferOperation = (operation: Promise<unknown>) => void;

export async function deleteMediaObjects(
  env: Bindings,
  keys: readonly (string | null | undefined)[],
): Promise<void> {
  const unique = [...new Set(keys.filter((key): key is string => Boolean(key)))];
  if (unique.length === 0) return;
  await env.MEDIA.delete(unique);
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < unique.length; offset += 95) {
    const chunk = unique.slice(offset, offset + 95);
    statements.push(env.DB.prepare(
      `DELETE FROM account_media_usage WHERE r2_key IN (${chunk.map(() => "?").join(", ")})`,
    ).bind(...chunk));
  }
  await env.DB.batch(statements);
}

export async function replaceMediaObject(
  env: Bindings,
  input: MediaUpload & { key: string; previousKey: string | null; customMetadata: Record<string, string> },
  commit: () => Promise<unknown>,
  defer?: DeferOperation,
): Promise<void> {
  validateImage(input);
  const declaredSize = input.bytes.byteLength;
  const maxGlobalBytes = positiveIntegerEnv(env.MAX_GLOBAL_MEDIA_BYTES, "MAX_GLOBAL_MEDIA_BYTES");
  const usageRow = await env.DB.prepare(
    `SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes
     FROM account_media_usage
     WHERE r2_key <> ? AND (? IS NULL OR r2_key <> ?)`,
  ).bind(input.key, input.previousKey, input.previousKey).first<{ total_bytes: number }>();
  if ((usageRow?.total_bytes ?? 0) + declaredSize > maxGlobalBytes) {
    throw new ApiError(507, "MEDIA_STORAGE_LIMIT_EXCEEDED", "画像ストレージの上限に達しているため、現在アップロードできません。");
  }

  const stored = await env.MEDIA.put(input.key, input.bytes, {
    httpMetadata: { contentType: input.contentType }, customMetadata: input.customMetadata,
  });
  const actualSize = stored?.size ?? declaredSize;
  if (!Number.isSafeInteger(actualSize) || actualSize <= 0 || actualSize > IMAGE_INPUT_MAX_BYTES) {
    await env.MEDIA.delete(input.key).catch(() => {});
    throw new ApiError(413, "IMAGE_TOO_LARGE", "画像は10MB以下にしてください。");
  }
  let recorded: D1Result;
  try {
    recorded = await env.DB.prepare(
      `INSERT INTO account_media_usage (r2_key, size_bytes, updated_at)
       SELECT ?, ?, ?
       WHERE COALESCE((
         SELECT SUM(size_bytes) FROM account_media_usage
         WHERE r2_key <> ? AND (? IS NULL OR r2_key <> ?)
       ), 0) + ? <= ?
       ON CONFLICT (r2_key)
       DO UPDATE SET size_bytes = excluded.size_bytes, updated_at = excluded.updated_at`,
    ).bind(
      input.key,
      actualSize,
      now(),
      input.key,
      input.previousKey,
      input.previousKey,
      actualSize,
      maxGlobalBytes,
    ).run();
  } catch (error) {
    await env.MEDIA.delete(input.key).catch(() => {});
    throw error;
  }
  if (recorded.meta.changes === 0) {
    await env.MEDIA.delete(input.key).catch(() => {});
    throw new ApiError(507, "MEDIA_STORAGE_LIMIT_EXCEEDED", "画像ストレージの上限に達しているため、現在アップロードできません。");
  }
  try {
    await commit();
  } catch (error) {
    const rollback = deleteMediaObjects(env, [input.key]).catch(() => {});
    if (defer) defer(rollback);
    else await rollback;
    throw error;
  }
  if (input.previousKey && input.previousKey !== input.key) {
    const deletion = deleteMediaObjects(env, [input.previousKey]);
    if (defer) defer(deletion);
    else await deletion;
  }
}

export async function serveMediaObject(
  c: Context<AppEnv>, key: string,
  options: { cacheControl: string; missingCode: string; missingMessage: string },
): Promise<Response> {
  const validator = c.req.header("If-None-Match");
  const tag = validator?.match(/^(?:W\/)?"([^",]+)"$/u)?.[1];
  const object = await c.env.MEDIA.get(key, tag ? { onlyIf: { etagDoesNotMatch: tag } } : {});
  if (!object) throw new ApiError(404, options.missingCode, options.missingMessage);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  headers.append("Vary", c.req.path.startsWith("/integration/") ? "Authorization" : "Cookie");
  const versioned = /^\d{1,16}$/u.test(c.req.query("v") ?? "");
  headers.set("Cache-Control", versioned ? "private, max-age=3600" : options.cacheControl);
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("ETag", object.httpEtag);
  if (!("body" in object)) return new Response(null, { status: 304, headers });
  if (matchesETag(validator, object.httpEtag)) {
    await object.body.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
}

// A repeated four-character regex group over 14 MB can exhaust the regexp stack.
// Length and alphabet/padding checks accept the same Base64 strings in linear scans.
const base64ImagePattern = "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$";
const base64ImageSchema = z.string().min(1).max(14_000_000)
  .refine(value => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/u.test(value), {
    message: `Invalid string: must match pattern /${base64ImagePattern}/u`,
  })
  // Preserve the catalog's JSON Schema contract without evaluating its repeated group.
  .meta({ pattern: base64ImagePattern });
export const imageSchema = z.object({
  contentType: z.enum(IMAGE_INPUT_CONTENT_TYPES).describe("画像のContent-Type"),
  dataBase64: base64ImageSchema.describe("10MB以下の画像をBase64で表した文字列。data URLではなくBase64本体のみ"),
}).strict();

export function decodeImage(input: Record<string, unknown>): MediaUpload {
  let binary: string;
  try {
    binary = atob(String(input.dataBase64));
  } catch {
    throw new ApiError(422, "INVALID_IMAGE_DATA", "画像のBase64データを確認してください。");
  }
  checkSize(binary.length);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return validateImage({ contentType: String(input.contentType), bytes });
}

export async function readImageUpload(c: Context<AppEnv>): Promise<MediaUpload> {
  const contentType = c.req.header("Content-Type")?.split(";", 1)[0];
  const body = c.req.raw.body;
  if (!body || !contentType || !IMAGE_INPUT_CONTENT_TYPES.some(type => type === contentType)) invalidImageType();
  const length = Number(c.req.header("Content-Length"));
  checkSize(length);
  if (!length) invalidImageType();

  const bytes = new Uint8Array(length);
  const reader = body.getReader();
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const end = offset + chunk.value.byteLength;
      if (end > length) {
        void reader.cancel().catch(() => undefined);
        checkSize(end);
        invalidImageType();
      }
      bytes.set(chunk.value, offset);
      offset = end;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== length) invalidImageType();
  return validateImage({ bytes, contentType });
}
