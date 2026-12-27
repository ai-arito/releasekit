import { transientD1Response } from "@service-arito/brand";
import {
  ENVELOPE_COMPRESSED_MAX_BYTES,
  ENVELOPE_DECOMPRESSED_MAX_BYTES,
  STORE_MAX_BYTES,
  authenticateSentryKey,
  enqueueOrProcessSentryPayload,
  extractSentryAuthKey,
  extractSymbolUploadBearerToken,
  ingestPublicErrorEvent,
  parseCrashpadMinidumpRequestToEnvelope,
  parseSentryEnvelope,
  readAndDecompressRequestBytes,
  readBoundedJson,
  readBoundedText,
  type ParsedSentryEnvelope,
} from "@service-arito/clip-core/worker";
import * as Sentry from "@sentry/cloudflare";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import {
  INGEST_BODY_MAX_BYTES,
  ingestEventSchema,
} from "../../shared/clip-sentry";
import { ApiError, requireSameOrigin } from "../core/http";
import { registerSymbolRoutes } from "./symbols";
import type { AppEnv, Bindings } from "../types";

export const domainBrowser = new Hono<AppEnv>();

const securityHeaders = secureHeaders({
  xFrameOptions: "DENY",
  strictTransportSecurity: "max-age=63072000; includeSubDomains; preload",
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    baseUri: ["'none'"],
    formAction: ["'self'"],
    connectSrc: [
      "'self'",
      "https://logset.releasekit.example.com",
      "https://clip.releasekit.example.com",
      "https://*.google-analytics.com",
      "https://*.analytics.google.com",
      "https://www.googletagmanager.com",
      "https://www.google.com",
    ],
    fontSrc: ["'self'"],
    frameAncestors: ["'none'"],
    imgSrc: ["'self'", "data:", "blob:", "https://releasekit.app", "https://*.google-analytics.com", "https://www.googletagmanager.com"],
    objectSrc: ["'none'"],
    scriptSrc: ["'self'", "https://www.googletagmanager.com"],
    styleSrc: ["'self'"],
    workerSrc: ["'self'", "blob:"],
  },
  referrerPolicy: "no-referrer",
});

const PUBLIC_SENTRY_PATH_RE = /^\/api\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:envelope|store|security|minidump)\/?$/iu;
const SENTRY_CLI_SYMBOL_PATH_RE = /^\/api\/0\/(?:organizations\/[^/]+\/chunk-upload|projects\/[^/]+\/[^/]+\/files\/difs\/(?:check|assemble))\/?$/u;
const DIRECT_SYMBOL_UPLOAD_PATH_RE = /^\/api\/v1\/projects\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/symbols\/dif\/?$/iu;

domainBrowser.use("*", securityHeaders);
domainBrowser.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  await next();
});
domainBrowser.use("/api/*", async (c, next) => {
  if (PUBLIC_SENTRY_PATH_RE.test(c.req.path)) return next();
  if (
    (SENTRY_CLI_SYMBOL_PATH_RE.test(c.req.path)
      || (c.req.method === "POST" && DIRECT_SYMBOL_UPLOAD_PATH_RE.test(c.req.path)))
    && !c.req.header("Cookie")
    && extractSymbolUploadBearerToken(c.req.raw) !== null
  ) {
    return next();
  }
  return requireSameOrigin(c, next);
});

const healthPayload = { status: "ok", service: "clip.arito", model: "clip-sentry/3" };
domainBrowser.get("/api/v3/health", (c) => c.json(healthPayload));

const domainHealth = new Hono<AppEnv>();
domainHealth.use("*", securityHeaders);
domainHealth.get("/api/v3/health", (c) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json(healthPayload);
});

const healthBody = JSON.stringify(healthPayload);
let healthHeaders: Headers | undefined;

export async function healthResponse(request: Request, env: Bindings, ctx: ExecutionContext) {
  if (!healthHeaders) {
    const response = await domainHealth.fetch(request, env, ctx);
    if (response.ok) healthHeaders = new Headers(response.headers);
    return response;
  }
  return new Response(request.method === "HEAD" ? null : healthBody, { headers: healthHeaders });
}

