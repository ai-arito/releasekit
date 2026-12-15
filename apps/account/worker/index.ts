import { isPublicUninstrumentedRequest } from "./core/request-telemetry";
import { recordOAuthTokenFailure } from "./core/oauth-token-diagnostics";
import { ACCOUNT_ORIGIN } from "../shared/services";
import { getOAuthApi, OAuthProvider, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { IMAGE_INPUT_MAX_BYTES, isImageUploadRequest } from "../shared/media";
import { ApiError, errorResponse, readThemeCookie, requireSameOrigin } from "./core/http";
import {
  enforceBindingRateLimit,
  positiveIntegerEnv,
  purgeExpiredApiMcpUsage,
  purgeExpiredAuditLogs,
  purgeExpiredDailyBudgets,
  requestNetworkKey,
  reserveDailyBudget,
} from "./core/db";
import { ACCOUNT_MCP_SCOPES, isAccountMcpScope, type AccountMcpScope } from "../shared/mcp-scopes";
import { THEME_COLORS, type Theme } from "../shared/theme";
import {
  deletePendingMedia as deletePendingBannerMedia,
  drainLegacyBannerCacheMutations,
  queueLegacyWorkLanguagePurges,
  reconcileWorkLanguageCacheReceipts,
} from "@service-arito/banner-core/worker";
import { hasSensitiveQueryParam, redactSensitivePath, sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_DSN, CLIP_TELEMETRY, TRACKING_ORIGIN } from "../shared/tracking";
import { purgeExpiredDeletionRequests } from "./core/deletion";
import { purgeExpiredIntegrationAccess } from "./core/integration-access";
import { purgeExpiredInternalSsoCodes } from "./core/internal-sso";
import { purgeExpiredEmailVerificationChallenges } from "./core/email-verification";
import { purgeExpiredEmailLoginLinks, purgeExpiredTemporaryData } from "./core/temporary-data";
import {
  purgeDeliveredServiceDeletionNotifications,
  retryServiceDeletionNotifications,
} from "./core/service-deletion-notifications";
import { purgeExpiredIntentNavigationRequests } from "./core/intent-navigation";
import { now } from "./core/crypto";
import { retryWorkLanguageSynchronization } from "./core/work-language-sync";
import { handleRegistrationEmailQueue, type EmailQueueJob } from "./core/registration-email-queue";
import { handleBotInboundEmail } from "./core/bot-mail";
import { cleanupMcpSessions } from "./mcp/account-mcp-store";
import { ACCOUNT_MCP_RESOURCE, AccountMcpApiHandler, type AccountMcpGrantProps } from "./mcp/account-mcp";
import accountRoutes from "./routes/account";
import authRoutes from "./routes/auth";
import bannerRoutes from "./routes/banner";
import circleRoutes from "./routes/circles";
import clipRoutes from "./routes/clip";
import integrationRoutes from "./routes/integrations";
import integrationAccessRoutes from "./routes/integration-access";
import invitationRoutes from "./routes/invitations";
import li1Routes from "./routes/li1";
import logsetRoutes from "./routes/logset";
import navigationRoutes from "./routes/navigation";
import sharedAccountRoutes from "./routes/shared-account";
import ssoRoutes from "./routes/sso";
import type { AppEnv, Bindings } from "./types";

export { Li1InternalApi } from "./internal/li1";
export { BannerInternalApi } from "./internal/banner";
export { LogsetInternalApi } from "./internal/logset";
export { ClipInternalApi } from "./internal/clip";

const SERVICE_DELETION_NOTIFICATION_CRON = "*/10 * * * *";

const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  const requestId = c.req.header("X-Request-Id") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("X-Request-Id", requestId);
});

