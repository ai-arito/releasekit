import { handleSharedInternalRequest, INTERNAL_NO_STORE_HEADERS } from "./shared";
import { revokeOwnedSession } from "../core/session-revocation";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { CROSS_SERVICE_LIMITS, CROSS_SERVICE_PATHS, type BannerLi1LinksResponse } from "@service-arito/brand/contracts";
import { issueServiceLink, listServiceLinks, verifyInternalSession } from "../core/shared-account";
import { authorizeBannerSession, consumeInternalSsoCode } from "../core/internal-sso";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";
import { workLanguagesFromRow } from "../core/work-languages";
import { touchSession } from "../core/auth";
import { handleWorkLanguageCurrentRequest, handleWorkLanguageInitializeRequest } from "../core/work-language-sync";

const consumeSchema = z.object({
  clientId: z.literal("banner"),
  redirectUri: z.literal("https://banner.releasekit.example.com/api/v1/auth/callback"),
  code: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  codeVerifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u),
}).strict();

const authorizationSchema = z.object({
  userId: z.uuid(),
  accountSessionId: z.uuid(),
}).strict();

const workSchema = z.object({
  workId: z.uuid(),
}).strict();

const circleSchema = z.object({
  circleId: z.uuid(),
}).strict();

const createPublicJsonLinkSchema = authorizationSchema.extend({
  circleId: z.uuid(),
  workId: z.uuid(),
  locale: z.string().trim().min(1).max(63),
}).strict();

const listBannerLi1LinksSchema = authorizationSchema.extend({
  circleId: z.uuid(),
  workId: z.uuid().nullable().optional(),
  query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

export async function resolveBannerWork(
  db: D1Database,
  workId: string,
): Promise<{
  id: string;
  circleId: string;
  languageSettings: { primaryLocale: string; locales: string[] } | null;
} | null> {
  const work = await db.prepare(
    `SELECT work.id, work.circle_id, work.primary_locale, work.enabled_locales_json
     FROM works work
     JOIN circles circle ON circle.id = work.circle_id AND circle.status = 'active'
     WHERE work.id = ? AND work.status = 'active'`,
  ).bind(workId).first<{
    id: string;
    circle_id: string;
    primary_locale: string | null;
    enabled_locales_json: string | null;
  }>();
  return work ? {
    id: work.id,
    circleId: work.circle_id,
    languageSettings: workLanguagesFromRow(work),
  } : null;
}

export async function resolveBannerCircle(
  db: D1Database,
  circleId: string,
): Promise<{
  id: string;
  works: Array<{
    id: string;
    languageSettings: { primaryLocale: string; locales: string[] } | null;
  }>;
} | null> {
  const circle = await db.prepare(
    "SELECT id FROM circles WHERE id = ? AND status = 'active'",
  ).bind(circleId).first<{ id: string }>();
  if (!circle) return null;
  const works = await db.prepare(
    `SELECT id, primary_locale, enabled_locales_json
     FROM works
     WHERE circle_id = ? AND status = 'active'
     ORDER BY created_at ASC, id ASC`,
  ).bind(circleId).all<{
    id: string;
    primary_locale: string | null;
    enabled_locales_json: string | null;
  }>();
  return {
    id: circle.id,
    works: works.results.map((work) => ({
      id: work.id,
      languageSettings: workLanguagesFromRow(work),
    })),
  };
}

function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: INTERNAL_NO_STORE_HEADERS });
  }
  console.error(JSON.stringify({
    message: "banner internal request failed",
    error: error instanceof Error ? error.message : String(error),
  }));
  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" } },
    { status: 500, headers: INTERNAL_NO_STORE_HEADERS },
  );
}

async function jsonInput(request: Request): Promise<unknown> {
  const contentLength = Number.parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (contentLength > 16 * 1024) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > 16 * 1024) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストが大きすぎます。");
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(422, "INVALID_REQUEST", "リクエストを確認できませんでした。");
  }
}

function normalizeLocale(value: string): string {
  try {
    const locales = Intl.getCanonicalLocales(value.trim());
    if (locales.length !== 1 || !locales[0]) throw new RangeError("Invalid locale");
    return locales[0];
  } catch {
    throw new ApiError(422, "INVALID_LOCALE", "言語コードを確認してください。");
  }
}