function redirectClipToAccount(c: import("hono").Context<AppEnv>, targetPath: string): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  const search = new URL(c.req.url).search;
  const origin = c.env.ACCOUNT_ORIGIN.replace(/\/+$/u, "");
  return c.redirect(`${origin}${targetPath}${search}`, 302);
}

domainBrowser.on("GET", ["/", "/index.html", "/login", "/app", "/app/*"], (c) => {
  const projectMatch = /^\/app(\/projects\/[0-9a-f-]{36}(?:\/(?:issues|feedback|setup)(?:\/[0-9a-f-]{36})?)?)\/?$/iu.exec(c.req.path);
  return redirectClipToAccount(c, projectMatch ? `/app/clip${projectMatch[1]}` : "/app/clip");
});

for (const path of ["/work-summary", "/navigation/search", "/account/deletions"]) {
  domainBrowser.all(path, (c) =>
    c.json(
      { error: { code: "NOT_FOUND", message: "操作が見つかりません。" } },
      404,
      { "Cache-Control": "private, no-store", "Cloudflare-CDN-Cache-Control": "no-store" },
    ),
  );
}


const INGEST_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

const INGEST_DRAIN_MAX_BYTES = 1024 * 1024;

function corsReply(cors: Record<string, string>) {
  return (body: unknown, status: number, extra: Record<string, string> = {}) => Response.json(body, {
    status,
    headers: { ...cors, "Cache-Control": "no-store", "Cloudflare-CDN-Cache-Control": "no-store", ...extra },
  });
}

const ingestReply = corsReply(INGEST_CORS);

async function applyLimiter(
  limiter: RateLimit | undefined,
  key: string,
  rateLimitDetails?: { sentryRateLimits: string; retryAfter: string },
): Promise<void> {
  if (!limiter) return;
  let allowed = false;
  try {
    allowed = (await limiter.limit({ key })).success;
  } catch {
    throw new ApiError(503, "INGEST_LIMITER_UNAVAILABLE", "いまは受け付けられません。しばらくしてから送り直してください。");
  }
  if (!allowed) {
    throw new ApiError(429, "RATE_LIMITED", "送信が多すぎます。しばらくしてから送り直してください。", rateLimitDetails);
  }
}

