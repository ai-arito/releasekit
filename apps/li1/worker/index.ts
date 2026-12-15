import * as Sentry from "@sentry/cloudflare";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { NONCE, secureHeaders } from "hono/secure-headers";
import { THEME_COLORS, type Theme } from "@service-arito/brand";
import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_TELEMETRY } from "../shared/tracking";
import { now } from "./core/crypto";
import { retryIdempotentD1Operation } from "./core/d1-retry";
import { ApiError, errorResponse, requireSameOrigin } from "./core/http";
import { flushCachePurgesOnSchedule } from "./core/link-cache";
import { applyDueLinkSchedules } from "./core/link-controls";
import { publicRedirect } from "./public-redirect";
import { PUBLIC_FONT_PREFIX } from "./public-page";
import authRoutes from "./routes/auth";
import linkRoutes from "./routes/links";
import sharedRoutes from "./routes/shared";
import type { AppEnv, Bindings } from "./types";

export { AccountHubInternalApi } from "./internal/account-hub";

const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  const requestId = c.req.header("CF-Ray") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("X-Request-Id", requestId);
});

const securityHeaders = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    // GA4 は Google シグナルが有効なプロパティでは www.google.com/g/collect にも送る。
    connectSrc: ["'self'", "https://logset.releasekit.example.com", "https://cloudflareinsights.com", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://www.googletagmanager.com",
      "https://www.google.com", "https://clip.releasekit.example.com"],
    fontSrc: ["'self'"],
    frameAncestors: ["'none'"],
    imgSrc: ["'self'", "data:", "blob:", "https://account.releasekit.example.com", "https://*.google-analytics.com", "https://www.googletagmanager.com"],
    objectSrc: ["'none'"],
    scriptSrc: [...(import.meta.env.DEV ? [import.meta.env.REACT_REFRESH_CSP_HASH] : []), "'self'", "https://static.cloudflareinsights.com", "https://www.googletagmanager.com"],
    styleSrc: ["'self'", ...(import.meta.env.DEV ? [NONCE] : [])],
    // Sentry の Session Replay は記録の圧縮を blob: URL の Web Worker で行う。
    workerSrc: ["'self'", "blob:"],
  },
  referrerPolicy: "strict-origin-when-cross-origin",
});
app.use("*", securityHeaders);
app.use("*", async (c, next) => {
  await next();
  if (!import.meta.env.DEV) return;

  const response = c.res;
  const contentType = response.headers.get("Content-Type")?.toLowerCase();
  if (c.req.method !== "GET" || response.status !== 200 || !response.body || !contentType?.startsWith("text/html")) return;

  const nonce = NONCE(c, "styleSrc").slice("'nonce-".length, -1);
  const html = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  headers.delete("ETag");
  headers.delete("Last-Modified");
  c.res = new Response(html.replaceAll(import.meta.env.DEV_CSP_NONCE_PLACEHOLDER, nonce), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  c.header("Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
});

app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  await next();
});
app.use("/api/*", bodyLimit({
  maxSize: 64 * 1024,
  onError: () => {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストのサイズが上限を超えています。");
  },
}));
app.use("/api/*", requireSameOrigin);

const healthPayload = { status: "ok", service: "li1.arito" };
app.get("/api/health", (c) => c.json(healthPayload));
const healthApp = new Hono<AppEnv>();
healthApp.use("*", securityHeaders);
healthApp.get("/api/health", (c) => {
  c.header("X-Request-Id", c.req.header("CF-Ray") ?? crypto.randomUUID());
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json(healthPayload);
});
function redirectToAccount(c: import("hono").Context<AppEnv>, targetPath: string): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  const search = new URL(c.req.url).search;
  return c.redirect(`${c.env.ACCOUNT_ORIGIN}${targetPath}${search}`, 302);
}

app.get("/", (c) => {
  if (c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
    return redirectToAccount(c, "/app/links");
  }
  c.header("Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.redirect("/app", 302);
});
app.all("/index.html", (c) => {
  if (c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
    return redirectToAccount(c, "/app/links");
  }
  c.header("Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.redirect("/app", 302);
});
app.all("/app", (c, next) => {
  if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
    return redirectToAccount(c, "/app/links");
  }
  return next();
});
app.all("/app/*", (c, next) => {
  if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
    return redirectToAccount(c, "/app/links");
  }
  return next();
});
app.all("/guide/embed", (c, next) => {
  if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
    return redirectToAccount(c, "/docs/links/embed-guide");
  }
  return next();
});
app.route("/api/v1/auth", authRoutes);
app.route("/api/v1/shared", sharedRoutes);
app.route("/api/v1", linkRoutes);

app.notFound(async (c) => {
  const path = c.req.path;
  if (["/work-summary", "/navigation/search", "/links/issue", "/links/list", "/links/sources/backfill"].includes(path)) {
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, 404);
  }
  if (path.startsWith("/api/")) {
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.json({
      error: { code: "ROUTE_NOT_FOUND", message: "APIが見つかりません。", requestId: c.get("requestId") },
    }, 404);
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  const response = new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers: new Headers(asset.headers),
  });
  if (!response.headers.get("Content-Type")?.toLowerCase().includes("text/html")) return response;
  const rawTheme = getCookie(c, "__Host-li1_theme");
  const cookieTheme: Theme | null = rawTheme === "dark" || rawTheme === "light" || rawTheme === "system" ? rawTheme : null;
  const theme: Theme = cookieTheme ?? "system";
  response.headers.delete("ETag");
  response.headers.set("Cache-Control", "private, no-cache");
  response.headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  return new HTMLRewriter()
    .on("html", {
      element(element) {
        element.setAttribute("data-theme", theme);
        if (cookieTheme !== null) element.setAttribute("data-theme-source", "server");
      },
    })
    .on('meta[name="theme-color"]', {
      element(element) {
        if (theme !== "system") element.setAttribute("content", THEME_COLORS[theme]);
      },
    })
    .transform(response);
});