export async function createBannerPublicJsonLink(
  env: Bindings,
  input: z.infer<typeof createPublicJsonLinkSchema>,
  defer?: (operation: Promise<unknown>) => void,
): Promise<unknown> {
  await verifyInternalSession(env, input, defer);
  const authorization = await authorizeBannerSession(env, input);
  const circle = authorization.circles.find((item) => item.id === input.circleId);
  if (!circle?.permissions.includes("banner.view") || !circle.linkPermissions.includes("link.create")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  const work = circle.works.find((item) => item.id === input.workId);
  if (!work) {
    throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  }
  const locale = normalizeLocale(input.locale);
  if (!work.languageSettings?.locales.includes(locale)) {
    throw new ApiError(422, "PUBLIC_URL_NOT_FOUND", "この言語の公開JSON URLはありません。");
  }
  const destinationUrl = new URL(
    `/public/v1/works/${encodeURIComponent(input.workId)}/banners.json`,
    "https://banner.releasekit.example.com",
  );
  destinationUrl.searchParams.set("locale", locale);
  return issueServiceLink(env, {
    source: "banner", userId: input.userId, circleId: input.circleId, workId: input.workId,
    destinationUrl: destinationUrl.toString(), issuanceId: `${input.workId}:${locale}`,
  });
}

export async function listBannerLi1Links(
  env: Bindings,
  input: z.infer<typeof listBannerLi1LinksSchema>,
  defer?: (operation: Promise<unknown>) => void,
): Promise<BannerLi1LinksResponse> {
  await verifyInternalSession(env, input, defer);
  const authorization = await authorizeBannerSession(env, input);
  const circle = authorization.circles.find((item) => item.id === input.circleId);
  if (!circle?.permissions.includes("banner.view") || !circle.linkPermissions.includes("link.view")) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  if (input.workId && !circle.works.some((item) => item.id === input.workId)) {
    throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  }
  return listServiceLinks(env, {
    circleId: input.circleId,
    ...(input.workId !== undefined ? { workId: input.workId } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
}

export async function handleBannerInternalRequest(
  env: Bindings,
  request: Request,
  defer?: (operation: Promise<unknown>) => void,
): Promise<Response> {
  try {
    if (request.method !== "POST") {
      return Response.json({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTが必要です。" } }, {
        status: 405,
        headers: { Allow: "POST" },
      });
    }
    const shared = await handleSharedInternalRequest(env, request, defer);
    if (shared) return shared;
    const path = new URL(request.url).pathname;
    if (path === "/work-languages/v2/current") return handleWorkLanguageCurrentRequest(env, request);
    if (path === "/work-languages/v2/initialize") return handleWorkLanguageInitializeRequest(env, request, "banner", defer);
    if (path === "/sso/consume") {
      const input = consumeSchema.parse(await jsonInput(request));
      return Response.json({ data: await consumeInternalSsoCode(env.DB, input) });
    }
    if (path === "/sessions/revoke") {
      const input = z.object({ userId: z.uuid(), accountSessionId: z.uuid() }).strict().parse(await jsonInput(request));
      return Response.json({ data: await revokeOwnedSession(env.DB, input.userId, input.accountSessionId) });
    }
    if (path === "/authorization") {
      const input = authorizationSchema.parse(await jsonInput(request));
      const touch = touchSession(env, { userId: input.userId, sessionId: input.accountSessionId });
      if (defer) defer(touch);
      else await touch;
      return Response.json({ data: await authorizeBannerSession(env, input) }, { headers: INTERNAL_NO_STORE_HEADERS });
    }
    if (path === "/works/resolve") {
      const input = workSchema.parse(await jsonInput(request));
      return Response.json({ data: await resolveBannerWork(env.DB, input.workId) });
    }
    if (path === "/circles/resolve") {
      const input = circleSchema.parse(await jsonInput(request));
      return Response.json({ data: await resolveBannerCircle(env.DB, input.circleId) });
    }
    if (path === CROSS_SERVICE_PATHS.accountInternal.bannerLink) {
      const input = createPublicJsonLinkSchema.parse(await jsonInput(request));
      return Response.json({ data: await createBannerPublicJsonLink(env, input, defer) });
    }
    if (path === CROSS_SERVICE_PATHS.accountInternal.bannerLi1Links) {
      const input = listBannerLi1LinksSchema.parse(await jsonInput(request));
      return Response.json({ data: await listBannerLi1Links(env, input, defer) });
    }
    return Response.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, { status: 404, headers: INTERNAL_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, { status: 422, headers: INTERNAL_NO_STORE_HEADERS });
    }
    return errorResponse(error);
  }
}

export class BannerInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    return handleBannerInternalRequest(this.env, request, (operation) => this.ctx.waitUntil(operation));
  }
}