async function handlePublicIngest(
  env: Bindings,
  request: Request,
  projectId: string,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: INGEST_CORS });
  if (request.method !== "POST") {
    return ingestReply({ error: { code: "METHOD_NOT_ALLOWED", message: "POSTで送ってください。" } }, 405, { Allow: "POST, OPTIONS" });
  }
  try {
    if (env.SERVICE_EMERGENCY_STOP === "true") {
      throw new ApiError(503, "SERVICE_STOPPED", "受付を停止しています。");
    }
    const parsedProjectId = z.uuid().safeParse(projectId);
    if (!parsedProjectId.success) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
    }
    if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      throw new ApiError(415, "JSON_REQUIRED", "Content-Type: application/json で送ってください。");
    }
    const token = /^Bearer (\S+)$/u.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (!token) {
      throw new ApiError(401, "INGEST_TOKEN_REQUIRED", "Authorization: Bearer <送信専用トークン> を付けてください。");
    }
    const network = request.headers.get("CF-Connecting-IP") ?? "unknown";
    await Promise.all([
      applyLimiter(env.INGEST_IP_LIMITER, network),
      applyLimiter(env.INGEST_GLOBAL_LIMITER, "global"),
    ]);
    const declared = Number(request.headers.get("Content-Length") ?? "0");
    if (declared > INGEST_BODY_MAX_BYTES && declared <= INGEST_DRAIN_MAX_BYTES && request.body) {
      await request.body.pipeTo(new WritableStream()).catch(() => undefined);
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", `1件は${INGEST_BODY_MAX_BYTES / 1024}KiBまでです。`);
    }
    await applyLimiter(env.INGEST_CONNECTOR_LIMITER, parsedProjectId.data);
    const rawText = await readBoundedText(request, INGEST_BODY_MAX_BYTES, request.signal);

    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(rawText);
    } catch {
      throw new ApiError(422, "INVALID_JSON", "JSONを確認してください。");
    }
    const parsed = ingestEventSchema.safeParse(jsonBody);
    if (!parsed.success) {
      const detail = parsed.error.issues.slice(0, 5)
        .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
        .join(" / ");
      throw new ApiError(422, "VALIDATION_ERROR", detail);
    }

    const result = await ingestPublicErrorEvent(env, parsedProjectId.data, token, parsed.data, waitUntil);
    return ingestReply({ data: result }, 200);
  } catch (error) {
    if (error instanceof ApiError) {
      const extra: Record<string, string> = error.status === 429 && error.code === "RATE_LIMITED"
        ? { "Retry-After": "60" }
        : {};
      return ingestReply({ error: { code: error.code, message: error.message } }, error.status, extra);
    }
    const diagnosticId = crypto.randomUUID();
    Sentry.captureException(error, { tags: { diagnosticId } });
    console.error(JSON.stringify({ event: "clip_ingest_failed", diagnosticId }));
    return ingestReply({ error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。", diagnosticId } }, 500);
  }
}

domainBrowser.all("/ingest/v1/:projectId", (c) => {
  const waitUntil = (promise: Promise<unknown>) => {
    try {
      c.executionCtx.waitUntil(promise);
    } catch {
    }
  };
  return handlePublicIngest(c.env, c.req.raw, c.req.param("projectId"), waitUntil);
});


const SENTRY_CORS = {
  ...INGEST_CORS,
  "Access-Control-Allow-Headers": "Content-Type, Content-Encoding, X-Sentry-Auth, Authorization",
  "Access-Control-Expose-Headers": "X-Sentry-Error, X-Sentry-Rate-Limits, Retry-After",
};

const sentryReply = corsReply(SENTRY_CORS);

function containsOnly(parsed: ParsedSentryEnvelope, expected: "session" | "feedback"): boolean {
  let found = false;
  for (const { header } of parsed.items) {
    const type = header.type.toLowerCase();
    const session = type === "session" || type === "sessions";
    if (expected === "session" ? session : type === "feedback") {
      found = true;
    } else if (
      session || type === "feedback" || type === "event" || type === "attachment"
      || type === "minidump" || header.attachment_type === "event.minidump"
      || type === "unreal_report" || header.attachment_type === "event.unreal_report"
    ) {
      return false;
    }
  }
  return found;
}

function envelopeHasFeedbackItem(parsed: ParsedSentryEnvelope): boolean {
  return parsed.items.some((item) => item.header.type.toLowerCase() === "feedback");
}

// Reporting API bodies can include sensitive document URLs and script samples.
// Keep only the violated directives and store one event per browser batch.
function cspEvent(bytes: Uint8Array): Uint8Array {
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApiError(400, "INVALID_CSP_REPORT", "Invalid CSP report");
  }
  const reports = z.array(z.object({
    type: z.literal("csp-violation"),
    body: z.object({ effectiveDirective: z.string().regex(/^[a-z-]{1,64}$/u) }),
  })).nonempty().safeParse(payload);
  if (!reports.success) throw new ApiError(400, "INVALID_CSP_REPORT", "Invalid CSP report");
  const directives = [...new Set(reports.data.map(report => report.body.effectiveDirective))].sort();
  return new TextEncoder().encode(JSON.stringify({
    event_id: crypto.randomUUID().replaceAll("-", ""),
    level: "warning",
    platform: "javascript",
    environment: "production",
    message: `CSP violation: ${directives.join(", ")}`,
  }));
}

