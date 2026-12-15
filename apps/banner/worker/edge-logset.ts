import {
  PUBLIC_HTML_CSP,
  loadPublicChangelogFromDb,
  normalizePublicPageFilter,
  now,
  parsePublicChangelogFilter,
  parsePublicPageFilter,
  publicChangelogCacheTag,
  renderPublicChangelogHtml,
  renderPublicNotFoundHtml,
  sha256,
} from "@service-arito/logset-core/worker";
import type { Bindings } from "./types";

const PUBLIC_BROWSER_MAX_TTL_SECONDS = 900;
const PUBLIC_EDGE_MAX_TTL_SECONDS = 86_400;
const PUBLIC_VALID_NOT_FOUND_TTL_SECONDS = 60;
const PUBLIC_INVALID_ERROR_TTL_SECONDS = 300;

const LOGSET_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "connect-src 'self' https://clip.releasekit.example.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.google.com",
    "font-src 'self'",
    "frame-ancestors 'none'",
    "img-src 'self' data: blob: https://account.releasekit.example.com https://*.google-analytics.com https://www.googletagmanager.com",
    "object-src 'none'",
    "script-src 'self' https://static.cloudflareinsights.com https://www.googletagmanager.com",
    "style-src 'self'",
    "worker-src 'self' blob:",
  ].join("; "),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "X-Download-Options": "noopen",
  "X-Frame-Options": "DENY",
  "X-Permitted-Cross-Domain-Policies": "none",
  "X-XSS-Protection": "0",
};

const PUBLIC_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "ETag, Retry-After",
} as const;

const PUBLIC_PREFLIGHT_HEADERS = {
  ...PUBLIC_CORS_HEADERS,
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "If-None-Match",
  "Access-Control-Max-Age": "86400",
} as const;

const HEALTH_HEADERS: Record<string, string> = {
  ...LOGSET_SECURITY_HEADERS,
  "Content-Type": "application/json",
  "Cache-Control": "private, no-store",
  "Cloudflare-CDN-Cache-Control": "no-store",
};

const HEALTH_BODY = JSON.stringify({ status: "ok", service: "logset.arito" });

const LOGSET_STATIC_DOCS: Readonly<Record<string, { assetPath: string; contentType: string }>> = {
  "/llms.txt": { assetPath: "/edge/logset/llms.txt", contentType: "text/plain; charset=utf-8" },
  "/docs/public-json.md": { assetPath: "/edge/logset/docs/public-json.md", contentType: "text/markdown; charset=utf-8" },
  "/docs/mcp/setup.md": { assetPath: "/edge/logset/docs/mcp/setup.md", contentType: "text/markdown; charset=utf-8" },
  "/health.txt": { assetPath: "/edge/logset/health.txt", contentType: "text/plain; charset=utf-8" },
  "/favicon.png": { assetPath: "/edge/logset/favicon.png", contentType: "image/png" },
};

function secondsUntil(nextPublishAt: number | null, currentMs: number, maxSeconds: number): number {
  if (nextPublishAt === null) return maxSeconds;
  const remaining = Math.ceil((nextPublishAt - currentMs) / 1000);
  return Math.max(1, Math.min(maxSeconds, remaining));
}

function publicJsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...LOGSET_SECURITY_HEADERS,
    ...PUBLIC_CORS_HEADERS,
    "Content-Type": "application/json; charset=UTF-8",
    ...extra,
  };
}

function publicHtmlBaseHeaders(): Record<string, string> {
  return {
    ...LOGSET_SECURITY_HEADERS,
    "Content-Security-Policy": PUBLIC_HTML_CSP,
    "Referrer-Policy": "no-referrer",
    "Content-Type": "text/html; charset=UTF-8",
  };
}

function publicHtmlNotFound(method: string, ttlSeconds: number, cacheTag?: string): Response {
  const headers: Record<string, string> = {
    ...publicHtmlBaseHeaders(),
    "Cache-Control": `public, max-age=${ttlSeconds}`,
    "Cloudflare-CDN-Cache-Control": `public, max-age=${ttlSeconds}`,
  };
  if (cacheTag) headers["Cache-Tag"] = cacheTag;
  return new Response(method === "HEAD" ? null : renderPublicNotFoundHtml(), {
    status: 404,
    headers,
  });
}

function redirectToAccount(env: Bindings, url: URL, targetPath: string): Response {
  const origin = env.ACCOUNT_ORIGIN.replace(/\/+$/u, "");
  return new Response(null, {
    status: 302,
    headers: {
      ...LOGSET_SECURITY_HEADERS,
      "Cache-Control": "private, no-store",
      "Cloudflare-CDN-Cache-Control": "no-store",
      Location: `${origin}${targetPath}${url.search}`,
    },
  });
}

