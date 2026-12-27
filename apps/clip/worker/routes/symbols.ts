import {
  ASSEMBLE_MAX_FILES,
  ASSEMBLE_MAX_TOTAL_BYTES,
  CHUNKS_PER_REQUEST,
  CHUNK_MAX_DECOMPRESSED_BYTES,
  CHUNK_MAX_REQUEST_BYTES,
  CHUNK_MAX_REQUEST_DECOMPRESSED_BYTES,
  CHUNK_SIZE_BYTES,
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_MAX_SYMBOLS_BYTES,
  DEFAULT_PROJECT_SYMBOLS_MAX_BYTES,
  DIF_JSON_API_MAX_BYTES,
  DIRECT_DIF_MAX_BYTES,
  acquireIsolateLease,
  applySymbolUploadLimiter,
  enqueueR2DeletionStatements,
  extractSymbolUploadBearerToken,
  fetchInternalProjectSymbol,
  gunzipBounded,
  normalizeDebugIdKey,
  now,
  parseMultipartFormDataTolerant,
  parsePositiveIntEnv,
  planAndRotateProjectSymbols,
  readBoundedJson,
  readBoundedRequestBytes,
  rejectPublicDsnAuthOnSymbolRoutes,
  releaseR2Bytes,
  reserveR2Bytes,
  sha1Hex,
  storeDebugFileBinary,
  verifySymbolProxyToken,
  verifySymbolUploadToken,
} from "@service-arito/clip-core/worker";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { DEBUG_FILE_TYPES, type DebugFileType } from "../../shared/clip-sentry";
import { ApiError } from "../core/http";
import type { AppEnv, Bindings } from "../types";

export {
  CHUNK_SIZE_BYTES,
  CHUNK_MAX_DECOMPRESSED_BYTES,
  CHUNK_MAX_REQUEST_DECOMPRESSED_BYTES,
  CHUNKS_PER_REQUEST,
  CHUNK_MAX_REQUEST_BYTES,
  DIRECT_DIF_MAX_BYTES,
  ASSEMBLE_MAX_TOTAL_BYTES,
  JSON_SYMBOL_MAX_BYTES,
  DIF_JSON_API_MAX_BYTES,
  ASSEMBLE_MAX_FILES,
  BREAKPAD_GZIP_HEADER_MAX_BYTES,
  BREAKPAD_GZIP_MAX_DECOMPRESSED_BYTES,
  isGzipBytes,
  streamGunzipHead,
  parseMultipartFormDataTolerant,
  parseBreakpadHeader,
  type DetectedDebugFileFormat,
  detectDebugFileFormat,
} from "@service-arito/clip-core/worker";

const SHA1_RE = /^[a-f0-9]{40}$/u;