async function handlePublicSentryWire(
  env: Bindings,
  request: Request,
  projectId: string,
  kind: "sentry_envelope" | "sentry_store" | "sentry_security" | "sentry_minidump",
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: SENTRY_CORS });
  }
  if (request.method !== "POST") {
    return sentryReply(
      { error: { code: "METHOD_NOT_ALLOWED", message: "POST で送ってください。" } },
      405,
      { Allow: "POST, OPTIONS" },
    );
  }
  try {
    if (env.SERVICE_EMERGENCY_STOP === "true") {
      throw new ApiError(503, "SERVICE_STOPPED", "受付を停止しています。");
    }
    const parsedProjectId = z.uuid().safeParse(projectId);
    if (!parsedProjectId.success) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "作品が見つかりません。");
    }
    const authKey = extractSentryAuthKey(request);
    if (!authKey) {
      throw new ApiError(401, "SENTRY_AUTH_REQUIRED", "X-Sentry-Auth または sentry_key を付けてください。");
    }
    const network = request.headers.get("CF-Connecting-IP") ?? "unknown";
    await Promise.all([
      applyLimiter(env.INGEST_IP_LIMITER, network, { sentryRateLimits: "60:default", retryAfter: "60" }),
      applyLimiter(env.INGEST_GLOBAL_LIMITER, "global", { sentryRateLimits: "300:default", retryAfter: "60" }),
    ]);
    const scope = await authenticateSentryKey(env, parsedProjectId.data, authKey);
    let connectorLimiterApplied = false;
    const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
    if (kind !== "sentry_envelope" || (Number.isFinite(declaredLength) && declaredLength > 64 * 1024)) {
      await applyLimiter(env.INGEST_CONNECTOR_LIMITER, parsedProjectId.data, {
        sentryRateLimits: "60:default",
        retryAfter: "60",
      });
      connectorLimiterApplied = true;
    }

    const bytes = await readAndDecompressRequestBytes(
      request,
      kind === "sentry_store" || kind === "sentry_security"
        ? { compressedMaxBytes: STORE_MAX_BYTES, decompressedMaxBytes: STORE_MAX_BYTES }
        : { compressedMaxBytes: ENVELOPE_COMPRESSED_MAX_BYTES, decompressedMaxBytes: ENVELOPE_DECOMPRESSED_MAX_BYTES },
    );
    if (bytes.byteLength === 0) {
      throw new ApiError(400, "EMPTY_BODY", "ペイロードが空です。");
    }

    if (kind === "sentry_envelope") {
      let parsedEnvelope: ParsedSentryEnvelope | undefined;
      let parseErr: unknown = null;
      try {
        parsedEnvelope = parseSentryEnvelope(bytes);
      } catch (err) {
        parseErr = err;
      }
      if (parsedEnvelope && containsOnly(parsedEnvelope, "session")) {
        await applyLimiter(env.INGEST_SESSION_LIMITER, parsedProjectId.data, {
          sentryRateLimits: "3600:session",
          retryAfter: "60",
        });
      } else if (parsedEnvelope && containsOnly(parsedEnvelope, "feedback")) {
        await applyLimiter(env.INGEST_FEEDBACK_LIMITER, parsedProjectId.data, {
          sentryRateLimits: "60:feedback",
          retryAfter: "60",
        });
      } else {
        if (!connectorLimiterApplied) {
          await applyLimiter(env.INGEST_CONNECTOR_LIMITER, parsedProjectId.data, {
            sentryRateLimits: "60:default",
            retryAfter: "60",
          });
        }
        if (parsedEnvelope && envelopeHasFeedbackItem(parsedEnvelope)) {
          await applyLimiter(env.INGEST_FEEDBACK_LIMITER, parsedProjectId.data, {
            sentryRateLimits: "60:feedback",
            retryAfter: "60",
          });
        }
      }
      if (parseErr) throw parseErr;

      const outcome = await enqueueOrProcessSentryPayload(env, scope, "sentry_envelope", bytes, {
        contentType: request.headers.get("Content-Type") ?? "application/x-sentry-envelope",
        userAgent: request.headers.get("User-Agent") ?? undefined,
        waitUntil,
        parsedEnvelope,
      });
      return sentryReply({ id: outcome.id }, 200);
    }

    if (kind === "sentry_minidump") {
      const { envelopeBytes } = await parseCrashpadMinidumpRequestToEnvelope(
        bytes,
        request.headers.get("Content-Type") ?? "",
      );
      const parsedEnvelope = parseSentryEnvelope(envelopeBytes);
      const outcome = await enqueueOrProcessSentryPayload(env, scope, "sentry_envelope", envelopeBytes, {
        contentType: "application/x-sentry-envelope",
        userAgent: request.headers.get("User-Agent") ?? undefined,
        waitUntil,
        parsedEnvelope,
      });
      return sentryReply({ id: outcome.id }, 200);
    }

    const outcome = await enqueueOrProcessSentryPayload(env, scope, "sentry_store", kind === "sentry_security" ? cspEvent(bytes) : bytes, {
      contentType: kind === "sentry_security" ? "application/json" : request.headers.get("Content-Type") ?? "application/json",
      userAgent: request.headers.get("User-Agent") ?? undefined,
      waitUntil,
    });
    return sentryReply({ id: outcome.id }, 200);
  } catch (error) {
    if (error instanceof ApiError) {
      const extra: Record<string, string> = { "X-Sentry-Error": error.code };
      if (error.status === 429) {
        const details = error.details && typeof error.details === "object"
          ? (error.details as { sentryRateLimits?: unknown; retryAfter?: unknown })
          : undefined;
        extra["Retry-After"] = typeof details?.retryAfter === "string" ? details.retryAfter : "60";
        extra["X-Sentry-Rate-Limits"] = typeof details?.sentryRateLimits === "string"
          ? details.sentryRateLimits
          : "60:default";
      }
      return sentryReply({ error: { code: error.code, message: error.message } }, error.status, extra);
    }
    const diagnosticId = crypto.randomUUID();
    Sentry.captureException(error, { tags: { diagnosticId } });
    console.error(JSON.stringify({ event: "clip_sentry_wire_failed", diagnosticId }));
    return sentryReply(
      { error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。", diagnosticId } },
      500,
      { "X-Sentry-Error": "INTERNAL_ERROR" },
    );
  }
}

