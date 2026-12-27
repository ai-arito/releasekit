import { Hono } from "hono";
import { z } from "zod";
import { cachedPublicWork, resolvePublicCircle, resolvePublicWork } from "../core/account";
import {
  getWorkLanguageSettings,
  normalizeLocale,
  now,
  publicBannersForWork,
  publicMedia,
  BANNER_BROWSER_TTL_SECONDS,
  BANNER_EDGE_TTL_SECONDS,
  BANNER_STALE_WHILE_REVALIDATE_SECONDS,
  MEDIA_TTL_SECONDS,
  PUBLIC_NOT_FOUND_TTL_SECONDS,
  bannerMediaCacheTag,
  publicBannerCacheTags,
  publicMediaCacheTags,
  secondsUntil,
  workBannerCacheTag,
} from "@service-arito/banner-core/worker";
import { ApiError } from "../core/http";
import type { AppEnv } from "../types";

const publicRoutes = new Hono<AppEnv>();
export const mediaRoutes = new Hono<AppEnv>();

export const PUBLIC_SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "Access-Control-Allow-Origin": "*",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

for (const routes of [publicRoutes, mediaRoutes]) routes.options("*", () => new Response(null, {
  status: 204,
  headers: {
    ...PUBLIC_SECURITY_HEADERS,
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Max-Age": "86400",
  },
}));

publicRoutes.get("/works/:workId/banners.json", async (c) => {
  const requestedLocale = c.req.query("locale");
  let locale: string;
  try {
    locale = normalizeLocale(requestedLocale ?? "");
  } catch {
    throw new ApiError(400, "INVALID_LOCALE", "localeにBCP 47形式の言語コードを指定してください。");
  }
  const workId = z.uuid().safeParse(c.req.param("workId"));
  const cached = workId.success ? cachedPublicWork(workId.data) : null;
  const [work, settings] = workId.success && cached === undefined
    ? await Promise.all([resolvePublicWork(c.env, workId.data), getWorkLanguageSettings(c.env.DB, workId.data)])
    : [cached, undefined];
  const current = now();
  const data = work
    ? await publicBannersForWork(
        { db: c.env.DB, publicOrigin: c.env.APP_ORIGIN, publicMediaOrigin: c.env.PUBLIC_MEDIA_ORIGIN },
        work, locale, current, settings,
      )
    : null;
  const browserTtl = data ? secondsUntil(data.nextChangeAt, current, BANNER_BROWSER_TTL_SECONDS) : PUBLIC_NOT_FOUND_TTL_SECONDS;
  const edgeTtl = data ? secondsUntil(data.nextChangeAt, current, BANNER_EDGE_TTL_SECONDS) : PUBLIC_NOT_FOUND_TTL_SECONDS;
  const browserCacheControl = data
    ? `public, max-age=${browserTtl}, stale-while-revalidate=${BANNER_STALE_WHILE_REVALIDATE_SECONDS}`
    : `public, max-age=${browserTtl}`;
  return new Response(JSON.stringify({ banners: data?.banners ?? [] }), {
    headers: {
      ...PUBLIC_SECURITY_HEADERS,
      "Cache-Control": browserCacheControl,
      "Cloudflare-CDN-Cache-Control": `public, max-age=${edgeTtl}`,
      ...(work && data
        ? { "Cache-Tag": publicBannerCacheTags(work.circleId, work.id) }
        : workId.success ? { "Cache-Tag": workBannerCacheTag(workId.data) } : {}),
      "Content-Type": "application/json; charset=UTF-8",
    },
  });
});

mediaRoutes.get("/media/:bannerId/:locale", async (c) => {
  const bannerId = z.uuid().safeParse(c.req.param("bannerId"));
  let locale: string | null = null;
  try {
    locale = normalizeLocale(c.req.param("locale"));
  } catch {
    locale = null;
  }
  const media = bannerId.success && locale
    ? await publicMedia(
        {
          db: c.env.DB,
          media: c.env.MEDIA,
          resolvePublicWork: id => resolvePublicWork(c.env, id),
          resolvePublicCircle: id => resolvePublicCircle(c.env, id),
        },
        bannerId.data,
        locale,
        c.req.method === "GET" ? c.req.header("Range") ?? null : null,
        c.req.method === "GET" ? c.req.header("If-Range") ?? null : null,
        c.req.header("If-None-Match"),
      )
    : { status: 404 as const, nextChangeAt: null };
  const current = now();
  if (media.status === 404) {
    const ttl = secondsUntil(media.nextChangeAt, current, PUBLIC_NOT_FOUND_TTL_SECONDS);
    return new Response("Not Found", {
      status: 404,
      headers: {
        ...PUBLIC_SECURITY_HEADERS,
        "Cache-Control": `public, max-age=${ttl}`,
        "Cloudflare-CDN-Cache-Control": `public, max-age=${ttl}`,
        ...(bannerId.success ? { "Cache-Tag": bannerMediaCacheTag(bannerId.data) } : {}),
      },
    });
  }
  const headers = new Headers(PUBLIC_SECURITY_HEADERS);
  media.object.writeHttpMetadata(headers);
  headers.set("Content-Type", media.contentType);
  headers.set("ETag", media.object.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  if (media.status === 416) {
    headers.set("Cache-Control", "no-store");
    headers.set("Cloudflare-CDN-Cache-Control", "no-store");
    headers.set("Content-Range", `bytes */${media.object.size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  const ttl = secondsUntil(media.endsAt, current, MEDIA_TTL_SECONDS);
  const versionParam = c.req.query("v");
  const isVersioned = typeof versionParam === "string" && /^\d+$/u.test(versionParam);
  headers.set("Cache-Control", isVersioned && ttl > 0 ? `public, max-age=${ttl}, immutable` : `public, max-age=${ttl}`);
  headers.set("Cloudflare-CDN-Cache-Control", `public, max-age=${ttl}`);
  headers.set("Cache-Tag", publicMediaCacheTags({
    bannerId: c.req.param("bannerId"),
    circleId: media.owner.circleId,
    workId: media.owner.workId,
  }));
  if (media.status === 304) return new Response(null, { status: 304, headers });
  if (media.status === 206) {
    const end = media.range.offset + media.range.length - 1;
    headers.set("Content-Range", `bytes ${media.range.offset}-${end}/${media.object.size}`);
    headers.set("Content-Length", String(media.range.length));
  } else {
    headers.set("Content-Length", String(media.object.size));
  }
  return new Response(media.object.body, { status: media.status, headers });
});

export default publicRoutes;