export type SymbolRouteHelpers = {
  assertNotStopped: (env: Bindings) => void;
};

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
        `SELECT id, debug_id, file_type, object_name, size_bytes
         FROM debug_files WHERE project_id = ? AND circle_id = ?
         AND debug_id_norm IN (SELECT value FROM json_each(?))`,
      ).bind(projectId, circleId, JSON.stringify(parsed.data.debug_ids.map(normalizeDebugIdKey))).all<{
        id: string;
        debug_id: string;
        file_type: DebugFileType;
        object_name: string;
        size_bytes: number;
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

      const bucket = c.env.CLIP_SYMBOLS;
      const hashes = new Set(Object.values(parsed.data).flatMap((file) => file.chunks));
      const { results: rows } = await c.env.DB.prepare(
        `SELECT sha1, project_id, r2_key, size_bytes FROM symbol_upload_chunks
         WHERE project_id IN (?, ?) AND sha1 IN (SELECT value FROM json_each(?))`,
      ).bind(projectId, circleId, JSON.stringify([...hashes])).all<{
        sha1: string;
        project_id: string;
        r2_key: string;
        size_bytes: number;
      }>();
      const byHash = new Map<string, typeof rows[number]>();
      for (const row of rows) {
        if (row.project_id === projectId || !byHash.has(row.sha1)) byHash.set(row.sha1, row);
      }
      const results: Record<string, unknown> = {};
      const succeededChunks = new Map<string, { sha1: string; r2Key: string; sizeBytes: number; projectId: string }>();
      const retainedSha1s = new Set<string>();
      let cumulativeAssembledBytes = 0;

      for (const [expectedSha1, spec] of Object.entries(parsed.data)) {
        const markRetained = () => {
          for (const chunkSha1 of spec.chunks) retainedSha1s.add(chunkSha1);
        };
        const chunkMetas: Array<{ r2Key: string; sizeBytes: number; sha1: string; projectId: string; offset: number }> = [];
        const missingChunks: string[] = [];
        let totalBytes = 0;

        for (const chunkSha1 of spec.chunks) {
          const chunkRow = byHash.get(chunkSha1);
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
            offset: totalBytes - chunkSize,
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
        const reads = await mapChunks(chunkMetas, async (meta) => {
          const obj = await bucket.get(meta.r2Key);
          if (!obj) return meta.sha1;
          let written = 0;
          for await (const part of obj.body) {
            if (written + part.byteLength > meta.sizeBytes) return false;
            assembled.set(part, meta.offset + written);
            written += part.byteLength;
          }
          return written === meta.sizeBytes;
        });
        for (const result of reads) {
          if (typeof result === "string") missingChunks.push(result);
        }

        if (missingChunks.length > 0) {
          results[expectedSha1] = { state: "not_found", missingChunks, detail: null };
          markRetained();
          continue;
        }
        if (reads.includes(false)) {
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
          const { results: deleted } = await c.env.DB.prepare(
            `DELETE FROM symbol_upload_chunks
             WHERE project_id IN (?, ?) AND sha1 IN (SELECT value FROM json_each(?))
               AND r2_key IN (SELECT value FROM json_each(?))
             RETURNING r2_key, size_bytes`,
          ).bind(
            projectId, circleId,
            JSON.stringify(deletableChunks.map((chunk) => chunk.sha1)),
            JSON.stringify(deletableChunks.map((chunk) => chunk.r2Key)),
          ).all<{ r2_key: string; size_bytes: number }>();
          c.executionCtx.waitUntil(deleteChunks(c.env.DB, bucket, deleted));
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

async function mapChunks<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += 6) {
    const batch = await Promise.allSettled(items.slice(i, i + 6).map(run));
    for (const item of batch) {
      if (item.status === "rejected") throw item.reason;
      results.push(item.value);
    }
  }
  return results;
}

async function deleteChunks(db: D1Database, bucket: R2Bucket, chunks: { r2_key: string; size_bytes: number }[]) {
  for (let i = 0; i < chunks.length; i += 1000) {
    const group = chunks.slice(i, i + 1000);
    try {
      await bucket.delete(group.map((chunk) => chunk.r2_key));
    } catch {
      await db.batch(enqueueR2DeletionStatements(db, group.map((chunk) => ({
        bucket: "symbols", r2Key: chunk.r2_key, sizeBytes: chunk.size_bytes,
      }))));
      continue;
    }
    await releaseR2Bytes(db, "symbols", group.reduce((sum, chunk) => sum + chunk.size_bytes, 0));
  }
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
  const chunks = new Map<string, Uint8Array>();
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
    chunks.set(sha1, bytes);
    uploaded.push({ sha1, sizeBytes: bytes.byteLength });
  }

  if (uploaded.length === 0) {
    throw new ApiError(422, "CHUNKS_REQUIRED", "file または file_gzip チャンクを指定してください。");
  }

  const bucket = env.CLIP_SYMBOLS;
  const projectMaxBytes = parsePositiveIntEnv(env.CLIP_PROJECT_SYMBOLS_MAX_BYTES, DEFAULT_PROJECT_SYMBOLS_MAX_BYTES);
  const globalMaxBytes = parsePositiveIntEnv(env.CLIP_MAX_SYMBOLS_BYTES, DEFAULT_MAX_SYMBOLS_BYTES);
  const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);
  const hashes = JSON.stringify([...chunks.keys()]);
  const usage = await env.DB.prepare(
    `SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM debug_files WHERE project_id = ?1) AS debug_bytes,
            COALESCE(SUM(size_bytes), 0) AS chunk_bytes,
            COALESCE(SUM(size_bytes) FILTER (WHERE sha1 IN (SELECT value FROM json_each(?2))), 0) AS existing_bytes
     FROM symbol_upload_chunks WHERE project_id = ?1`,
  ).bind(scopeOwnerId, hashes).first<{ debug_bytes: number; chunk_bytes: number; existing_bytes: number }>();
  if (!usage) throw new Error("Missing symbol storage totals");
  const writes = [...chunks].map(([sha1, bytes]) => ({
    sha1, bytes, r2Key: `chunks/${scopeOwnerId}/${sha1}/${crypto.randomUUID()}`,
  }));
  const incomingBytes = writes.reduce((sum, chunk) => sum + chunk.bytes.byteLength, 0);
  const deltaBytes = incomingBytes - usage.existing_bytes;
  if (usage.debug_bytes + usage.chunk_bytes + deltaBytes > projectMaxBytes) {
    await planAndRotateProjectSymbols(env, {
      projectId: scopeOwnerId,
      incomingBytes,
      existingSize: usage.existing_bytes,
      globalReserveBytes: Math.max(0, deltaBytes),
      extraProjectBytes: usage.chunk_bytes,
      incomingRelease: "",
      projectMaxBytes,
      globalMaxBytes,
    });
  }

  if (deltaBytes > 0 && !await reserveR2Bytes(env.DB, "symbols", deltaBytes, globalMaxBytes)) {
    throw new ApiError(413, "SYMBOL_STORAGE_FULL", "デバッグシンボルストレージの全体容量上限に達しています。");
  }
  const written: string[] = [];
  let replaced: { r2_key: string; size_bytes: number }[];
  try {
    const putAllowed = await acquireIsolateLease(env.DB, {
      metric: "r2_puts",
      limit: r2PutLimit,
      units: writes.length,
      blockSize: 100,
    });
    if (!putAllowed) {
      throw new ApiError(429, "RATE_LIMITED", "本日のストレージ書き込み上限に達しています。しばらくしてからやり直してください。");
    }
    await mapChunks(writes, async ({ r2Key, bytes, sha1 }) => {
      await bucket.put(r2Key, bytes as BufferSource, {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: { owner: scopeOwnerId, sha1 },
      });
      written.push(r2Key);
    });
    const metadata = writes.map(({ sha1, r2Key, bytes }) => [sha1, r2Key, bytes.byteLength]);
    const [previous, upsert] = await env.DB.batch<{ r2_key: string; size_bytes: number }>([
      env.DB.prepare(
        `SELECT r2_key, size_bytes FROM symbol_upload_chunks
         WHERE project_id = ? AND sha1 IN (SELECT value FROM json_each(?))`,
      ).bind(scopeOwnerId, hashes),
      env.DB.prepare(
        `INSERT INTO symbol_upload_chunks (project_id, sha1, r2_key, size_bytes, uploaded_at)
         SELECT ?1, value ->> 0, value ->> 1, value ->> 2, ?2 FROM json_each(?3)
         WHERE (SELECT COALESCE(SUM(size_bytes), 0) FROM symbol_upload_chunks
                WHERE project_id = ?1 AND sha1 IN (SELECT value FROM json_each(?4))) >= ?5
           AND (SELECT COALESCE(SUM(size_bytes), 0) FROM debug_files WHERE project_id = ?1)
             + (SELECT COALESCE(SUM(size_bytes), 0) FROM symbol_upload_chunks
                WHERE project_id = ?1 AND sha1 NOT IN (SELECT value FROM json_each(?4))) <= ?6
         ON CONFLICT(project_id, sha1) DO UPDATE SET
           r2_key = excluded.r2_key,
           size_bytes = excluded.size_bytes,
           uploaded_at = excluded.uploaded_at`,
      ).bind(scopeOwnerId, now(), JSON.stringify(metadata), hashes, usage.existing_bytes, projectMaxBytes - incomingBytes),
    ]);
    if (!upsert?.meta.changes) {
      throw new ApiError(413, "SYMBOL_QUOTA_EXCEEDED", "シンボルの容量が変更されました。再度お試しください。");
    }
    replaced = previous?.results ?? [];
  } catch (err) {
    if (written.length) {
      const orphaned = written.map((r2_key) => ({ r2_key, size_bytes: 0 }));
      await deleteChunks(env.DB, bucket, orphaned).catch(() => undefined);
    }
    if (deltaBytes > 0) await releaseR2Bytes(env.DB, "symbols", deltaBytes).catch(() => undefined);
    throw err;
  }
  if (replaced.length) {
    const released = replaced.reduce((sum, chunk) => sum + chunk.size_bytes, 0) - Math.min(incomingBytes, usage.existing_bytes);
    await deleteChunks(env.DB, bucket, replaced.map(({ r2_key }) => ({ r2_key, size_bytes: 0 })));
    if (released > 0) await releaseR2Bytes(env.DB, "symbols", released);
  }

  return Response.json({ uploaded }, {
    status: 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