const apiBodyLimit = bodyLimit({
  maxSize: 1 * 1024 * 1024,
  onError: (_c) => {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストのサイズが上限を超えています。");
  },
});
const imageBodyLimit = bodyLimit({
  maxSize: IMAGE_INPUT_MAX_BYTES,
  onError: (_c) => {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "画像は10MB以下にしてください。");
  },
});
const bannerMediaBodyLimit = bodyLimit({
  maxSize: 6 * 1024 * 1024,
  onError: (c) => {
    const maxMegabytes = Math.floor(Number.parseInt(c.env.BANNER_MAX_MEDIA_BYTES || "5242880", 10) / 1024 / 1024);
    throw new ApiError(
      413,
      "PAYLOAD_TOO_LARGE",
      `ファイルが大きすぎます。画像または動画はファイル1つあたり${maxMegabytes}MB以下にしてください。`,
    );
  },
});
const clipDifBodyLimit = bodyLimit({
  maxSize: 51 * 1024 * 1024,
  onError: (_c) => {
    throw new ApiError(413, "DEBUG_FILE_TOO_LARGE", "デバッグシンボルは 50MiB 以下にしてください。");
  },
});
const clipSourceMapBodyLimit = bodyLimit({
  maxSize: 20 * 1024 * 1024,
  onError: (_c) => {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Source Map のサイズが上限（20MiB）を超えています。");
  },
});
function isBannerMediaUploadRequest(method: string, pathname: string): boolean {
  if (method === "POST") {
    return pathname === "/api/v1/banner/banners"
      || /^\/api\/v1\/banner\/circles\/[^/]+\/banners$/u.test(pathname);
  }
  if (method === "PATCH") {
    return /^\/api\/v1\/banner\/banners\/[^/]+$/u.test(pathname);
  }
  return false;
}
function isClipDifUploadRequest(method: string, pathname: string): boolean {
  return method === "POST" && /^\/api\/v1\/clip\/projects\/[^/]+\/symbols\/dif$/u.test(pathname);
}
function isClipSourceMapUploadRequest(method: string, pathname: string): boolean {
  return method === "POST" && /^\/api\/v1\/clip\/projects\/[^/]+\/symbols\/sourcemap$/u.test(pathname);
}
app.use("/api/*", (c, next) => isImageUploadRequest(c.req.method, c.req.path)
  ? imageBodyLimit(c, next)
  : isBannerMediaUploadRequest(c.req.method, c.req.path)
    ? bannerMediaBodyLimit(c, next)
    : isClipDifUploadRequest(c.req.method, c.req.path)
      ? clipDifBodyLimit(c, next)
      : isClipSourceMapUploadRequest(c.req.method, c.req.path)
        ? clipSourceMapBodyLimit(c, next)
        : apiBodyLimit(c, next));
app.use("/integration/v1/token", bodyLimit({
  maxSize: 16 * 1024,
  onError: (_c) => {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストのサイズが上限を超えています。");
  },
}));
app.use("/integration/v1/tools/call", bodyLimit({
  maxSize: 15 * 1024 * 1024,
  onError: (_c) => {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストのサイズが上限を超えています。");
  },
}));
const SSO_TOKEN_PATH = "/api/v1/sso/token";
app.use("/api/*", (c, next) => c.req.path === SSO_TOKEN_PATH
  ? next()
  : requireSameOrigin(c, next));

const healthPayload = { status: "ok", service: "account.arito" };
app.get("/api/health", (c) => c.json(healthPayload));
app.route("/api/v1/auth", authRoutes);
app.route("/api/v1", sharedAccountRoutes);
app.route("/api/v1/account", accountRoutes);
app.route("/api/v1/circles", circleRoutes);
app.route("/api/v1/invitations", invitationRoutes);
app.route("/api/v1/banner", bannerRoutes);
app.route("/api/v1/clip", clipRoutes);
app.route("/api/v1/li1", li1Routes);
app.route("/api/v1/logset", logsetRoutes);
app.route("/api/v1/navigation", navigationRoutes);
app.route("/api/v1/integrations", integrationRoutes);
app.route("/integration/v1", integrationAccessRoutes);
app.route("/api/v1/sso", ssoRoutes);

app.get("/.well-known/openid-configuration", (c) => c.text("Not Found", 404));
app.get("/favicon.ico", (c) => c.redirect("/favicon.png", 308));

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({
      error: {
        code: "ROUTE_NOT_FOUND",
        message: "APIが見つかりません。",
        requestId: c.get("requestId"),
      },
    }, 404);
  }
  const assetUrl = new URL(c.req.url);
  if (assetUrl.pathname === "/.well-known/security.txt") assetUrl.pathname = "/security.txt";
  let asset = await c.env.ASSETS.fetch(new Request(assetUrl, c.req.raw));
  if (asset.status === 404 && isSpaPageRequest(c.req.method, c.req.path)) {
    assetUrl.pathname = "/";
    asset = await c.env.ASSETS.fetch(new Request(assetUrl, c.req.raw));
  }
  const headers = new Headers(asset.headers);
  headers.set("Cache-Control", staticAssetCacheControl(c.req.path, asset));
  // Assets answer text/markdown and text/plain without a charset, and browsers then read the Japanese text as Latin-1.
  const type = asset.headers.get("Content-Type");
  if (type?.startsWith("text/") && !/;\s*charset=/iu.test(type)) headers.set("Content-Type", `${type}; charset=utf-8`);
  const response = new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
  if (!response.headers.get("Content-Type")?.toLowerCase().includes("text/html")) return response;
  return renderThemedHtml(response, readThemeCookie(c));
});

