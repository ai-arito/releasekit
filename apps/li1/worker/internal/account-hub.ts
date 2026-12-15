import { CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { Li1ApiError } from "@service-arito/li1-core/worker";
import { backfillSourcesSchema, li1LinkListRequestSchema, li1SearchRequestSchema, li1SummaryRequestSchema, serviceLinkIssueSchema } from "../../shared/unified-contracts";
import { backfillLinkSources, issueServiceLink } from "../core/link-sources";
import { listServiceLinks, readLinkSummary, searchLinks } from "../core/unified-read";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { LINK_TOOL_CATALOG, LINK_TOOL_NAMES, LINK_TOOL_USAGE_SCOPE } from "../../shared/link-tools";
import { executeLinkTool, LINK_TOOL_INPUT_SCHEMAS } from "../core/link-tools";
import { applyCircleLifecycle, detachDeletedWork } from "../core/links";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";

const MAX_REQUEST_BYTES = 64 * 1024;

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
    permissions: z.array(z.enum(["link.view", "link.create", "link.update", "link.delete"])),
    works: z.array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict()),
    workScoped: z.boolean().optional(),
  }).strict()).max(100),
}).strict();

const circleLifecycleSchema = z.object({
  circleId: z.uuid(),
  event: z.enum(["deletion_requested", "deleted"]),
}).strict();

const toolRequestSchema = z.object({
  authorization: authorizationSchema,
  name: z.enum(LINK_TOOL_NAMES),
  input: z.record(z.string(), z.unknown()),
}).strict();

const deletionNoticeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("circle.deleted"),
    circleId: z.uuid(),
    workId: z.null(),
    occurredAt: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    type: z.literal("work.deleted"),
    circleId: z.uuid(),
    workId: z.uuid(),
    occurredAt: z.number().int().nonnegative(),
  }).strict(),
]);

const TOOL_CATALOG_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
  "Cache-Tag": "tool-catalog",
};

function noStoreJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  return Response.json(body, { ...init, headers });
}

async function boundedJson(request: Request): Promise<unknown> {
  const contentLength = Number.parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (contentLength > MAX_REQUEST_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  if (!request.body) throw new ApiError(422, "VALIDATION_ERROR", "JSONが必要です。");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) { await reader.cancel(); throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。"); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } finally { reader.releaseLock(); }
}

function errorResponse(error: unknown): Response {
  if (error instanceof ApiError || error instanceof Li1ApiError) {
    return noStoreJson({ error: { code: error.code, message: error.message, details: error.details } }, {
      status: error.status,
    });
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return noStoreJson({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, {
      status: 422,
    });
  }
  console.error(JSON.stringify({
    message: "account hub internal li1 request failed",
    error: error instanceof Error ? error.message : String(error),
  }));
  return noStoreJson({ error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" } }, {
    status: 500,
  });
}

export function accountHubToolCatalog() {
  return LINK_TOOL_NAMES.map((name) => ({
    name,
    ...LINK_TOOL_CATALOG[name],
    destructive: name === "delete_link",
    usageScope: LINK_TOOL_USAGE_SCOPE,
    inputSchema: z.toJSONSchema(LINK_TOOL_INPUT_SCHEMAS[name]),
  }));
}

export class AccountHubInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    try {
      if (request.method === "GET" && path === "/tools/list") {
        return Response.json({ tools: accountHubToolCatalog() }, { headers: TOOL_CATALOG_CACHE_HEADERS });
      }
      if (request.method !== "POST") {
        return noStoreJson({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } }, {
          status: 405,
          headers: { Allow: "POST" },
        });
      }
      if (path === CROSS_SERVICE_PATHS.serviceInternal.summary) {
        return noStoreJson({ data: await readLinkSummary(this.env, li1SummaryRequestSchema.parse(await boundedJson(request))) });
      }
      if (path === CROSS_SERVICE_PATHS.serviceInternal.search) {
        return noStoreJson({ data: await searchLinks(this.env, li1SearchRequestSchema.parse(await boundedJson(request))) });
      }
      if (path === CROSS_SERVICE_PATHS.serviceInternal.issueLink) {
        return noStoreJson({ data: await issueServiceLink(this.env, serviceLinkIssueSchema.parse(await boundedJson(request))) });
      }
      if (path === CROSS_SERVICE_PATHS.serviceInternal.listLinks) {
        return noStoreJson({ data: await listServiceLinks(this.env, li1LinkListRequestSchema.parse(await boundedJson(request))) });
      }
      if (path === CROSS_SERVICE_PATHS.serviceInternal.backfillSources) {
        return noStoreJson({ data: await backfillLinkSources(this.env, backfillSourcesSchema.parse(await boundedJson(request))) });
      }
      if (path === "/account/deletions") {
        const notice = deletionNoticeSchema.parse(await boundedJson(request));
        if (notice.type === "circle.deleted") {
          await applyCircleLifecycle(this.env, { circleId: notice.circleId, event: "deleted" });
        } else {
          await detachDeletedWork(this.env, { circleId: notice.circleId, workId: notice.workId });
        }
        console.log(JSON.stringify({
          message: "account deletion applied",
          type: notice.type,
          circleId: notice.circleId,
          workId: notice.workId,
          occurredAt: notice.occurredAt,
        }));
        return noStoreJson({ data: { deleted: true } });
      }
      if (path === "/circles/lifecycle") {
        const input = circleLifecycleSchema.parse(await boundedJson(request));
        return noStoreJson({ data: await applyCircleLifecycle(this.env, input) });
      }
      if (path !== "/tools/call") {
        return noStoreJson({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, { status: 404 });
      }
      const input = toolRequestSchema.parse(await boundedJson(request));
      const data = await executeLinkTool(
        this.env,
        input.authorization,
        input.name,
        input.input,
      );
      return noStoreJson({ data });
    } catch (error) {
      if (error instanceof ApiError && error.status === 413 && [CROSS_SERVICE_PATHS.serviceInternal.summary,
        CROSS_SERVICE_PATHS.serviceInternal.search, CROSS_SERVICE_PATHS.serviceInternal.issueLink,
        CROSS_SERVICE_PATHS.serviceInternal.listLinks, CROSS_SERVICE_PATHS.serviceInternal.backfillSources].some(value => value === path)) {
        return errorResponse(new ApiError(422, "VALIDATION_ERROR", error.message));
      }
      return errorResponse(error);
    }
  }
}