async function serveEdgeAsset(
  env: Bindings,
  request: Request,
  assetPath: string,
  contentType: string,
  securityHeaders: Readonly<Record<string, string>>,
): Promise<Response> {
  const assetUrl = new URL(assetPath, request.url);
  const assetResponse = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
  const headers = new Headers(assetResponse.headers);
  for (const [name, value] of Object.entries(securityHeaders)) {
    headers.set(name, value);
  }
  if (assetResponse.ok) {
    headers.set("Content-Type", contentType);
    headers.set("Cache-Control", "public, max-age=3600");
  } else {
    headers.set("Cache-Control", "no-store");
  }
  // Never store host-specific static docs in shared Workers Cache across Custom Domains.
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  return new Response(request.method === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
    headers,
  });
}

async function handlePublicJson(request: Request, env: Bindings, url: URL): Promise<Response> {
  const publicId = /^\/o\/([A-Za-z0-9_-]{16})\.json$/u.exec(url.pathname)?.[1];
  if (!publicId) {
    return Response.json(
      { error: { code: "NOT_FOUND", message: "更新履歴が見つかりません。" } },
      {
        status: 404,
        headers: publicJsonHeaders({
          "Cache-Control": `public, max-age=${PUBLIC_INVALID_ERROR_TTL_SECONDS}`,
          "Cloudflare-CDN-Cache-Control": `public, max-age=${PUBLIC_INVALID_ERROR_TTL_SECONDS}`,
        }),
      },
    );
  }
  const filter = parsePublicChangelogFilter(url);
  if (!filter) {
    return Response.json(
      { error: { code: "UNSUPPORTED_QUERY", message: "このURLでは channel と platform を1つずつだけ指定できます。" } },
      {
        status: 422,
        headers: publicJsonHeaders({
          "Cache-Control": `public, max-age=${PUBLIC_INVALID_ERROR_TTL_SECONDS}`,
          "Cloudflare-CDN-Cache-Control": `public, max-age=${PUBLIC_INVALID_ERROR_TTL_SECONDS}`,
        }),
      },
    );
  }
  const network = request.headers.get("CF-Connecting-IP");
  const limiter = env.LOGSET_PUBLIC_IP_LIMITER ?? env.PUBLIC_IP_LIMITER;
  if (!network || !(await limiter.limit({ key: network })).success) {
    return Response.json(
      { error: { code: "RATE_LIMITED" } },
      {
        status: 429,
        headers: publicJsonHeaders({
          "Cache-Control": "no-store",
          "Cloudflare-CDN-Cache-Control": "no-store",
          "Retry-After": "60",
        }),
      },
    );
  }

  const currentMs = now();
  const changelog = await loadPublicChangelogFromDb(env.LOGSET_DB, publicId, currentMs, filter);
  const tag = publicChangelogCacheTag(publicId);
  if (!changelog) {
    return Response.json(
      { error: { code: "NOT_FOUND", message: "更新履歴が見つかりません。" } },
      {
        status: 404,
        headers: publicJsonHeaders({
          "Cache-Control": `public, max-age=${PUBLIC_VALID_NOT_FOUND_TTL_SECONDS}`,
          "Cloudflare-CDN-Cache-Control": `public, max-age=${PUBLIC_VALID_NOT_FOUND_TTL_SECONDS}`,
          "Cache-Tag": tag,
        }),
      },
    );
  }

  const edgeTtl = secondsUntil(changelog.nextPublishAt, currentMs, PUBLIC_EDGE_MAX_TTL_SECONDS);
  const headers = new Headers(publicJsonHeaders({
    "Cache-Control": `public, max-age=${PUBLIC_BROWSER_MAX_TTL_SECONDS}, stale-while-revalidate=3600`,
    "Cloudflare-CDN-Cache-Control": `public, max-age=${edgeTtl}`,
    "Cache-Tag": tag,
    ETag: changelog.etag,
  }));
  if (request.headers.get("If-None-Match") === changelog.etag) {
    return new Response(null, { status: 304, headers });
  }
  const body = JSON.stringify(changelog.value);
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

async function handlePublicHtml(request: Request, env: Bindings, url: URL): Promise<Response> {
  const publicId = /^\/p\/([A-Za-z0-9_-]{16})$/u.exec(url.pathname)?.[1];
  if (!publicId) {
    return publicHtmlNotFound(request.method, PUBLIC_INVALID_ERROR_TTL_SECONDS);
  }
  const filter = parsePublicPageFilter(url);
  if (!filter) {
    return publicHtmlNotFound(request.method, PUBLIC_INVALID_ERROR_TTL_SECONDS);
  }
  const network = request.headers.get("CF-Connecting-IP");
  const limiter = env.LOGSET_PUBLIC_IP_LIMITER ?? env.PUBLIC_IP_LIMITER;
  if (!network || !(await limiter.limit({ key: network })).success) {
    return new Response(request.method === "HEAD" ? null : "Too Many Requests", {
      status: 429,
      headers: {
        ...publicHtmlBaseHeaders(),
        "Content-Type": "text/plain; charset=UTF-8",
        "Cache-Control": "no-store",
        "Cloudflare-CDN-Cache-Control": "no-store",
        "Retry-After": "60",
      },
    });
  }

  const currentMs = now();
  const changelog = await loadPublicChangelogFromDb(env.LOGSET_DB, publicId, currentMs, filter);
  const tag = publicChangelogCacheTag(publicId);
  if (!changelog) {
    return publicHtmlNotFound(request.method, PUBLIC_VALID_NOT_FOUND_TTL_SECONDS, tag);
  }

  const normalizedFilter = normalizePublicPageFilter(
    filter,
    changelog.value.primaryLocale,
    JSON.stringify(changelog.value.locales),
    JSON.stringify(changelog.value.updateTypes),
    JSON.stringify(changelog.hiddenPublicUpdateTypes),
  );
  const html = renderPublicChangelogHtml(changelog, {
    requestedLocale: normalizedFilter.lang,
    basePath: `/p/${publicId}`,
    channel: normalizedFilter.channel,
    platform: normalizedFilter.platform,
    hiddenTypes: normalizedFilter.hide,
  });
  const etag = `"${await sha256(html)}"`;
  const edgeTtl = secondsUntil(changelog.nextPublishAt, currentMs, PUBLIC_EDGE_MAX_TTL_SECONDS);
  const headers = new Headers({
    ...publicHtmlBaseHeaders(),
    "Cache-Control": `public, max-age=${PUBLIC_BROWSER_MAX_TTL_SECONDS}, stale-while-revalidate=3600`,
    "Cloudflare-CDN-Cache-Control": `public, max-age=${edgeTtl}`,
    "Cache-Tag": tag,
    ETag: etag,
  });
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : html, { status: 200, headers });
}