function isSpaPageRequest(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (decodedPath === "/assets" || decodedPath.startsWith("/assets/")) return false;
  return !decodedPath.includes(".");
}

/**
 * Workers Cache shares responses across users: Cookie is not part of the cache key.
 * Only files that are the same for everyone are public. The SPA HTML stays private because it
 * depends on the viewer's theme cookie (see renderThemedHtml).
 */
function staticAssetCacheControl(path: string, asset: Response): string {
  if (asset.status !== 200 && asset.status !== 304) return "private, no-store";
  if (asset.headers.get("Content-Type")?.toLowerCase().includes("text/html")) return "private, no-cache";
  if (path.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  return "public, max-age=3600";
}

function renderThemedHtml(response: Response, cookieTheme: Theme | null): Response {
  const theme = cookieTheme ?? "system";
  response.headers.delete("ETag");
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
}

app.onError((error, c) => errorResponse(c, error));

const applicationHandler: ExportedHandler<Bindings> = {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
};

function downscopeMcpTokenProps(
  props: unknown,
  requestedScope: readonly string[],
): { accessTokenProps: AccountMcpGrantProps } | undefined {
  if (typeof props !== "object" || props === null || Array.isArray(props)) return undefined;
  const candidate = props as Partial<AccountMcpGrantProps>;
  if (!Array.isArray(candidate.scopes)) return undefined;
  const granted = new Set(candidate.scopes.filter(isAccountMcpScope));
  const effective = [...new Set(
    requestedScope.filter((scope): scope is AccountMcpScope => isAccountMcpScope(scope) && granted.has(scope)),
  )];
  if (effective.length === granted.size && candidate.scopes.length === granted.size) {
    return undefined;
  }
  return {
    accessTokenProps: {
      ...(candidate as AccountMcpGrantProps),
      scopes: effective,
    },
  };
}

const oauthProviderOptions = {
  apiRoute: "/mcp",
  apiHandler: AccountMcpApiHandler,
  defaultHandler: applicationHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  scopesSupported: [...ACCOUNT_MCP_SCOPES],
  resourceMetadata: {
    resource: ACCOUNT_MCP_RESOURCE,
    authorization_servers: [ACCOUNT_ORIGIN],
    scopes_supported: [...ACCOUNT_MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "account.arito",
  },
  clientIdMetadataDocumentEnabled: true,
  clientRegistrationEndpoint: "/oauth/register",
  allowPlainPKCE: false,
  allowImplicitFlow: false,
  accessTokenTTL: 24 * 60 * 60,
  refreshTokenTTL: 90 * 24 * 60 * 60,
  tokenExchangeCallback(options) {
    return downscopeMcpTokenProps(options.props, options.requestedScope);
  },
} satisfies OAuthProviderOptions<Bindings>;
const oauthProvider = new OAuthProvider<Bindings>(oauthProviderOptions);

const CSP_REPORT_GROUP = "csp-endpoint";
function sentrySecurityReportEndpoint(dsnValue: string): string | null {
  if (dsnValue.trim() === "") return null;
  const dsn = new URL(dsnValue);
  const endpoint = new URL(`/api${dsn.pathname}/security/`, dsn.origin);
  endpoint.searchParams.set("sentry_key", dsn.username);
  endpoint.searchParams.set("sentry_environment", "production");
  return endpoint.toString();
}
const cspReportEndpoint = sentrySecurityReportEndpoint(CLIP_DSN);

const baseContentSecurityPolicyDirectives = [
  "default-src 'self'",
  "connect-src 'self' https://logset.releasekit.example.com https://clip.releasekit.example.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.google.com",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data: blob: https://*.google-analytics.com https://www.googletagmanager.com",
  "media-src 'self' blob:",
  "object-src 'none'",
  // vite dev はインラインの React Refresh preamble と <style> を注入するため、dev サーバーでのみ許可する。
  // import.meta.env.DEV は vite build で false に置換されるので本番 CSP には含まれない。
  import.meta.env.DEV ? "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' https://www.googletagmanager.com" : "script-src 'self' 'wasm-unsafe-eval' https://www.googletagmanager.com",
  import.meta.env.DEV ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
  // Sentry の画面の記録は圧縮用の Worker を blob: URL で作る。
  "worker-src 'self' blob:",
];

const contentSecurityPolicyWithoutReporting = baseContentSecurityPolicyDirectives.join("; ");
const contentSecurityPolicy = [
  ...baseContentSecurityPolicyDirectives,
  ...(cspReportEndpoint ? [`report-to ${CSP_REPORT_GROUP}`] : []),
].join("; ");

const CSP_REPORTING_SUPPRESSED_PREFIXES = [
  "/login/email",
  "/register/verify",
  "/account/restore",
  "/email-change",
  "/authorize",
  "/integration/authorize",
  "/oauth/token",
  "/oauth/register",
  "/integration/v1/token",
  "/api/v1/auth/oauth",
  "/api/v1/sso/authorize",
  "/api/v1/sso/token",
] as const;

function matchesPathOrSubpath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function shouldSuppressCspReporting(requestUrl?: URL): boolean {
  if (!requestUrl) return false;
  const pathname = requestUrl.pathname.length > 1 ? requestUrl.pathname.replace(/\/+$/u, "") : requestUrl.pathname;
  if (redactSensitivePath(pathname) !== pathname) {
    return true;
  }
  if (CSP_REPORTING_SUPPRESSED_PREFIXES.some((prefix) => matchesPathOrSubpath(pathname, prefix))) {
    return true;
  }
  return hasSensitiveQueryParam(requestUrl);
}

export function applySecurityHeaders(
  response: Response,
  requestId: string,
  originTrialToken?: string,
  requestUrl?: URL,
): Response {
  const secured = new Response(response.body, response);
  const allowCspReporting = Boolean(cspReportEndpoint) && !shouldSuppressCspReporting(requestUrl);
  secured.headers.set(
    "Content-Security-Policy",
    allowCspReporting ? contentSecurityPolicy : contentSecurityPolicyWithoutReporting,
  );
  if (allowCspReporting && cspReportEndpoint) {
    secured.headers.set("Reporting-Endpoints", `${CSP_REPORT_GROUP}="${cspReportEndpoint}"`);
    secured.headers.append("Report-To", JSON.stringify({
      group: CSP_REPORT_GROUP,
      max_age: 604800,
      endpoints: [{ url: cspReportEndpoint }],
      include_subdomains: false,
    }));
  }
  secured.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  secured.headers.set("Cross-Origin-Resource-Policy", "same-site");
  secured.headers.set("Origin-Agent-Cluster", "?1");
  secured.headers.set("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
  secured.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  secured.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  secured.headers.set("X-Content-Type-Options", "nosniff");
  secured.headers.set("X-DNS-Prefetch-Control", "off");
  secured.headers.set("X-Download-Options", "noopen");
  secured.headers.set("X-Frame-Options", "DENY");
  secured.headers.set("X-Permitted-Cross-Domain-Policies", "none");
  secured.headers.set("X-Request-Id", requestId);
  secured.headers.set("X-XSS-Protection", "0");
  // Workers Cache stores responses without Cache-Control by heuristic freshness (e.g. 2 hours for a 200)
  // and does not bypass requests that carry cookies. Anything that did not choose a policy stays private.
  if (!secured.headers.has("Cache-Control")) secured.headers.set("Cache-Control", "private, no-store");
  if (originTrialToken?.trim()
    && secured.headers.get("Content-Type")?.toLowerCase().includes("text/html")) {
    secured.headers.set("Origin-Trial", originTrialToken.trim());
  }
  return secured;
}

function isLocalRequest(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

function requireHttps(request: Request, requestId: string): Response | null {
  const url = new URL(request.url);
  if (url.protocol === "https:" || isLocalRequest(url)) return null;
  if (request.method === "GET" || request.method === "HEAD") {
    url.protocol = "https:";
    return new Response(null, { status: 308, headers: { Location: url.toString() } });
  }
  return Response.json({
    error: {
      code: "HTTPS_REQUIRED",
      message: "HTTPSで接続してください。",
      requestId,
    },
  }, { status: 400 });
}

function providerBodyLimit(request: Request): number | null {
  if (request.method !== "POST") return null;
  const path = new URL(request.url).pathname;
  if (path === "/oauth/token") return 16 * 1024;
  if (path === "/oauth/register") return 64 * 1024;
  return null;
}

async function boundedProviderRequest(
  request: Request,
  requestId: string,
): Promise<Request | Response> {
  const limit = providerBodyLimit(request);
  if (limit === null || request.body === null) return request;
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > limit) {
      return Response.json({
        error: { code: "PAYLOAD_TOO_LARGE", message: "リクエストのサイズが上限を超えています。", requestId },
      }, { status: 413 });
    }
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return Response.json({
        error: { code: "PAYLOAD_TOO_LARGE", message: "リクエストのサイズが上限を超えています。", requestId },
      }, { status: 413 });
    }
    chunks.push(result.value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Request(request, { body: body.buffer });
}

function isOAuthMetadataPath(pathname: string): boolean {
  return pathname === "/.well-known/oauth-authorization-server"
    || pathname === "/.well-known/oauth-protected-resource/mcp";
}

function oauthMetadataCacheKey(request: Request): Request {
  const url = new URL(request.url);
  return new Request(`${url.origin}${url.pathname}`, { method: "GET" });
}

function normalizeOAuthMetadataHeaders(headers: Headers): void {
  headers.set("Access-Control-Allow-Origin", "*");
  headers.delete("Access-Control-Allow-Credentials");
  const vary = headers.get("Vary");
  if (vary) {
    const filtered = vary
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && part.toLowerCase() !== "origin");
    if (filtered.length > 0) headers.set("Vary", filtered.join(", "));
    else headers.delete("Vary");
  }
}

async function limitClientRegistration(
  request: Request,
  env: Bindings,
  requestId: string,
): Promise<Response | null> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/oauth/register") return null;
  try {
    await enforceBindingRateLimit(
      env.OAUTH_REGISTER_IP_LIMITER,
      `oauth-register:ip:${requestNetworkKey(request)}`,
    );
    await enforceBindingRateLimit(
      env.OAUTH_REGISTER_GLOBAL_LIMITER,
      "oauth-register:global",
    );
    const dailyLimit = positiveIntegerEnv(env.DAILY_OAUTH_REGISTER_LIMIT, "DAILY_OAUTH_REGISTER_LIMIT");
    if (!await reserveDailyBudget(env.DB, "oauth_register", 1, dailyLimit)) {
      throw new ApiError(429, "RATE_LIMITED", "しばらく待ってからもう一度お試しください。", undefined, {
        "Retry-After": "3600",
      });
    }
    return null;
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 429) throw error;
    return error.toResponse(requestId);
  }
}

