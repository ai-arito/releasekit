import { limitClientRegistration } from "./core/oauth-registration";
import { isAllowedOAuthRedirectUri } from "./core/oauth-redirect";
import { isPublicUninstrumentedRequest } from "./core/request-telemetry";
import { recordOAuthTokenFailure } from "./core/oauth-token-diagnostics";
import { getOAuthApi, OAuthProvider, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { Hono, type Context } from "hono";
import { getPath } from "hono/utils/url";
import { bodyLimit } from "hono/body-limit";
import { IMAGE_INPUT_MAX_BYTES, isImageUploadRequest } from "../shared/media";
import { ApiError, errorResponse, matchesETag, readThemeCookie, requireSameOrigin } from "./core/http";
import {
  enforceBindingRateLimit,
  requestNetworkKey,
} from "./core/db";
import { ACCOUNT_MCP_SCOPES, isAccountMcpScope, type AccountMcpScope } from "../shared/mcp-scopes";
import { THEME_COLORS, type Theme } from "../shared/theme";
import { allowsWasmOnPath, isSensitiveAuthPath, matchesPathOrSubpath, hasSensitiveQueryParam, redactSensitivePath, sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_DSN, CLIP_TELEMETRY, TRACKING_ORIGIN } from "../shared/tracking";
import type { EmailQueueJob } from "./core/registration-email-queue";
import { WorkerEntrypoint } from "cloudflare:workers";
import { mcpAccessError } from "./mcp/errors";
import type { AccountMcpGrantProps } from "./mcp/account-mcp";
import type { AppEnv, Bindings } from "./types";

export class BannerInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    const { handleBannerInternalRequest } = await import("./internal/banner");
    return handleBannerInternalRequest(this.env, request, (operation) => this.ctx.waitUntil(operation));
  }
}

const SERVICE_DELETION_NOTIFICATION_CRON = "*/30 * * * *";

const common = new Hono<AppEnv>();

common.use("*", async (c, next) => {
  const requestId = c.req.header("X-Request-Id") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("X-Request-Id", requestId);
});

function requestLimit(maxSize: number, message = "リクエストのサイズが上限を超えています。", code = "PAYLOAD_TOO_LARGE") {
  return bodyLimit({
    maxSize,
    onError: () => { throw new ApiError(413, code, message); },
  });
}

const apiBodyLimit = requestLimit(1024 * 1024);
const imageBodyLimit = requestLimit(IMAGE_INPUT_MAX_BYTES, "画像は10MB以下にしてください。");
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
const clipDifBodyLimit = requestLimit(51 * 1024 * 1024, "デバッグシンボルは 50MiB 以下にしてください。", "DEBUG_FILE_TOO_LARGE");
const clipSourceMapBodyLimit = requestLimit(20 * 1024 * 1024, "Source Map のサイズが上限（20MiB）を超えています。");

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
common.use("/api/*", (c, next) => isImageUploadRequest(c.req.method, c.req.path)
  ? imageBodyLimit(c, next)
  : isBannerMediaUploadRequest(c.req.method, c.req.path)
    ? bannerMediaBodyLimit(c, next)
    : isClipDifUploadRequest(c.req.method, c.req.path)
      ? clipDifBodyLimit(c, next)
      : isClipSourceMapUploadRequest(c.req.method, c.req.path)
        ? clipSourceMapBodyLimit(c, next)
        : apiBodyLimit(c, next));
common.use("/integration/v1/token", requestLimit(16 * 1024));
common.use("/integration/v1/tools/call", requestLimit(15 * 1024 * 1024));
common.use("/api/*", requireSameOrigin);

const healthPayload = { status: "ok", service: "releasekit" };
common.get("/api/health", (c) => c.json(healthPayload));
common.get("/.well-known/openid-configuration", (c) => c.text("Not Found", 404));
common.get("/favicon.ico", (c) => c.redirect("/favicon.png", 308));

