import { clearPublicWorkCache } from "./core/account";
import * as Sentry from "@sentry/cloudflare";
import {
  deletePendingMedia, drainLegacyBannerCacheMutations, now,
  queueLegacyWorkLanguagePurges, reconcileWorkLanguageCacheReceipts,
} from "@service-arito/banner-core/worker";
import { WorkerEntrypoint } from "cloudflare:workers";
import { handleLogsetEdgeRequest, tryServeBannerStaticDoc } from "./edge-logset";
import {
  flushUnifiedEdgeCachePurges,
  flushUnifiedEdgeCachePurgesOnSchedule,
  type UnifiedEdgeFlushResult,
} from "./edge-purge";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { ApiError, errorResponse } from "./core/http";
import { normalizePublicCacheRequest } from "./core/public-cache";
import { limitPublicRequest } from "./core/rate-limit";
import publicRoutes, { mediaRoutes, PUBLIC_SECURITY_HEADERS } from "./routes/public";
import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_TELEMETRY } from "../shared/tracking";
import type { AppEnv, Bindings } from "./types";

const app = new Hono<AppEnv>();
const PUBLIC_MEDIA_PATH_PREFIX = "/public/v2/media/";

app.use("*", async (c, next) => {
  const requestId = c.req.header("CF-Ray") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("X-Request-Id", requestId);
});

app.use("*", async (c, next) => {
  await next();
  c.header(
    "Cross-Origin-Resource-Policy",
    c.req.path.startsWith(PUBLIC_MEDIA_PATH_PREFIX) ? "cross-origin" : "same-origin",
  );
});

const appSecureHeaders = secureHeaders({
  xFrameOptions: "DENY",
  strictTransportSecurity: "max-age=63072000; includeSubDomains; preload",
  crossOriginResourcePolicy: false,
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    baseUri: ["'none'"],
    formAction: ["'self'"],
    // GA4 はGoogle シグナルが有効なプロパティでは www.google.com/g/collect にも送る。
    connectSrc: ["'self'", "https://logset.releasekit.example.com", "https://clip.releasekit.example.com", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://www.googletagmanager.com", "https://www.google.com"],
    fontSrc: ["'self'"],
    frameAncestors: ["'none'"],
    imgSrc: ["'self'", "data:", "blob:", "https://releasekit.app", "https://*.google-analytics.com", "https://www.googletagmanager.com"],
    mediaSrc: ["'self'", "blob:"],
    objectSrc: ["'none'"],
    // Vite injects the React Refresh bootstrap and HMR styles only during development.
    scriptSrc: [
      "'self'",
      ...(import.meta.env.DEV ? ["'unsafe-inline'"] : []),
      "https://www.googletagmanager.com",
    ],
    styleSrc: ["'self'", ...(import.meta.env.DEV ? ["'unsafe-inline'"] : [])],
    // Sentry の Session Replay は記録の圧縮に blob: URL の Web Worker を使う。
    workerSrc: ["'self'", "blob:"],
  },
  referrerPolicy: "strict-origin-when-cross-origin",
});

app.use("*", async (c, next) => {
  if (c.req.path.startsWith("/public/")) {
    await next();
    for (const [name, value] of Object.entries(PUBLIC_SECURITY_HEADERS)) c.res.headers.set(name, value);
    return;
  }
  await appSecureHeaders(c, next);
});

app.use("/public/*", async (c, next) => {
  try {
    if (c.req.method !== "OPTIONS") await limitPublicRequest(c.env, c.req.raw);
  } catch (error) {
    if (error instanceof ApiError && error.code === "RATE_LIMITED") c.header("Retry-After", "60");
    throw error;
  }
  await next();
});

app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  await next();
});
app.get("/api/health", (c) => c.json({ status: "ok", service: "banner.arito" }));

function redirectToAccount(c: import("hono").Context<AppEnv>, targetPath: string): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  const search = new URL(c.req.url).search;
  return c.redirect(`${c.env.ACCOUNT_ORIGIN}${targetPath}${search}`, 302);
}

app.on("GET", ["/", "/login", "/app", "/app/*"], (c) => redirectToAccount(c, "/app/banners"));
app.all("/index.html", (c) => redirectToAccount(c, "/app/banners"));
app.route("/public/v1", publicRoutes);
app.route("/public/v2", mediaRoutes);