for (const [suffix, kind] of [
  ["envelope", "sentry_envelope"],
  ["envelope/", "sentry_envelope"],
  ["store", "sentry_store"],
  ["store/", "sentry_store"],
  ["security/", "sentry_security"],
  ["minidump", "sentry_minidump"],
  ["minidump/", "sentry_minidump"],
] as const) {
  domainBrowser.all("/api/:projectId/" + suffix, (c) => {
    return handlePublicSentryWire(c.env, c.req.raw, c.req.param("projectId") ?? "", kind, (promise) => {
      try {
        c.executionCtx.waitUntil(promise);
      } catch {
      }
    });
  });
}

function assertNotStopped(env: Bindings) {
  if (env.SERVICE_EMERGENCY_STOP === "true") {
    throw new ApiError(503, "SERVICE_STOPPED", "サービスを緊急停止しています。");
  }
}

registerSymbolRoutes(domainBrowser, {
  assertNotStopped,
});

domainBrowser.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json(
      { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } },
      error.status as 400,
    );
  }
  const overloaded = transientD1Response(error, c.req.path);
  if (overloaded) return overloaded;
  const diagnosticId = crypto.randomUUID();
  Sentry.captureException(error, { tags: { diagnosticId } });
  console.error(JSON.stringify({ event: "clip_browser_error", diagnosticId }));
  return c.json(
    { error: { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。", diagnosticId } },
    500,
  );
});

domainBrowser.notFound(async (c) => {
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/ingest/") || c.req.path.startsWith("/internal/")) {
    return c.json({ error: { code: "NOT_FOUND", message: "処理が見つかりません。" } }, 404);
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  return new Response(asset.body, asset);
});