app.onError((error, c) => {
  if (c.req.path.startsWith("/api/v1/shared/") && error instanceof ApiError) {
    if (error.status === 401) return errorResponse(c, new ApiError(401, "UNAUTHORIZED", error.message));
    if (error.code === "INVALID_ORIGIN") return errorResponse(c, new ApiError(403, "FORBIDDEN", error.message));
    if (error.code === "INVALID_JSON" || error.status === 413) return errorResponse(c, new ApiError(422, "VALIDATION_ERROR", error.message));
    if (error.code === "INVALID_ACCOUNT_RESPONSE") return errorResponse(c, new ApiError(503, "INVALID_SERVICE_RESPONSE", error.message));
    if (error.code === "ACCOUNT_UNAVAILABLE") return errorResponse(c, new ApiError(503, "SERVICE_UNAVAILABLE", error.message));
  }
  return errorResponse(c, error);
});

const LINK_AUDIT_RETENTION_MS = 180 * 24 * 60 * 60 * 1_000;
const LINK_AUDIT_CLEANUP_LIMIT = 2_000;

const managementHandler = {
  fetch: async (request: Request, env: Bindings, ctx: ExecutionContext) => app.fetch(request, env, ctx),
  scheduled: (controller: ScheduledController, env: Bindings, ctx: ExecutionContext) => scheduled(controller, env, ctx),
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

async function scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext): Promise<void> {
  const tasks = [publishDueChanges(env, ctx.cache)];
  if (new Date(controller.scheduledTime).getUTCMinutes() % 30 === 0) tasks.push(cleanup(env));
  const failures = (await Promise.allSettled(tasks)).flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Scheduled tasks failed.");
}

async function publishDueChanges(env: Bindings, cache?: CacheContext): Promise<void> {
  const [applied] = await Promise.allSettled([applyDueLinkSchedules(env).then((counts) => {
    if (Object.values(counts).some((count) => count > 0)) console.log(JSON.stringify({ message: "scheduled link switches applied", ...counts }));
  })]);
  const [flushed] = await Promise.allSettled([flushCachePurgesOnSchedule(env, cache)]);
  const failures = [applied, flushed].flatMap((result) => result?.status === "rejected" ? [result.reason] : []);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Scheduled link switches and the purge flush failed.");
}

async function cleanup(env: Bindings): Promise<void> {
  const current = now();
  const auditCutoff = current - LINK_AUDIT_RETENTION_MS;
  const databaseCleanup = await retryIdempotentD1Operation("clean up expired authentication and audit rows", () => env.DB.batch([
    env.DB.prepare("DELETE FROM sso_flows WHERE expires_at <= ?").bind(current),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(current),
    env.DB.prepare("DELETE FROM sessions WHERE revoked_at IS NOT NULL"),
    env.DB.prepare(
      `DELETE FROM link_audit
       WHERE id IN (SELECT id FROM link_audit WHERE created_at < ? ORDER BY created_at LIMIT ?)`,
    ).bind(auditCutoff, LINK_AUDIT_CLEANUP_LIMIT),
  ]));
  const [flows, expiredSessions, revokedSessions, audits] = databaseCleanup;
  if (!flows || !expiredSessions || !revokedSessions || !audits) {
    throw new Error("D1 cleanup did not return every statement result.");
  }
  const sessionsDeleted = expiredSessions.meta.changes + revokedSessions.meta.changes;
  if (flows.meta.changes > 0 || sessionsDeleted > 0 || audits.meta.changes > 0) {
    console.log(JSON.stringify({
      message: "scheduled cleanup completed",
      ssoFlowsDeleted: flows.meta.changes,
      sessionsDeleted,
      linkAuditDeleted: audits.meta.changes,
    }));
  }
}

export default class Li1Worker extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const shortHost = new URL(this.env.SHORT_ORIGIN).hostname;
    if (url.hostname === shortHost) {
      if (url.pathname.startsWith(PUBLIC_FONT_PREFIX) && /\.woff2?$/.test(url.pathname) && ["GET", "HEAD"].includes(request.method)) return this.env.ASSETS.fetch(request);
      return publicRedirect(request, this.env);
    }
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/api/health") {
      return healthApp.fetch(request, this.env, this.ctx);
    }
    if (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) {
      return sentryHandler.fetch(request, this.env, this.ctx);
    }
    return app.fetch(request, this.env, this.ctx);
  }

  // purgeはそれを呼んだentrypointのキャッシュにだけ効くため、公開キャッシュを持つdefault entrypoint内で実行する。
  // 1回の呼び出しで複数のタグを消す（パージの回数制限はタグ数ではなく呼び出し回数で数える）。
  async purgeTags(tags: string[]): Promise<CachePurgeResult> {
    if (!this.ctx.cache) throw new Error("Workers Cache is not enabled for Li1Worker.");
    return this.ctx.cache.purge({ tags });
  }

  override async scheduled(controller: ScheduledController): Promise<void> {
    await sentryHandler.scheduled(controller, this.env, this.ctx);
  }
}
