import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";
import {
  serviceSummarySchema,
  serviceSearchSchema,
} from "../../shared/unified-contracts";
import { readBoundedJson } from "../core/contract-request";
import { workSummary, searchBanners } from "../core/navigation";
import {
  BANNER_TOOL_NAMES,
} from "../../shared/banner-tools";
import {
  accountDeletionSchema,
  deleteAccountTarget,
} from "../core/account-deletions";
import { BannerApiError, bannerToolCatalog } from "@service-arito/banner-core/worker";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";
import {
  applyWorkLanguageChange,
  validateWorkLanguageChange,
} from "../core/work-languages";
import { parseApplyRequest, parseValidateRequest, WireError } from "../core/work-language-wire";
import { languageRpc, readLanguageJson, withLanguageBudget } from "../core/work-language-transport";

const MAX_REQUEST_BYTES = 36 * 1024 * 1024;

const authorizationSchema = z
  .object({
    account: z
      .object({
        id: z.uuid(),
        email: z.email(),
        displayName: z.string().min(1),
        theme: z.enum(["system", "light", "dark"]),
        developerMode: z.boolean().optional().default(false),
      })
      .strict(),
    circles: z
      .array(
        z
          .object({
            id: z.uuid(),
            name: z.string().min(1),
            role: z.enum(["owner", "admin", "member", "integration"]),
            permissions: z.array(
              z.enum([
                "banner.view",
                "banner.create",
                "banner.update",
                "banner.delete",
              ]),
            ),
            works: z.array(
              z
                .object({
                  id: z.uuid(),
                  name: z.string().min(1),
                  languageSettings: z
                    .object({
                      primaryLocale: z.string().min(1).max(63),
                      locales: z
                        .array(z.string().min(1).max(63))
                        .min(1)
                        .max(20),
                    })
                    .strict()
                    .nullable(),
                })
                .strict(),
            ),
            workScoped: z.boolean().optional(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

const toolRequestSchema = z
  .object({
    authorization: authorizationSchema,
    name: z.enum(BANNER_TOOL_NAMES),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();

function noStoreJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  return Response.json(body, { ...init, headers });
}

function errorResponse(error: unknown): Response {
  if (error instanceof WireError) {
    return noStoreJson({ error: { code: error.code === "TIMEOUT" ? "WORK_LANGUAGE_TIMEOUT" : "INVALID_ACCOUNT_RESPONSE",
      message: "言語設定の同期を確認できませんでした。" } }, { status: 503 });
  }
  if (error instanceof ApiError || error instanceof BannerApiError) {
    return noStoreJson(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      },
      { status: error.status },
    );
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return noStoreJson(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "入力内容を確認してください。",
        },
      },
      { status: 422 },
    );
  }
  console.error(
    JSON.stringify({
      message: "account hub internal banner request failed",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "処理中に問題が発生しました。",
      },
    },
    { status: 500 },
  );
}

async function boundedJson(request: Request): Promise<unknown> {
  const contentLength = Number.parseInt(
    request.headers.get("Content-Length") ?? "0",
    10,
  );
  if (contentLength > MAX_REQUEST_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_REQUEST_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

export async function accountHubToolCatalog() {
  return bannerToolCatalog();
}

export async function handleAccountHubInternalRequest(
  env: Bindings,
  request: Request,
): Promise<Response> {
  try {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/tools/list") {
      return Response.json(
        { tools: await accountHubToolCatalog() },
        {
          headers: { "Cache-Control": "public, max-age=86400" },
        },
      );
    }
    if (request.method !== "POST") {
      return noStoreJson(
        { error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } },
        {
          status: 405,
          headers: { Allow: "POST" },
        },
      );
    }
    if (path === "/work-summary" || path === "/navigation/search") {
      const body = await readBoundedJson(
        request,
        CROSS_SERVICE_LIMITS.internalReadBytes,
      );
      const data =
        path === "/work-summary"
          ? await workSummary(env, serviceSummarySchema.parse(body))
          : await searchBanners(env, serviceSearchSchema.parse(body));
      return noStoreJson({ data });
    }
    if (path === "/work-languages/v2/validate" || path === "/work-languages/v2/apply") {
      return await withLanguageBudget(async (budget) => {
        let raw;
        try { raw = await languageRpc(budget, (window) => readLanguageJson(request, window)); }
        catch (error) {
          if (error instanceof WireError && error.code !== "TIMEOUT") throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
          throw error;
        }
        if (path.endsWith("/validate")) {
          let input;
          try { input = await languageRpc(budget, async (window) => {
            const parsed = await parseValidateRequest(raw); window.check(); return parsed;
          }); } catch (error) {
            if (error instanceof WireError && error.code !== "TIMEOUT") throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
            throw error;
          }
          await validateWorkLanguageChange(env, input, budget);
          budget.check();
          return noStoreJson({ data: { ...input, result: "validated" } });
        }
        let input;
        try { input = await languageRpc(budget, async (window) => {
          const parsed = await parseApplyRequest(raw); window.check(); return parsed;
        }); } catch (error) {
          if (error instanceof WireError && error.code !== "TIMEOUT") throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
          throw error;
        }
        const data = await applyWorkLanguageChange(env, input, budget);
        budget.check();
        return noStoreJson({ data });
      }).catch((error: unknown) => {
        if (error instanceof WireError || error instanceof ApiError) throw error;
        throw new ApiError(503, "WORK_LANGUAGE_UNAVAILABLE", "言語設定の同期を確認できませんでした。");
      });
    }
    if (path === "/account/deletions") {
      await deleteAccountTarget(
        env,
        accountDeletionSchema.parse(await boundedJson(request)),
      );
      return Response.json(
        { data: { deleted: true } },
        {
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    }
    if (path !== "/tools/call") {
      return noStoreJson(
        { error: { code: "NOT_FOUND", message: "処理が見つかりません。" } },
        { status: 404 },
      );
    }
    const input = toolRequestSchema.parse(await boundedJson(request));
    const { executeBannerTool } = await import("../core/banner-tools");
    const data = await executeBannerTool(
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

export class AccountHubInternalApi extends WorkerEntrypoint<Bindings> {
  override fetch(request: Request): Promise<Response> {
    return handleAccountHubInternalRequest(this.env, request);
  }
}
