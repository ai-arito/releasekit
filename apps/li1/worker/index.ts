import { transientD1Response } from "@service-arito/brand";
import * as Sentry from "@sentry/cloudflare";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_TELEMETRY } from "../shared/tracking";
import { flushCachePurgesOnSchedule } from "./core/link-cache";
import { applyDueLinkSchedules, now, retryIdempotentD1Operation } from "@service-arito/li1-core/worker";
import { publicRedirect } from "./public-redirect";
import { PUBLIC_FONT_PREFIX } from "./public-page";
import type { AppEnv, Bindings } from "./types";

const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  const requestId = c.req.header("CF-Ray") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("X-Request-Id", requestId);
});

const securityHeaders = secureHeaders({
  xFrameOptions: "DENY",
  strictTransportSecurity: "max-age=63072000; includeSubDomains; preload",
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    baseUri: ["'none'"],
    formAction: ["'self'"],
    // GA4 は Google シグナルが有効なプロパティでは www.google.com/g/collect にも送る。
    connectSrc: ["'self'", "https://logset.releasekit.example.com", "https://cloudflareinsights.com", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://www.googletagmanager.com",
      "https://www.google.com", "https://clip.releasekit.example.com"],
    fontSrc: ["'self'"],
    frameAncestors: ["'none'"],
    imgSrc: ["'self'", "data:", "blob:", "https://releasekit.app", "https://*.google-analytics.com", "https://www.googletagmanager.com"],
    objectSrc: ["'none'"],
    scriptSrc: ["'self'", "https://static.cloudflareinsights.com", "https://www.googletagmanager.com"],
    styleSrc: ["'self'"],
    // Sentry の Session Replay は記録の圧縮を blob: URL の Web Worker で行う。
    workerSrc: ["'self'", "blob:"],
  },
  referrerPolicy: "strict-origin-when-cross-origin",
});
app.use("*", securityHeaders);

app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  await next();
});
app.get("/api/health", (c) => c.json({ status: "ok", service: "li1.arito" }));

function redirectToAccount(c: import("hono").Context<AppEnv>, targetPath: string): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  const search = new URL(c.req.url).search;
  return c.redirect(`${c.env.ACCOUNT_ORIGIN}${targetPath}${search}`, 302);
}

app.on("GET", ["/", "/login", "/app", "/app/*"], (c) => redirectToAccount(c, "/app/links"));
app.all("/index.html", (c) => redirectToAccount(c, "/app/links"));
app.get("/guide/embed", (c) => redirectToAccount(c, "/docs/links/embed-guide"));

app.notFound(async (c) => {
  const path = c.req.path;
  if (["/work-summary", "/navigation/search", "/links/issue", "/links/list", "/links/sources/backfill"].includes(path)) {
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, 404);
  }
  if (path.startsWith("/api/")) {
    return c.json({
      error: { code: "ROUTE_NOT_FOUND", message: "APIが見つかりません。", requestId: c.get("requestId") },
    }, 404);
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  return new Response(asset.body, asset);
});

app.onError((error, c) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  const overloaded = transientD1Response(error, c.req.path, { requestId: c.get("requestId") });
  if (overloaded) return overloaded;
  Sentry.captureException(error);
  console.error(JSON.stringify({
    message: "unhandled request error",
    error: error.message,
    requestId: c.get("requestId"),
    path: c.req.path,
  }));
  return c.json({
    error: {
      code: "INTERNAL_ERROR",
      message: "処理中に問題が発生しました。",
      requestId: c.get("requestId"),
    },
  }, 500);
});

const LINK_AUDIT_RETENTION_MS = 180 * 24 * 60 * 60 * 1_000;
const LINK_AUDIT_CLEANUP_LIMIT = 2_000;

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
}), { scheduled });

async function scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext): Promise<void> {
  const tasks = [publishDueChanges(env, ctx.cache)];
  if (new Date(controller.scheduledTime).getUTCMinutes() % 30 === 0) tasks.push(cleanup(env));
  const failures = (await Promise.allSettled(tasks)).flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Scheduled tasks failed.");
}

async function publishDueChanges(env: Bindings, cache?: CacheContext): Promise<void> {
  const [applied] = await Promise.allSettled([applyDueLinkSchedules(env.DB).then((counts) => {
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

let shortOrigin: { origin: string; hostname: string } | undefined;

export default class Li1Worker extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const origin = this.env.SHORT_ORIGIN;
    if (shortOrigin?.origin !== origin) shortOrigin = { origin, hostname: new URL(origin).hostname };
    if (url.hostname === shortOrigin.hostname) {
      if (url.pathname.startsWith(PUBLIC_FONT_PREFIX) && /\.woff2?$/.test(url.pathname) && ["GET", "HEAD"].includes(request.method)) return this.env.ASSETS.fetch(request);
      return publicRedirect(request, this.env);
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
