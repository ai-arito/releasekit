import { circleCacheTag, LINK_EDGE_TTL_SECONDS, linkCacheTag } from "./core/link-cache";
import { LINK_CODE_PATTERN } from "../shared/link-code";
import { REPORT_CONTACT } from "../shared/contact";
import { forwardedLocation } from "../shared/forward-query";
import type { Bindings } from "./types";
import { publicPageMarkup } from "./public-page";

const securityHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex",
};

const noStore = { "Cache-Control": "no-store", "Cloudflare-CDN-Cache-Control": "no-store" };
const edgeCached = { "Cache-Control": "no-store", "Cloudflare-CDN-Cache-Control": `public, max-age=${LINK_EDGE_TTL_SECONDS}` };

type UnavailableKind = 404 | 410 | "stopped" | "paused" | 429;

const pages: Record<UnavailableKind, { status: 404 | 410 | 429 | 503; title: string; heading: string; message: string; error: string; detail: string }> = {
  404: {
    status: 404, title: "このリンクは無効です", heading: "このリンクは無効です", message: "リンクを共有した方にご確認ください",
    error: "LINK_NOT_FOUND", detail: "このリンクは無効です。",
  },
  410: {
    status: 410, title: "このリンクは現在利用できません", heading: "このリンクは現在利用できません", message: "",
    error: "LINK_UNAVAILABLE", detail: "このリンクは現在利用できません。",
  },
  stopped: {
    status: 410,
    title: "このリンクは運営者が停止しました",
    heading: "このリンクは<br>運営者が停止しました",
    message: "リンク先が links.releasekit.example.com の利用規約で禁止している内容にあたるため、転送を止めています",
    error: "LINK_STOPPED",
    detail: "このリンクは運営者が停止しました。",
  },
  429: {
    status: 429, title: "しばらくしてからもう一度お試しください", heading: "しばらくしてから<br>もう一度お試しください", message: "",
    error: "RATE_LIMITED", detail: "しばらくしてからもう一度お試しください。",
  },
  paused: {
    status: 503,
    title: "このリンクは現在一時停止中です",
    heading: "このリンクは<br>現在一時停止中です",
    message: "リンクを共有した方が転送を一時的に止めています。しばらくしてからもう一度お試しください",
    error: "LINK_PAUSED",
    detail: "このリンクは現在一時停止中です。",
  },
};

function acceptQualities(accept: string): Map<string, number> {
  const qualities = new Map<string, number>();
  for (const part of accept.split(",")) {
    const [range, ...parameters] = part.split(";").map((item) => item.trim().toLowerCase());
    if (!range) continue;
    const q = parameters.find((item) => item.startsWith("q="));
    const value = q === undefined ? 1 : Number(q.slice(2));
    qualities.set(range, Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0);
  }
  return qualities;
}

function prefersJson(request: Request): boolean {
  const qualities = acceptQualities(request.headers.get("Accept") ?? "");
  const json = qualities.get("application/json") ?? 0;
  return json > 0 && json > (qualities.get("text/html") ?? 0);
}

function reportLink(code: string | null): string {
  const subject = code ? `links.releasekit.example.com/${code} の通報` : "links.releasekit.example.com の通報";
  return `mailto:${REPORT_CONTACT}?subject=${encodeURIComponent(subject)}`;
}

const CODE_SLOT = "LI1CODE";
const pageTemplates = new Map<string, string>();

function unavailablePage(request: Request, kind: UnavailableKind, headers: Record<string, string>, code: string | null = null): Response {
  const { status, title, message, error, detail } = pages[kind];
  if (prefersJson(request)) {
    return new Response(JSON.stringify({ error: { code: error, message: detail } }), {
      status,
      headers: { ...securityHeaders, "Content-Type": "application/json; charset=utf-8", Vary: "Accept", ...headers },
    });
  }
  const templateKey = code === null ? String(kind) : `${kind}:code`;
  let template = pageTemplates.get(templateKey);
  if (template === undefined) {
    const slot = code === null ? null : CODE_SLOT;
    template = publicPageMarkup({ title, message, kind, contactHref: reportLink(slot), code: slot });
    pageTemplates.set(templateKey, template);
  }
  const body = code === null ? template : template.replaceAll(CODE_SLOT, code);
  return new Response(body, {
    status,
    headers: {
      ...securityHeaders,
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'",
      "Content-Type": "text/html; charset=utf-8",
      Vary: "Accept",
      ...headers,
    },
  });
}

type PublishedLink = {
  destination_url: string;
  scheduled_url: string | null;
  switch_at: number | null;
  revert_at: number | null;
  switched_at: number | null;
  revert_url: string | null;
  forward_query: number;
  circle_id: string;
  source: "manual" | "banner" | "logset";
  circle_suspended: number;
  stopped: number;
  paused: number;
};

