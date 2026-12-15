import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { CLIP_SERVICE_PERMISSIONS } from "../../shared/clip-permissions";
import { CLIP_TOOL_NAMES } from "../../shared/clip-tools";
import { readBoundedJson } from "../core/bounded-json";
import { accountHubToolCatalog, executeClipTool } from "../core/clip-tools";
import { ApiError } from "../core/http";
import { accountDeletionSchema, deleteAccountDeletedData } from "../core/sentry-store";
import type { Bindings } from "../types";
import { handleUnifiedRead } from "./unified-read";

const MAX_TOOL_REQUEST_BYTES = 256 * 1024;

const TOOL_CATALOG_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
  "Cache-Tag": "clip-tool-catalog",
};

const authorizationSchema = z.object({
  account: z.object({
    id: z.uuid(),
    email: z.email(),
    displayName: z.string().min(1),
    avatarUrl: z.url().nullable(),
    theme: z.enum(["system", "light", "dark"]),
    developerMode: z.boolean().optional().default(false),
  }).strict(),
  circles: z.array(z.object({
    id: z.uuid(),
    name: z.string().min(1),
    role: z.enum(["owner", "admin", "member", "integration"]),
    permissions: z.array(z.string()).transform((values) =>
      values.filter((value): value is (typeof CLIP_SERVICE_PERMISSIONS)[number] =>
        (CLIP_SERVICE_PERMISSIONS as readonly string[]).includes(value),
      ),
    ),
    workScoped: z.boolean().optional(),
    works: z.array(z.object({
      id: z.uuid(),
      name: z.string().min(1),
    }).strict()),
  }).strict()).max(100),
}).strict();

const toolRequestSchema = z.object({
  authorization: authorizationSchema,
  name: z.enum(CLIP_TOOL_NAMES),
  input: z.record(z.string(), z.unknown()),
}).strict();

function noStoreJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Cloudflare-CDN-Cache-Control": "no-store",
    },
  });
}

export async function handleAccountHubRequest(env: Bindings, request: Request): Promise<Response> {
  try {
    const path = new URL(request.url).pathname;
    if (path === CROSS_SERVICE_PATHS.serviceInternal.summary || path === CROSS_SERVICE_PATHS.serviceInternal.search) {
      return handleUnifiedRead(env, request);
    }
    if (request.method === "GET" && path === "/tools/list") {
      return Response.json({ tools: accountHubToolCatalog() }, { headers: TOOL_CATALOG_CACHE_HEADERS });
    }
    if (request.method === "POST" && path === "/tools/call") {
      const payload = await readBoundedJson(request, MAX_TOOL_REQUEST_BYTES, request.signal);
      const parsed = toolRequestSchema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
      }
      const data = await executeClipTool(env, parsed.data.authorization, parsed.data.name, parsed.data.input);
      return noStoreJson({ data });
    }
    if (request.method === "POST" && path === "/account/deletions") {
      const payload = await readBoundedJson(request, MAX_TOOL_REQUEST_BYTES, request.signal);
      const parsed = accountDeletionSchema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
      }
      const summary = await deleteAccountDeletedData(env, parsed.data);
      console.log(JSON.stringify({
        event: "clip_account_deletion_applied",
        type: parsed.data.type,
        circleId: parsed.data.circleId,
        workId: parsed.data.workId,
        deletedIssues: summary.deletedIssues,
        deletedEvents: summary.deletedEvents,
        deletedDebugFiles: summary.deletedDebugFiles,
        queuedR2Deletions: summary.queuedR2Deletions,
      }));
      return noStoreJson({ data: { deleted: true } });
    }
    return noStoreJson({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, 404);
  } catch (error) {
    if (error instanceof ApiError) {
      return noStoreJson({ error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }, error.status);
    }
    if (error instanceof z.ZodError) {
      return noStoreJson({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, 422);
    }
    console.error(JSON.stringify({
      event: "clip_account_hub_failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    return noStoreJson({ error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" } }, 500);
  }
}

export class AccountHubInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    return handleAccountHubRequest(this.env, request);
  }
}