async function limitOAuthToken(
  request: Request,
  env: Bindings,
  requestId: string,
): Promise<Response | null> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/oauth/token") return null;
  try {
    await enforceBindingRateLimit(
      env.SSO_TOKEN_IP_LIMITER,
      `oauth-token:ip:${requestNetworkKey(request)}`,
    );
    return null;
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 429) throw error;
    return error.toResponse(requestId);
  }
}

const CLIP_INBOUND_EMAIL_REJECT_REASON = "このメールは受け付けられません。";

type ClipInboundEmailMessage = Pick<
  ForwardableEmailMessage,
  "from" | "to" | "raw" | "rawSize" | "setReject"
>;

export async function handleClipInboundEmail(
  message: ClipInboundEmailMessage,
  _env?: unknown,
): Promise<void> {
  // Clip v3 removed inbound email ingest; reject directly without forwarding to releasekit-clip.
  message.setReject(CLIP_INBOUND_EMAIL_REJECT_REASON);
}

const accountWorker = {
  async fetch(request, env, ctx) {
    const requestUrl = new URL(request.url);
    const requestId = request.headers.get("CF-Ray") ?? crypto.randomUUID();
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("X-Request-Id", requestId);
    const identifiedRequest = new Request(request, { headers: requestHeaders });
    const httpsResponse = requireHttps(identifiedRequest, requestId);
    if (httpsResponse) return applySecurityHeaders(httpsResponse, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    if ((request.method === "GET" || request.method === "HEAD") && requestUrl.pathname === "/api/health") {
      const health = Response.json(healthPayload);
      return applySecurityHeaders(request.method === "HEAD" ? new Response(null, health) : health, requestId, undefined, requestUrl);
    }
    if (request.method === "GET" && requestUrl.pathname === "/mcp" && !request.headers.has("Authorization")) {
      const metadataUrl = new URL("/.well-known/oauth-protected-resource/mcp", request.url).toString();
      return applySecurityHeaders(new Response(null, {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
          Pragma: "no-cache",
          "WWW-Authenticate": `Bearer realm="OAuth", resource_metadata="${metadataUrl}", scope="${ACCOUNT_MCP_SCOPES.join(" ")}"`,
        },
      }), requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const metadataPath = requestUrl.pathname;
    const isOAuthMetadataRequest = (request.method === "GET" || request.method === "HEAD")
      && isOAuthMetadataPath(metadataPath);
    const metadataCacheKey = isOAuthMetadataRequest ? oauthMetadataCacheKey(request) : null;
    const edgeCache = (caches as unknown as { default?: Cache }).default ?? null;
    if (metadataCacheKey && edgeCache) {
      const cached = await edgeCache.match(metadataCacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        normalizeOAuthMetadataHeaders(headers);
        headers.set("X-Request-Id", requestId);
        headers.set("Cache-Control", "public, max-age=300");
        headers.set("Cloudflare-CDN-Cache-Control", "public, max-age=3600");
        if (request.method === "HEAD") {
          void cached.body?.cancel();
          return new Response(null, { status: cached.status, statusText: cached.statusText, headers });
        }
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
      }
    }
    const boundedRequest = await boundedProviderRequest(identifiedRequest, requestId);
    if (boundedRequest instanceof Response) {
      return applySecurityHeaders(boundedRequest, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const registrationLimited = await limitClientRegistration(boundedRequest, env, requestId);
    if (registrationLimited) {
      return applySecurityHeaders(registrationLimited, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const tokenLimited = await limitOAuthToken(boundedRequest, env, requestId);
    if (tokenLimited) {
      return applySecurityHeaders(tokenLimited, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const tokenDiagnosticRequest = boundedRequest.method === "POST"
      && requestUrl.pathname === "/oauth/token" ? boundedRequest.clone() : null;
    const response = await oauthProvider.fetch(boundedRequest, env, ctx);
    if (tokenDiagnosticRequest) await recordOAuthTokenFailure(tokenDiagnosticRequest, response);
    const secured = applySecurityHeaders(response, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    if (metadataCacheKey && secured.status === 200 && !secured.headers.has("Set-Cookie")) {
      normalizeOAuthMetadataHeaders(secured.headers);
      secured.headers.set("Cloudflare-CDN-Cache-Control", "public, max-age=3600");
      secured.headers.set("Cache-Control", "public, max-age=300");
      if (request.method === "GET" && edgeCache) {
        const toCache = secured.clone();
        normalizeOAuthMetadataHeaders(toCache.headers);
        toCache.headers.delete("X-Request-Id");
        toCache.headers.set("Cache-Control", "public, max-age=3600");
        ctx.waitUntil(edgeCache.put(metadataCacheKey, toCache));
      }
    }
    return secured;
  },
  queue(batch, env) {
    return handleRegistrationEmailQueue(batch, env);
  },
  async email(message, env) {
    if (await handleBotInboundEmail(message, env)) return;
    return handleClipInboundEmail(message, env);
  },
  async scheduled(event, env, ctx) {
    if (event.cron === SERVICE_DELETION_NOTIFICATION_CRON) {
      if (new Date(event.scheduledTime).getUTCMinutes() % 30 === 0) {
        ctx.waitUntil(cleanupMcpSessions(env.DB));
      }
      ctx.waitUntil((async () => {
        const result = await purgeExpiredDeletionRequests({
          ...env,
          OAUTH_PROVIDER: getOAuthApi(oauthProviderOptions, env),
        });
        if (Object.values(result).some((count) => count > 0)) {
          console.log(JSON.stringify({ message: "expired deletion requests processed", ...result }));
        }
        if (result.circlesFailed > 0 || result.usersFailed > 0) {
          throw new Error("Expired deletion requests could not all be processed");
        }
      })());
      ctx.waitUntil((async () => {
        const result = await retryWorkLanguageSynchronization(env);
        if (result.attempted > 0) console.log(JSON.stringify({ message: "work language synchronization retried", ...result }));
      })());
      ctx.waitUntil((async () => {
        const result = await retryServiceDeletionNotifications(env);
        if (result.delivered > 0 || result.failed > 0) {
          console.log(JSON.stringify({ message: "service deletion notifications retried", ...result }));
        }
      })());
      ctx.waitUntil((async () => {
        await queueLegacyWorkLanguagePurges(env.BANNER_DB);
        await drainLegacyBannerCacheMutations(env.BANNER_DB);
        await reconcileWorkLanguageCacheReceipts(env.BANNER_DB);
        await deletePendingBannerMedia({ db: env.BANNER_DB, media: env.BANNER_MEDIA });
      })());
      return;
    }
    ctx.waitUntil((async () => {
      const results: { name: string; result?: unknown; error?: string }[] = [];
      const failures: unknown[] = [];
      const cleanup = async (name: string, operation: () => Promise<unknown>): Promise<void> => {
        try {
          results.push({ name, result: await operation() });
        } catch (error) {
          failures.push(error);
          results.push({ name, error: error instanceof Error ? error.message : String(error) });
        }
      };
      await cleanup("temporaryData", () => purgeExpiredTemporaryData(env.DB));
      await cleanup("serviceDeletionNotifications", () => purgeDeliveredServiceDeletionNotifications(env.DB));
      await cleanup("integrations", () => purgeExpiredIntegrationAccess(env.DB));
      await cleanup("oauth", () => oauthProvider.purgeExpiredData(env, { batchSize: 200 }));
      await cleanup("internalSso", () => purgeExpiredInternalSsoCodes(env.DB));
      await cleanup("emailVerificationChallenges", () => purgeExpiredEmailVerificationChallenges(env.DB));
      await cleanup("emailLoginLinks", () => purgeExpiredEmailLoginLinks(env.DB));
      await cleanup("intentNavigationRequests", () => purgeExpiredIntentNavigationRequests(env.DB, now()));
      await cleanup("auditLogs", () => purgeExpiredAuditLogs(env.DB));
      await cleanup("circleApiMcpUsage", () => purgeExpiredApiMcpUsage(env.DB));
      await cleanup("resourceDailyBudgets", () => purgeExpiredDailyBudgets(env.DB));
      console.log(JSON.stringify({ message: "scheduled cleanup completed", results, failed: failures.length }));
      if (failures.length > 0) throw new AggregateError(failures, "Scheduled cleanup failed");
    })());
  },
} satisfies ExportedHandler<Bindings, EmailQueueJob>;

function excludedRequestEvent(event: { request?: { url?: string } }): boolean {
  if (!event.request?.url) return false;
  try {
    return new URL(event.request.url).origin !== TRACKING_ORIGIN;
  } catch {
    return false;
  }
}

const instrumentedWorker = Sentry.withSentry((env) => ({
  ...CLIP_TELEMETRY,
  environment: "worker",
  enabled: import.meta.env.PROD && env.APP_ORIGIN === TRACKING_ORIGIN,
  tracesSampleRate: 0,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpBodies: [],
    mcp: { inputs: false, outputs: false },
  },
  integrations(integrations) {
    // RequestData populates event.request before Dedupe sees it. The SDK's default
    // order runs Dedupe first, which cannot distinguish local requests by URL.
    const ordered = [
      ...integrations.filter((integration) => integration.name === "RequestData"),
      ...integrations.filter((integration) => integration.name !== "RequestData"),
    ];
    return ordered.map((integration) => {
      const processEvent = integration.processEvent;
      if (integration.name !== "Dedupe" || !processEvent) return integration;
      return {
        ...integration,
        processEvent(event, hint, client) {
          // Dedupe runs before beforeSend. A filtered local event must never become
          // the cached client's previous event and suppress a production error.
          return excludedRequestEvent(event) ? event : processEvent.call(integration, event, hint, client);
        },
      };
    });
  },
  beforeSend(event) {
    if (excludedRequestEvent(event)) return null;
    return sanitizeSentryEvent(event);
  },
  beforeBreadcrumb(breadcrumb) {
    return sanitizeSentryBreadcrumb(breadcrumb);
  },
}), { ...accountWorker });

export default {
  ...instrumentedWorker,
  fetch(request, env, ctx) {
    return isPublicUninstrumentedRequest(request)
      ? accountWorker.fetch(request, env, ctx)
      : instrumentedWorker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Bindings, EmailQueueJob>;