export async function publicRedirect(request: Request, env: Bindings): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") {
    const requestedHeaders = request.headers.get("Access-Control-Request-Headers")?.trim();
    return new Response(null, {
      status: 204,
      headers: {
        ...securityHeaders,
        ...noStore,
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        ...(requestedHeaders ? { "Access-Control-Allow-Headers": requestedHeaders } : {}),
        "Access-Control-Max-Age": "86400",
        Allow: "GET, HEAD, OPTIONS",
        Vary: "Access-Control-Request-Headers",
      },
    });
  }
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { ...securityHeaders, ...noStore, Allow: "GET, HEAD, OPTIONS" } });
  }
  if (url.pathname === "/") {
    return new Response(null, { status: 302, headers: { ...securityHeaders, ...noStore, Location: env.APP_ORIGIN } });
  }
  const code = url.pathname.slice(1);
  if (!LINK_CODE_PATTERN.test(code)) {
    const cacheHeaders = { "Cache-Control": "public, max-age=300", "Cloudflare-CDN-Cache-Control": "public, max-age=300" };
    if (prefersJson(request)) return unavailablePage(request, 404, cacheHeaders);
    return new Response(request.method === "HEAD" ? null : "Not Found", {
      status: 404,
      headers: { ...securityHeaders, ...cacheHeaders, "Content-Type": "text/plain; charset=utf-8", Vary: "Accept" },
    });
  }

  const network = request.headers.get("CF-Connecting-IP");
  if (!network || !(await env.PUBLIC_REDIRECT_LIMITER.limit({ key: network })).success) {
    return unavailablePage(request, 429, { ...noStore, "Retry-After": "60", "Access-Control-Expose-Headers": "Retry-After" }, code);
  }

  const link = await env.DB.prepare(
    `SELECT l.destination_url, l.forward_query, l.circle_id, l.source,
       sc.destination_url AS scheduled_url, sc.switch_at, sc.revert_at, sc.switched_at, sc.revert_url,
       EXISTS (SELECT 1 FROM suspended_circles s WHERE s.circle_id = l.circle_id) AS circle_suspended,
       EXISTS (SELECT 1 FROM link_suspensions x WHERE x.code = l.code) AS stopped,
       l.paused_at IS NOT NULL AS paused
     FROM links l LEFT JOIN link_schedules sc ON sc.link_id = l.id WHERE l.code = ?`,
  ).bind(code).first<PublishedLink>();
  if (!link) {
    return unavailablePage(request, 404, {
      "Cache-Control": "no-store",
      "Cloudflare-CDN-Cache-Control": "public, max-age=60",
      "Cache-Tag": linkCacheTag(code),
    }, code);
  }

  const tags = `${linkCacheTag(code)},${circleCacheTag(link.circle_id)}`;
  if (link.stopped) return unavailablePage(request, "stopped", { ...edgeCached, "Cache-Tag": tags }, code);
  if (link.circle_suspended) return unavailablePage(request, 410, { ...edgeCached, "Cache-Tag": tags }, code);
  if (link.paused) return unavailablePage(request, "paused", { ...edgeCached, "Cache-Tag": tags }, code);
  let destination = link.destination_url;
  const now = Date.now();
  let nextChange: number | null = null;
  if (link.switch_at !== null && link.scheduled_url !== null) {
    if (link.switched_at === null && now < link.switch_at) {
      nextChange = link.switch_at;
    } else if (link.switched_at === null || destination === link.scheduled_url) {
      if (link.revert_at !== null && now >= link.revert_at) {
        destination = link.revert_url ?? destination;
      } else {
        destination = link.scheduled_url;
        nextChange = link.revert_at;
      }
    }
  }
  const location = link.forward_query === 1 && url.search
    ? forwardedLocation(destination, url.searchParams)
    : destination;
  const edgeTtl = nextChange === null ? LINK_EDGE_TTL_SECONDS
    : Math.min(LINK_EDGE_TTL_SECONDS, Math.floor((nextChange - now) / 1000));
  const browserTtl = Math.min(edgeTtl, link.source === "banner" || link.source === "logset" ? 300 : 60);
  return new Response(null, {
    status: 302,
    headers: {
      ...securityHeaders,
      "Cache-Control": `public, max-age=${browserTtl}, s-maxage=${edgeTtl}`,
      "Cloudflare-CDN-Cache-Control": `public, max-age=${edgeTtl}`,
      "Cache-Tag": tags,
      Location: location,
    },
  });
}
