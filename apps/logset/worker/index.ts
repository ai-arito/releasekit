import { createApp } from "./app-base";
import * as Sentry from "@sentry/cloudflare";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Bindings } from "./types";
import { SECURITY_HEADERS } from "../shared/security-headers";
import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_TELEMETRY } from "../shared/tracking";
import { now, sha256 } from "./core/crypto";
import { flushCachePurgesOnSchedule } from "./core/public-cache";
import {
  loadPublicChangelog,
  normalizePublicPageFilter,
  parsePublicChangelogFilter,
  parsePublicPageFilter,
  publicChangelogCacheTag,
} from "./core/public-changelog";
import {
  PUBLIC_HTML_CSP,
  renderPublicChangelogHtml,
  renderPublicNotFoundHtml,
} from "./core/public-html";

export { AccountHubInternalApi } from "./internal/account-hub";

const app = createApp();

const PUBLIC_BROWSER_MAX_TTL_SECONDS = 900;
const PUBLIC_EDGE_MAX_TTL_SECONDS = 86_400;
const PUBLIC_VALID_NOT_FOUND_TTL_SECONDS = 60;
const PUBLIC_INVALID_ERROR_TTL_SECONDS = 300;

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
  ...SECURITY_HEADERS,
  "Content-Type": "application/json",
  "Cache-Control": "private, no-store",
  "Cloudflare-CDN-Cache-Control": "no-store",
};
const HEALTH_BODY = JSON.stringify({ status: "ok", service: "logset.arito" });

function secondsUntil(nextPublishAt: number | null, currentMs: number, maxSeconds: number): number {
  if (nextPublishAt === null) return maxSeconds;
  const remaining = Math.ceil((nextPublishAt - currentMs) / 1000);
  return Math.max(1, Math.min(maxSeconds, remaining));
}

function publicJsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...SECURITY_HEADERS,
    ...PUBLIC_CORS_HEADERS,
    "Content-Type": "application/json; charset=UTF-8",
    ...extra,
  };
}

function publicHtmlBaseHeaders(): Record<string, string> {
  return {
    ...SECURITY_HEADERS,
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
  if (!network || !(await env.PUBLIC_IP_LIMITER.limit({ key: network })).success) {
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
  const changelog = await loadPublicChangelog(env, publicId, currentMs, filter);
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
  if (!network || !(await env.PUBLIC_IP_LIMITER.limit({ key: network })).success) {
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
  const changelog = await loadPublicChangelog(env, publicId, currentMs, filter);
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

export default class LogsetWorker extends WorkerEntrypoint<Bindings> {
  async purgeTags(tags: string[]): Promise<CachePurgeResult> {
    if (!this.ctx.cache) throw new Error("Workers Cache is not enabled for LogsetWorker.");
    return this.ctx.cache.purge({ tags });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : HEALTH_BODY, { status: 200, headers: HEALTH_HEADERS });
    }
    if (url.pathname.startsWith("/o/") && request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...PUBLIC_PREFLIGHT_HEADERS } });
    }
    if (url.pathname.startsWith("/o/") && (request.method === "GET" || request.method === "HEAD")) {
      return handlePublicJson(request, this.env, url);
    }
    if (url.pathname.startsWith("/p/") && (request.method === "GET" || request.method === "HEAD")) {
      return handlePublicHtml(request, this.env, url);
    }
    if (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) {
      return sentryHandler.fetch(request, this.env, this.ctx);
    }
    return app.fetch(request, this.env, this.ctx);
  }

  override async scheduled(controller: ScheduledController): Promise<void> {
    await sentryHandler.scheduled(controller, this.env, this.ctx);
  }
}

const managementHandler = {
  fetch: async (request: Request, env: Bindings, ctx: ExecutionContext) => {
    const { default: managementApp } = await import("./management-app");
    return managementApp.fetch(request, env, ctx);
  },
  scheduled: (controller: ScheduledController, env: Bindings, _ctx: ExecutionContext) => scheduled(controller, env),
} satisfies ExportedHandler<Bindings>;
const sentryHandler = Sentry.withSentry(() => ({
  ...CLIP_TELEMETRY,
  environment: "worker",
  tracesSampleRate: 0,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpBodies: [],
    mcp: { inputs: false, outputs: false },
  },
  beforeSend(event) {
    return sanitizeSentryEvent(event);
  },
  beforeBreadcrumb(breadcrumb) {
    return sanitizeSentryBreadcrumb(breadcrumb);
  },
}), managementHandler);

async function scheduled(controller: ScheduledController, env: Bindings): Promise<void> {
  const tasks: Promise<void>[] = [flushCachePurgesOnSchedule(env)];
  if (new Date(controller.scheduledTime).getUTCMinutes() % 30 === 0) {
    tasks.push(cleanup(env));
  }
  const failures = (await Promise.allSettled(tasks))
    .flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Scheduled logset tasks failed.");
}

async function cleanup(env: Bindings): Promise<void> {
  const current = now();
  const databaseCleanup = await env.DB.batch([
    env.DB.prepare("DELETE FROM sso_flows WHERE expires_at <= ?").bind(current),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(current),
    env.DB.prepare("DELETE FROM sessions WHERE revoked_at IS NOT NULL"),
  ]);
  const [flows, expiredSessions, revokedSessions] = databaseCleanup;
  if (!flows || !expiredSessions || !revokedSessions) throw new Error("D1 cleanup did not return every statement result.");
  const sessionsDeleted = expiredSessions.meta.changes + revokedSessions.meta.changes;
  if (flows.meta.changes === 0 && sessionsDeleted === 0) return;
  console.log(JSON.stringify({
    message: "scheduled cleanup completed",
    ssoFlowsDeleted: flows.meta.changes,
    sessionsDeleted,
  }));
}
