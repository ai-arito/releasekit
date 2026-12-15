import { z } from "zod";
import { IMAGE_INPUT_CONTENT_TYPES, IMAGE_INPUT_MAX_BYTES } from "../../shared/media";
import type { Context } from "hono";
import type { AppEnv, Bindings } from "../types";
import { now } from "./crypto";
import { positiveIntegerEnv } from "./db";
import { ApiError } from "./http";

export type MediaUpload = { bytes: ReadableStream<Uint8Array> | Uint8Array; contentType: string; sizeBytes?: number };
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
  const declaredSize = input.bytes instanceof Uint8Array ? input.bytes.byteLength : input.sizeBytes;
  if (declaredSize === undefined || !Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > IMAGE_INPUT_MAX_BYTES) {
    throw new ApiError(413, "IMAGE_TOO_LARGE", "画像は10MB以下にしてください。");
  }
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
  const object = await c.env.MEDIA.get(key);
  if (!object) throw new ApiError(404, options.missingCode, options.missingMessage);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Cache-Control", options.cacheControl);
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("ETag", object.httpEtag);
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

export function decodeImage(input: Record<string, unknown>): { contentType: string; bytes: Uint8Array } {
  let binary: string;
  try {
    binary = atob(String(input.dataBase64));
  } catch {
    throw new ApiError(422, "INVALID_IMAGE_DATA", "画像のBase64データを確認してください。");
  }
  if (binary.length === 0 || binary.length > IMAGE_INPUT_MAX_BYTES) {
    throw new ApiError(413, "IMAGE_TOO_LARGE", "画像は10MB以下にしてください。");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { contentType: String(input.contentType), bytes };
}

export function readImageUpload(c: Context<AppEnv>): MediaUpload {
  const contentType = c.req.header("Content-Type")?.split(";", 1)[0];
  const length = Number.parseInt(c.req.header("Content-Length") ?? "0", 10);
  if (!contentType || !(IMAGE_INPUT_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    throw new ApiError(422, "INVALID_IMAGE_TYPE", "JPEG、PNG、WebP、HEIC画像を選択してください。");
  }
  if (!Number.isFinite(length) || length <= 0 || length > IMAGE_INPUT_MAX_BYTES || !c.req.raw.body) {
    throw new ApiError(413, "IMAGE_TOO_LARGE", "画像は10MB以下にしてください。");
  }
  return { bytes: c.req.raw.body, contentType, sizeBytes: length };
}
