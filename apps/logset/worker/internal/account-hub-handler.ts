import { z } from "zod";
import {
  CHANGELOG_TOOL_CATALOG,
  CHANGELOG_TOOL_NAMES,
  CHANGELOG_TOOL_USAGE_SCOPE,
} from "../../shared/changelog-tools";
import { CHANGELOG_TOOL_INPUT_SCHEMAS, executeChangelogTool } from "../core/changelog-tools";
import { ApiError } from "../core/http";
import { CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";
import { logsetServiceSummaryRequestSchema, logsetServiceSearchRequestSchema } from "../../shared/cross-service";
import { readWorkSummary, searchWorkEntries } from "../core/unified-read";
import { readBoundedJson } from "../core/contract-http";
import type { Bindings } from "../types";
import {
  accountDeletionSchema,
  applyAccountWorkLanguages,
  deleteAccountDeletedData,
  validateAccountWorkLanguages,
} from "../core/changelogs";
import {
  currentAccountWorkLanguages,
  parseWorkLanguageApply,
  parseWorkLanguageValidate,
  withWorkLanguageDeadline,
  workLanguageJson,
} from "../core/work-languages";

const MAX_REQUEST_BYTES = 128 * 1024;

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
    permissions: z.array(z.enum(["logset.view", "logset.create", "logset.update", "logset.delete"])),
    workScoped: z.boolean().optional(),
    works: z.array(z.object({
      id: z.uuid(),
      name: z.string().min(1),
      languageSettings: z.object({
        primaryLocale: z.string().min(1).max(63),
        locales: z.array(z.string().min(1).max(63)).min(1).max(20),
      }).strict().nullable(),
    }).strict()),
  }).strict()).max(100),
}).strict();

const toolRequestSchema = z.object({
  authorization: authorizationSchema,
  name: z.enum(CHANGELOG_TOOL_NAMES),
  input: z.record(z.string(), z.unknown()),
}).strict();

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
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_REQUEST_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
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
    message: "account hub internal logset request failed",
    error: error instanceof Error ? error.message : String(error),
  }));
  return noStoreJson({ error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" } }, {
    status: 500,
  });
}

export function accountHubToolCatalog() {
  return CHANGELOG_TOOL_NAMES.map((name) => ({
    name,
    ...CHANGELOG_TOOL_CATALOG[name],
    usageScope: CHANGELOG_TOOL_USAGE_SCOPE,
    inputSchema: z.toJSONSchema(CHANGELOG_TOOL_INPUT_SCHEMAS[name], { io: "input" }),
  }));
}

export async function handleAccountHubInternalRequest(env: Bindings, request: Request): Promise<Response> {
  try {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/tools/list") {
      return Response.json({ tools: accountHubToolCatalog() }, { headers: TOOL_CATALOG_CACHE_HEADERS });
    }
    if (request.method !== "POST") {
      return noStoreJson({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } }, {
        status: 405,
        headers: { Allow: "POST" },
      });
    }
    if (path === "/work-summary") {
      const input = logsetServiceSummaryRequestSchema.parse(await readBoundedJson(request.body, CROSS_SERVICE_LIMITS.internalReadBytes));
      return noStoreJson({ data: await readWorkSummary(env, input) });
    }
    if (path === "/navigation/search") {
      const input = logsetServiceSearchRequestSchema.parse(await readBoundedJson(request.body, CROSS_SERVICE_LIMITS.internalReadBytes));
      return noStoreJson({ data: await searchWorkEntries(env, input) });
    }
    if (path === "/account/deletions") {
      const input = accountDeletionSchema.parse(await boundedJson(request));
      const deletedPublicIds = await deleteAccountDeletedData(env, input);
      console.log(JSON.stringify({
        message: "account deletion applied",
        type: input.type,
        circleId: input.circleId,
        workId: input.workId,
        deletedPublicIds,
      }));
      return Response.json({ data: { deleted: true } }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (path === "/work-languages/v2/validate" || path === "/work-languages/v2/apply") {
      return await withWorkLanguageDeadline(async (deadline) => {
        const value = await workLanguageJson(request, deadline);
        if (path.endsWith("/validate")) {
          const input = await parseWorkLanguageValidate(value);
          deadline.check();
          await currentAccountWorkLanguages(env, input, deadline);
          deadline.check();
          await validateAccountWorkLanguages(env, input);
          deadline.check();
          return noStoreJson({ data: { ...input, result: "validated" } });
        }
        const input = await parseWorkLanguageApply(value);
        deadline.check();
        const receipt = await applyAccountWorkLanguages(env, input, deadline);
        deadline.check();
        return noStoreJson({ data: receipt });
      });
    }
    if (path !== "/tools/call") {
      return noStoreJson({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, { status: 404 });
    }
    const input = toolRequestSchema.parse(await boundedJson(request));
    const data = await executeChangelogTool(
      env,
      input.authorization,
      input.name,
      input.input,
    );
    return noStoreJson({ data });
  } catch (error) {
    return errorResponse(error);
  }
}