async function notFound(c: Context<AppEnv>) {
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
  if (isSpaPageRequest(c.req.method, c.req.path)) return spaResponse(c, assetUrl.origin);
  const asset = await c.env.ASSETS.fetch(new Request(assetUrl, c.req.raw));
  const headers = new Headers(asset.headers);
  headers.delete("cf-cache-status");
  const cacheControl = staticAssetCacheControl(c.req.path, asset);
  headers.set("Cache-Control", cacheControl);
  if (asset.headers.get("Content-Type")?.toLowerCase().includes("text/html") || /\b(?:private|no-store)\b/iu.test(cacheControl)) {
    headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  }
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
}

type StaticBody = { body: string; headers: Headers };
const pages = new Map<Theme | null, StaticBody>();
let shell: StaticBody | undefined;

async function spaResponse(c: Context<AppEnv>, origin: string): Promise<Response> {
  const theme = readThemeCookie(c);
  let page = pages.get(theme);
  if (!page) {
    let source = shell;
    if (!source) {
      const asset = await c.env.ASSETS.fetch(origin + "/");
      if (asset.status !== 200 || !asset.headers.get("Content-Type")?.includes("text/html")) return asset;
      const headers = new Headers(asset.headers);
      headers.set("Cache-Control", "private, no-cache");
      headers.delete("cf-cache-status");
      headers.set("Cloudflare-CDN-Cache-Control", "no-store");
      headers.append("Vary", "Cookie");
      headers.set("Content-Type", "text/html; charset=utf-8");
      headers.delete("Content-Length");
      source = { body: await asset.text(), headers };
      if (!import.meta.env.DEV && !headers.has("Set-Cookie")
        && (headers.has("ETag") || c.env.CF_VERSION_METADATA?.id)) shell = source;
    }
    const rendered = renderThemedHtml(new Response(source.body, { headers: source.headers }), theme);
    page = { body: await rendered.text(), headers: rendered.headers };
    if (source === shell) {
      const version = c.env.CF_VERSION_METADATA?.id || source.headers.get("ETag")!.replace(/^(?:W\/)?"|"$/gu, "");
      page.headers.set("ETag", `"${version}-${theme ?? "default"}"`);
      pages.set(theme, page);
    }
  }
  const etag = page.headers.get("ETag");
  if (etag && matchesETag(c.req.header("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers: page.headers });
  }
  return new Response(c.req.method === "HEAD" ? null : page.body, { headers: page.headers });
}

function isSpaPageRequest(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (decodedPath === "/index" || decodedPath === "/assets" || decodedPath.startsWith("/assets/")) return false;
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

function createApp() {
  const app = new Hono<AppEnv>();
  app.route("/", common);
  app.notFound(notFound);
  app.onError((error, c) => errorResponse(c, error));
  return app;
}

function lazyRoute(prefix: string, load: () => Promise<{ default: Hono<AppEnv> }>) {
  let cached: Promise<Hono<AppEnv>> | undefined;
  async function mount() {
    const app = createApp();
    if (prefix === "/api/v1/account" || prefix === "/api/v1/navigation") {
      app.route("/api/v1", (await import("./routes/shared-account")).default);
    }
    app.route(prefix, (await load()).default);
    return app;
  }
  return { prefix, get: () => cached ??= mount() };
}

const publicApp = createApp();
const routes = [
  lazyRoute("/api/v1/auth", () => import("./routes/auth")),
  lazyRoute("/api/v1/account", () => import("./routes/account")),
  lazyRoute("/api/v1/circles", () => import("./routes/circles")),
  lazyRoute("/api/v1/invitations", () => import("./routes/invitations")),
  lazyRoute("/api/v1/banner", () => import("./routes/banner")),
  lazyRoute("/api/v1/clip", () => import("./routes/clip")),
  lazyRoute("/api/v1/li1", () => import("./routes/li1")),
  lazyRoute("/api/v1/logset", () => import("./routes/logset")),
  lazyRoute("/api/v1/navigation", () => import("./routes/navigation")),
  lazyRoute("/api/v1/integrations", () => import("./routes/integrations")),
  lazyRoute("/integration/v1", () => import("./routes/integration-access")),
];

const applicationHandler: ExportedHandler<Bindings> = {
  async fetch(request, env, ctx) {
    const path = getPath(request);
    const route = routes.find(({ prefix }) => path === prefix || path.startsWith(prefix + "/"));
    const app = route ? await route.get() : publicApp;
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

class AccountMcpApiHandler extends WorkerEntrypoint<Bindings, AccountMcpGrantProps> {
  override async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props;
    const { requireActiveUser } = await import("./core/auth");
    try { await requireActiveUser(this.env.DB, props.userId); }
    catch (error) { return mcpAccessError(error); }
    const { createAccountMcpHttpHandler } = await import("./mcp/account-mcp");
    const handler = createAccountMcpHttpHandler(this.env, props, this.ctx);
    return handler.fetch(request, {
      authInfo: {
        token: "validated-by-workers-oauth-provider",
        clientId: props.clientId,
        scopes: props.scopes,
        resource: new URL("/mcp", this.env.APP_ORIGIN),
      },
    });
  }
}

const oauthProviderOptions = {
  apiRoute: "/mcp",
  apiHandler: AccountMcpApiHandler,
  defaultHandler: applicationHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  scopesSupported: [...ACCOUNT_MCP_SCOPES],
  clientIdMetadataDocumentEnabled: true,
  clientRegistrationEndpoint: "/oauth/register",
  clientRegistrationCallback({ clientMetadata }) {
    if (typeof clientMetadata.client_name === "string") {
      const name = clientMetadata.client_name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      if (/^(?:official|公式)?(?:releasekit|arito|servicearito|releasekitapp)(?:official|公式)?$/u.test(name)) {
        return { code: "invalid_client_metadata", description: "This client name is reserved.", status: 400 };
      }
    }
    const redirects = clientMetadata.redirect_uris;
    if (Array.isArray(redirects) && redirects.some(uri => typeof uri !== "string" || !isAllowedOAuthRedirectUri(uri))) {
      return {
        code: "invalid_client_metadata",
        description: "redirect_uri must be an HTTPS URL, a loopback HTTP URL (localhost, 127.0.0.1, [::1]), or an allowed native app custom scheme without userinfo or fragments.",
        status: 400,
      };
    }
  },
  allowPrivateUseRedirectUris: true,
  requiredScopes: [...ACCOUNT_MCP_SCOPES],
  accessTokenTTL: 24 * 60 * 60,
  refreshTokenTTL: 90 * 24 * 60 * 60,
  tokenExchangeCallback(options) {
    return downscopeMcpTokenProps(options.props, options.requestedScope);
  },
} satisfies Omit<OAuthProviderOptions<Bindings>, "resourceMetadata">;

function createProvider(app: URL) {
  const { origin } = app;
  const options = {
    ...oauthProviderOptions,
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      resource_name: "releasekit",
    },
  };
  return { origin, options, provider: new OAuthProvider<Bindings>(options) };
}

let cachedProvider: ReturnType<typeof createProvider> | undefined;

function providerFor(env: Bindings) {
  const app = new URL(env.APP_ORIGIN);
  if (cachedProvider?.origin !== app.origin) cachedProvider = createProvider(app);
  return cachedProvider;
}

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

const reportToHeaderValue = JSON.stringify({
  group: CSP_REPORT_GROUP,
  max_age: 604800,
  endpoints: [{ url: cspReportEndpoint }],
  include_subdomains: false,
});

function contentSecurityPolicy(
  env: Bindings,
  reporting: boolean,
  { allowAnalytics, allowWasm }: { allowAnalytics: boolean; allowWasm: boolean },
) {
  const services = [env.LOGSET_PUBLIC_ORIGIN, env.CLIP_PUBLIC_ORIGIN].flatMap(value => {
    const url = URL.parse(value);
    return url && /^https?:$/u.test(url.protocol) && !/[*;,]/u.test(url.hostname)
      && (value === url.origin || value === url.origin + "/")
      ? [url.origin] : [];
  });
  return [
    "default-src 'self'",
    `connect-src 'self' https://cloudflareinsights.com ${services.join(" ")}${allowAnalytics ? " https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.google.com" : ""}`,
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `img-src 'self' data: blob:${allowAnalytics ? " https://*.google-analytics.com https://www.googletagmanager.com" : ""}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    // vite dev はインラインの React Refresh preamble と <style> を注入するため、dev サーバーでのみ許可する。
    // import.meta.env.DEV は vite build で false に置換されるので本番 CSP には含まれない。
    [
      "script-src 'self' https://static.cloudflareinsights.com",
      ...(allowWasm ? ["'wasm-unsafe-eval'"] : []),
      ...(import.meta.env.DEV ? ["'unsafe-inline'"] : []),
      ...(allowAnalytics ? ["https://www.googletagmanager.com"] : []),
    ].join(" "),
    import.meta.env.DEV ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
    // Sentry の画面の記録は圧縮用の Worker を blob: URL で作る。
    "worker-src 'self' blob:",
    ...(reporting ? [`report-to ${CSP_REPORT_GROUP}`] : []),
  ].join("; ");
}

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
  env: Bindings,
  response: Response,
  requestId: string,
  originTrialToken?: string,
  requestUrl?: URL,
): Response {
  const secured = new Response(response.body, response);
  const allowedOrigin = secured.headers.get("Access-Control-Allow-Origin");
  const vary = secured.headers.get("Vary");
  if (allowedOrigin && allowedOrigin !== "*" && !vary?.split(",").some((field) => field.trim().toLowerCase() === "origin")) {
    secured.headers.append("Vary", "Origin");
  }
  if (!secured.headers.has("Content-Security-Policy")) {
    const pathname = requestUrl?.pathname ?? "/";
    const reporting = Boolean(cspReportEndpoint) && !shouldSuppressCspReporting(requestUrl);
    secured.headers.set("Content-Security-Policy", contentSecurityPolicy(env, reporting, {
      allowAnalytics: !isSensitiveAuthPath(pathname),
      allowWasm: allowsWasmOnPath(pathname),
    }));
    if (reporting && cspReportEndpoint) {
      secured.headers.set("Reporting-Endpoints", `${CSP_REPORT_GROUP}="${cspReportEndpoint}"`);
      secured.headers.append("Report-To", reportToHeaderValue);
    }
  }
  secured.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  secured.headers.set("Cross-Origin-Resource-Policy", allowedOrigin === "*" ? "cross-origin" : "same-site");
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
  if (!secured.headers.has("Cloudflare-CDN-Cache-Control")
    && /\b(?:private|no-store)\b/iu.test(secured.headers.get("Cache-Control") ?? "")) {
    secured.headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  }
  if (originTrialToken?.trim()
    && secured.headers.get("Content-Type")?.toLowerCase().includes("text/html")) {
    secured.headers.set("Origin-Trial", originTrialToken.trim());
  }
  return secured;
}

function isLocalRequest(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

function requireHttps(request: Request, requestId: string, url: URL): Response | null {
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

function providerBodyLimit(request: Request, path: string): number | null {
  if (request.method !== "POST") return null;
  if (path === "/oauth/token") return 16 * 1024;
  if (path === "/oauth/register") return 64 * 1024;
  return null;
}

async function boundedProviderRequest(
  request: Request,
  requestId: string,
  path: string,
): Promise<Request | Response> {
  const limit = providerBodyLimit(request, path);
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

const metadata = new Map<string, StaticBody>();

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

async function limitOAuthToken(
  request: Request,
  env: Bindings,
  requestId: string,
  path: string,
): Promise<Response | null> {
  if (request.method !== "POST" || path !== "/oauth/token") return null;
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
    const httpsResponse = requireHttps(identifiedRequest, requestId, requestUrl);
    if (httpsResponse) return applySecurityHeaders(env, httpsResponse, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    if ((request.method === "GET" || request.method === "HEAD") && requestUrl.pathname === "/api/health") {
      const health = Response.json(healthPayload);
      return applySecurityHeaders(env, request.method === "HEAD" ? new Response(null, health) : health, requestId, undefined, requestUrl);
    }
    if (request.method === "GET" && requestUrl.pathname === "/mcp" && !request.headers.has("Authorization")) {
      const metadataUrl = new URL("/.well-known/oauth-protected-resource/mcp", request.url).toString();
      return applySecurityHeaders(env, new Response(null, {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
          Pragma: "no-cache",
          "WWW-Authenticate": `Bearer realm="OAuth", resource_metadata="${metadataUrl}", scope="${ACCOUNT_MCP_SCOPES.join(" ")}"`,
        },
      }), requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const rootMetadata = requestUrl.pathname === "/.well-known/oauth-protected-resource";
    const metadataPath = rootMetadata ? "/.well-known/oauth-protected-resource/mcp" : requestUrl.pathname;
    const isOAuthMetadataRequest = (request.method === "GET" || request.method === "HEAD")
      && isOAuthMetadataPath(metadataPath);
    const metadataCacheKey = isOAuthMetadataRequest ? providerFor(env).origin + "|" + requestUrl.origin + metadataPath : null;
    const cached = metadataCacheKey && metadata.get(metadataCacheKey);
    if (cached) {
      const result = new Response(request.method === "HEAD" ? null : cached.body, { headers: cached.headers });
      return applySecurityHeaders(env, result, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const boundedRequest = await boundedProviderRequest(identifiedRequest, requestId, requestUrl.pathname);
    if (boundedRequest instanceof Response) {
      return applySecurityHeaders(env, boundedRequest, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const registrationLimited = await limitClientRegistration(boundedRequest, env, requestId, requestUrl.pathname);
    if (registrationLimited) {
      return applySecurityHeaders(env, registrationLimited, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const tokenLimited = await limitOAuthToken(boundedRequest, env, requestId, requestUrl.pathname);
    if (tokenLimited) {
      return applySecurityHeaders(env, tokenLimited, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    const tokenDiagnosticRequest = boundedRequest.method === "POST"
      && requestUrl.pathname === "/oauth/token" ? boundedRequest.clone() : null;
    const providerRequest = isOAuthMetadataRequest && rootMetadata
      ? new Request(new URL(metadataPath + requestUrl.search, requestUrl), boundedRequest)
      : boundedRequest;
    const response = await providerFor(env).provider.fetch(providerRequest, env, ctx);
    if ((requestUrl.pathname === "/oauth/token" || requestUrl.pathname === "/oauth/register")
      && response.headers.has("Access-Control-Allow-Methods")) {
      response.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    }
    if (tokenDiagnosticRequest) await recordOAuthTokenFailure(tokenDiagnosticRequest, response);
    if (metadataCacheKey && response.status === 200 && !response.headers.has("Set-Cookie")) {
      const headers = new Headers(response.headers);
      normalizeOAuthMetadataHeaders(headers);
      headers.set("Cloudflare-CDN-Cache-Control", "public, max-age=3600");
      headers.set("Cache-Control", "public, max-age=300");
      if (request.method === "GET") {
        const body = await response.text();
        if (metadata.size >= 8) metadata.clear();
        metadata.set(metadataCacheKey, { body, headers });
        return applySecurityHeaders(env, new Response(body, { headers }), requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
      }
      void response.body?.cancel();
      return applySecurityHeaders(env, new Response(null, { headers }), requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
    }
    return applySecurityHeaders(env, response, requestId, env.EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN, requestUrl);
  },
  async queue(batch, env) {
    const { handleRegistrationEmailQueue } = await import("./core/registration-email-queue");
    return handleRegistrationEmailQueue(batch, env);
  },
  async email(message, env) {
    return handleClipInboundEmail(message, env);
  },
  async scheduled(event, env, ctx) {
    const { runScheduled } = await import("./scheduled");
    runScheduled(
      env, ctx, event.cron === SERVICE_DELETION_NOTIFICATION_CRON,
      () => getOAuthApi(providerFor(env).options, env),
      async () => {
        const key = "purge-cursor";
        const cursor = await env.OAUTH_KV.get(key);
        const result = await providerFor(env).provider.purgeExpiredData(env, { batchSize: 200, cursor: cursor ?? undefined });
        if (result.cursor) await env.OAUTH_KV.put(key, result.cursor);
        else if (cursor) await env.OAUTH_KV.delete(key);
      },
    );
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