app.notFound(async (c) => {
  const path = c.req.path;
  if (
    path.startsWith("/api/")
    || path.startsWith("/public/")
    || path === "/mcp"
    || path.startsWith("/mcp/")
    || path.startsWith("/oauth/")
    || path.startsWith("/.well-known/")
    || path === "/authorize"
    || path === '/work-summary'
    || path === '/navigation/search'
    || path.startsWith('/work-context/')
    || path.startsWith('/preferences/')
    || path.startsWith('/sessions/')
  ) {
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.json({
      error: { code: "ROUTE_NOT_FOUND", message: "APIが見つかりません。", requestId: c.get("requestId") },
    }, 404);
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  const headers = new Headers(asset.headers);
  const type = asset.headers.get("Content-Type");
  if (type?.startsWith("text/") && !/;\s*charset=/iu.test(type)) headers.set("Content-Type", `${type}; charset=utf-8`);
  return new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
});

app.onError((error, c) => errorResponse(c, error));

export default class BannerWorker extends WorkerEntrypoint<Bindings> {
  override fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const logsetHost = this.env.LOGSET_PUBLIC_ORIGIN
      ? new URL(this.env.LOGSET_PUBLIC_ORIGIN).hostname
      : "logset.releasekit.example.com";
    if (url.hostname === logsetHost) {
      return handleLogsetEdgeRequest(request, this.env);
    }
    const staticDoc = tryServeBannerStaticDoc(request, this.env, url.pathname);
    if (staticDoc) return staticDoc;
    if (url.pathname.startsWith("/public/v1/") || url.pathname.startsWith("/public/v2/")) {
      if (url.pathname.startsWith("/public/v1/media/")) {
        return Promise.resolve(new Response("Not Found", {
          status: 404,
          headers: {
            ...PUBLIC_SECURITY_HEADERS,
            "Cache-Control": "no-store",
            "Cloudflare-CDN-Cache-Control": "no-store",
          },
        }));
      }
      return Promise.resolve(app.fetch(normalizePublicCacheRequest(request), this.env, this.ctx));
    }
    if (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) {
      return sentryHandler.fetch(request, this.env, this.ctx);
    }
    return Promise.resolve(app.fetch(request, this.env, this.ctx));
  }

  purgeTags(tags: string[]): Promise<CachePurgeResult> {
    if (!this.ctx.cache) throw new Error("Workers Cache is not enabled for BannerWorker.");
    clearPublicWorkCache();
    return this.ctx.cache.purge({ tags });
  }

  flushPublicCachePurges(): Promise<UnifiedEdgeFlushResult> {
    if (!this.ctx.cache) throw new Error("Workers Cache is not enabled for BannerWorker.");
    return flushUnifiedEdgeCachePurges(this.env.DB, this.env.LOGSET_DB, (tags) => this.purgeTags(tags));
  }

  override async scheduled(controller: ScheduledController): Promise<void> {
    await sentryHandler.scheduled(controller, this.env, this.ctx);
  }
}

const edgeHandler = {
  fetch: async (request: Request, env: Bindings, ctx: ExecutionContext) => app.fetch(request, env, ctx),
  scheduled: (_controller: ScheduledController, env: Bindings, ctx: ExecutionContext) => cleanup(env, ctx),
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
  initialScope: { tags: { service: "banner", environment: "worker" } },
  beforeSend(event) {
    return sanitizeSentryEvent(event);
  },
  beforeBreadcrumb(breadcrumb) {
    return sanitizeSentryBreadcrumb(breadcrumb);
  },
}), edgeHandler);

async function cleanup(env: Bindings, ctx: ExecutionContext): Promise<void> {
  await queueLegacyWorkLanguagePurges(env.DB);
  await drainLegacyBannerCacheMutations(env.DB);
  if (ctx.cache) {
    const cache = ctx.cache;
    await flushUnifiedEdgeCachePurgesOnSchedule(env.DB, env.LOGSET_DB, (tags) => {
      clearPublicWorkCache();
      return cache.purge({ tags });
    });
  }
  await reconcileWorkLanguageCacheReceipts(env.DB);
  await deletePendingMedia({ db: env.DB, media: env.MEDIA });
  const current = now();
  const databaseCleanup = await env.DB.batch([
    env.DB.prepare("DELETE FROM sso_flows WHERE expires_at <= ?").bind(current),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(current),
    env.DB.prepare("DELETE FROM sessions WHERE revoked_at IS NOT NULL"),
  ]);
  const [flows, expiredSessions, revokedSessions] = databaseCleanup;
  if (!flows || !expiredSessions || !revokedSessions) throw new Error("D1 cleanup did not return every statement result.");
  const sessionsDeleted = expiredSessions.meta.changes + revokedSessions.meta.changes;
  if (flows.meta.changes > 0 || sessionsDeleted > 0) {
    console.log(JSON.stringify({
      message: "scheduled cleanup completed",
      ssoFlowsDeleted: flows.meta.changes,
      sessionsDeleted,
    }));
  }
}
