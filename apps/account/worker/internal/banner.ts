import { bannerInternalHandler } from "./shared";
import { z } from "zod";
import { CROSS_SERVICE_LIMITS, CROSS_SERVICE_PATHS, type BannerLi1LinksResponse } from "@service-arito/brand/contracts";
import { identitySchema, issueServiceLink, listServiceLinks, internalLinkSession } from "../core/shared-account";
import { authorizeBannerSession } from "../core/internal-sso";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";
import { resolveBannerWork, resolveBannerCircle } from "../core/banner-public";

const workSchema = z.object({
  workId: z.uuid(),
}).strict();

const circleSchema = z.object({
  circleId: z.uuid(),
}).strict();

const createPublicJsonLinkSchema = identitySchema.extend({
  circleId: z.uuid(),
  workId: z.uuid(),
  locale: z.string().trim().min(1).max(63),
}).strict();

const listBannerLi1LinksSchema = identitySchema.extend({
  circleId: z.uuid(),
  workId: z.uuid().nullable().optional(),
  query: z.string().trim().max(CROSS_SERVICE_LIMITS.searchQuery).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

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
  authorization: Awaited<ReturnType<typeof authorizeBannerSession>>,
): Promise<unknown> {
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
  authorization: Awaited<ReturnType<typeof authorizeBannerSession>>,
): Promise<BannerLi1LinksResponse> {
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

export const handleBannerInternalRequest = bannerInternalHandler({
  "/works/resolve": (env, body) => resolveBannerWork(env.DB, workSchema.parse(body).workId),
  "/circles/resolve": (env, body) => resolveBannerCircle(env.DB, circleSchema.parse(body).circleId),
  [CROSS_SERVICE_PATHS.accountInternal.bannerLink]: async (env, body, defer) => {
    const input = createPublicJsonLinkSchema.parse(body);
    const session = await internalLinkSession(env, input, defer);
    return createBannerPublicJsonLink(env, input, await authorizeBannerSession(env, session));
  },
  [CROSS_SERVICE_PATHS.accountInternal.bannerLi1Links]: async (env, body, defer) => {
    const input = listBannerLi1LinksSchema.parse(body);
    const session = await internalLinkSession(env, input, defer);
    return listBannerLi1Links(env, input, await authorizeBannerSession(env, session));
  },
});