export async function handleLogsetEdgeRequest(request: Request, env: Bindings): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  const isRead = method === "GET" || method === "HEAD";

  if (url.pathname === "/api/health" && isRead) {
    return new Response(method === "HEAD" ? null : HEALTH_BODY, { status: 200, headers: HEALTH_HEADERS });
  }
  if (url.pathname.startsWith("/o/") && method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...LOGSET_SECURITY_HEADERS, ...PUBLIC_PREFLIGHT_HEADERS } });
  }
  if (url.pathname.startsWith("/o/") && isRead) {
    return handlePublicJson(request, env, url);
  }
  if (url.pathname.startsWith("/p/") && isRead) {
    return handlePublicHtml(request, env, url);
  }
  if (isRead && (url.pathname === "/" || url.pathname === "/app" || url.pathname.startsWith("/app/"))) {
    return redirectToAccount(env, url, "/app/changelogs");
  }
  if (isRead && (url.pathname === "/docs/guide" || url.pathname === "/guide")) {
    return redirectToAccount(env, url, "/docs/changelogs/guide");
  }
  const staticDoc = isRead ? LOGSET_STATIC_DOCS[url.pathname] : undefined;
  if (staticDoc) {
    return serveEdgeAsset(env, request, staticDoc.assetPath, staticDoc.contentType, LOGSET_SECURITY_HEADERS);
  }

  const noStoreHeaders = {
    ...LOGSET_SECURITY_HEADERS,
    "Cache-Control": "private, no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
  };
  if (
    url.pathname.startsWith("/api/")
    || url.pathname === "/mcp"
    || url.pathname.startsWith("/mcp/")
    || url.pathname.startsWith("/oauth/")
    || url.pathname.startsWith("/.well-known/")
    || url.pathname === "/authorize"
    || url.pathname === "/work-summary"
    || url.pathname === "/navigation/search"
  ) {
    return Response.json(
      { error: { code: "ROUTE_NOT_FOUND", message: "APIが見つかりません。" } },
      { status: 404, headers: noStoreHeaders },
    );
  }
  return new Response(method === "HEAD" ? null : "Not Found", {
    status: 404,
    headers: { ...noStoreHeaders, "Content-Type": "text/plain; charset=utf-8" },
  });
}

const BANNER_STATIC_DOCS: Readonly<Record<string, { assetPath: string; contentType: string }>> = {
  "/llms.txt": { assetPath: "/edge/banner/llms.txt", contentType: "text/plain; charset=utf-8" },
  "/docs/public-json.md": { assetPath: "/edge/banner/docs/public-json.md", contentType: "text/markdown; charset=utf-8" },
  "/docs/mcp/setup.md": { assetPath: "/edge/banner/docs/mcp/setup.md", contentType: "text/markdown; charset=utf-8" },
};

const BANNER_STATIC_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; object-src 'none'",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "X-Download-Options": "noopen",
  "X-Frame-Options": "SAMEORIGIN",
  "X-Permitted-Cross-Domain-Policies": "none",
  "X-XSS-Protection": "0",
};

export function tryServeBannerStaticDoc(request: Request, env: Bindings, pathname: string): Promise<Response> | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const doc = BANNER_STATIC_DOCS[pathname];
  if (!doc) return null;
  return serveEdgeAsset(env, request, doc.assetPath, doc.contentType, BANNER_STATIC_SECURITY_HEADERS);
}
