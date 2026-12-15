import { Hono } from "hono";
import { z } from "zod";
import {
  ACCOUNT_TOOL_NAMES,
  type AccountToolName,
} from "../../shared/account-tools";
import { externalToolCatalog } from "../core/external-tool-catalog";
import { loadHubToolCatalog } from "../core/hub-tools";
import { executeExternalAccountTool, executeExternalHubTool } from "../core/external-tool-execution";
import { parseInternalNavConfig } from "../core/internal-nav";
import { recordIntegrationClientUse } from "../core/oauth-grants";
import { now, sha256, timingSafeEqual } from "../core/crypto";
import { enforceBindingRateLimit, requestNetworkKey } from "../core/db";
import {
  authenticateIntegrationAccessToken,
  issueIntegrationAccessToken,
  verifyIntegrationClient,
} from "../core/integration-access";
import { ApiError, jsonData, parseJson } from "../core/http";
import { exchangeIntegrationCode, refreshIntegrationTokens } from "../core/integration-refresh";
import type { Theme } from "../../shared/theme";
import type { AppEnv } from "../types";

const integrationAccess = new Hono<AppEnv>();
const toolCatalogCacheKey = new Request("https://account-catalog.internal/v5/latest", { method: "GET" });

integrationAccess.get("/tools/list", async (c) => {
  await enforceBindingRateLimit(
    c.env.AUTH_IP_LIMITER,
    `integration-tools-list:${requestNetworkKey(c.req.raw)}`,
  );
  const cache = await caches.open("account:integration-tool-catalog:v5");
  let response = await cache.match(toolCatalogCacheKey);
  if (!response) {
    const services = await loadHubToolCatalog(c.env);
    const serviceCatalog = await externalToolCatalog(services.tools, services.unavailableServices);
    response = jsonData(c, serviceCatalog);
    response.headers.set("Cache-Control", services.unavailableServices.length ? "no-store" : "public, max-age=60");
    response.headers.set("X-Account-Catalog-Version", serviceCatalog.catalogVersion);
    if (!services.unavailableServices.length) c.executionCtx.waitUntil(cache.put(toolCatalogCacheKey, response.clone()));
  }
  const catalogVersion = response.headers.get("X-Account-Catalog-Version");
  if (!catalogVersion) throw new ApiError(503, "CATALOG_CACHE_INVALID", "ツール一覧を確認できませんでした。");
  const etag = `"${catalogVersion}"`;
  if (response.headers.get("Cache-Control") !== "no-store" && c.req.header("If-None-Match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Cloudflare-CDN-Cache-Control": "no-store",
        "X-Account-Catalog-Version": catalogVersion,
      },
    });
  }
  const headers = new Headers(response.headers);
  headers.set("ETag", etag);
  headers.set("Cache-Control", response.headers.get("Cache-Control") === "no-store" ? "no-store" : "public, max-age=0, must-revalidate");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("X-Account-Catalog-Version", catalogVersion);
  return new Response(response.body, { status: response.status, headers });
});

async function tokenForm(c: import("hono").Context<AppEnv>): Promise<URLSearchParams> {
  const contentType = c.req.header("Content-Type")?.split(";", 1)[0];
  if (contentType !== "application/x-www-form-urlencoded") {
    throw new ApiError(400, "INVALID_TOKEN_REQUEST", "application/x-www-form-urlencoded形式で送信してください。");
  }
  const body = await c.req.raw.formData();
  const params = new URLSearchParams();
  for (const [key, value] of body.entries()) {
    if (typeof value !== "string") {
      throw new ApiError(400, "INVALID_TOKEN_REQUEST", "トークンリクエストを確認してください。");
    }
    params.append(key, value);
  }
  return params;
}

const serviceTokenSchema = z.object({
  grantType: z.literal("client_credentials"),
  clientId: z.string().min(1).max(200),
  clientSecret: z.string().min(20).max(500),
}).strict();

const authorizationCodeTokenSchema = z.object({
  grantType: z.literal("authorization_code"),
  clientId: z.string().min(1).max(200),
  clientSecret: z.string().min(20).max(500),
  code: z.string().min(20).max(500),
  redirectUri: z.url().max(2_000),
  codeVerifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u),
}).strict();

const refreshTokenSchema = z.object({
  grantType: z.literal("refresh_token"),
  clientId: z.string().min(1).max(200),
  clientSecret: z.string().min(20).max(500),
  refreshToken: z.string().min(20).max(500).regex(/^[A-Za-z0-9_-]+$/u),
}).strict();

integrationAccess.post("/token", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
  await enforceBindingRateLimit(c.env.INTEGRATION_TOKEN_IP_LIMITER, `integration-token:${requestNetworkKey(c.req.raw)}`);
  const form = await tokenForm(c);
  const common = {
    grantType: form.get("grant_type"),
    clientId: form.get("client_id"),
    clientSecret: form.get("client_secret"),
  };
  let token: { accessToken: string; expiresIn: number; refreshToken?: string; refreshExpiresIn?: number };
  if (common.grantType === "client_credentials") {
    const parsed = serviceTokenSchema.safeParse(common);
    if (!parsed.success) throw new ApiError(400, "INVALID_TOKEN_REQUEST", "トークンリクエストを確認してください。");
    const integration = await verifyIntegrationClient(c.env.DB, parsed.data.clientId, parsed.data.clientSecret);
    if (integration.mode !== "service_account") {
      throw new ApiError(400, "INVALID_GRANT_TYPE", "この外部連携ではclient_credentialsを利用できません。");
    }
    token = await issueIntegrationAccessToken(c.env.DB, { integrationId: integration.id });
  } else if (common.grantType === "authorization_code") {
    const parsed = authorizationCodeTokenSchema.safeParse({
      ...common,
      code: form.get("code"),
      redirectUri: form.get("redirect_uri"),
      codeVerifier: form.get("code_verifier"),
    });
    if (!parsed.success) throw new ApiError(400, "INVALID_TOKEN_REQUEST", "トークンリクエストを確認してください。");
    const integration = await verifyIntegrationClient(c.env.DB, parsed.data.clientId, parsed.data.clientSecret);
    if (integration.mode !== "user_authorized") {
      throw new ApiError(400, "INVALID_GRANT_TYPE", "この外部連携ではauthorization_codeを利用できません。");
    }
    const code = await c.env.DB.prepare(
      `SELECT authorization.grant_id, authorization.user_id, authorization.redirect_uri,
              authorization.code_challenge, authorization.expires_at, authorization.used_at
       FROM circle_integration_authorization_codes authorization
       JOIN circle_integration_user_grants user_grant
         ON user_grant.id = authorization.grant_id AND user_grant.revoked_at IS NULL
       WHERE authorization.code_hash = ? AND authorization.integration_id = ?`,
    ).bind(await sha256(parsed.data.code), integration.id).first<{
      grant_id: string;
      user_id: string;
      redirect_uri: string;
      code_challenge: string;
      expires_at: number;
      used_at: number | null;
    }>();
    const current = now();
    const challenge = await sha256(parsed.data.codeVerifier);
    if (!code || code.used_at !== null || code.expires_at <= current
      || code.redirect_uri !== parsed.data.redirectUri
      || !await timingSafeEqual(challenge, code.code_challenge)) {
      throw new ApiError(400, "INVALID_AUTHORIZATION_CODE", "認可コードを確認してください。");
    }
    token = await exchangeIntegrationCode(c.env.DB, integration, {
      codeHash: await sha256(parsed.data.code),
      grantId: code.grant_id,
      userId: code.user_id,
    });
  } else if (common.grantType === "refresh_token") {
    const parsed = refreshTokenSchema.safeParse({ ...common, refreshToken: form.get("refresh_token") });
    if (!parsed.success) throw new ApiError(400, "INVALID_TOKEN_REQUEST", "トークンリクエストを確認してください。");
    const integration = await verifyIntegrationClient(c.env.DB, parsed.data.clientId, parsed.data.clientSecret);
    if (integration.mode !== "user_authorized") {
      throw new ApiError(400, "INVALID_GRANT_TYPE", "この外部連携ではrefresh_tokenを利用できません。");
    }
    token = await refreshIntegrationTokens(c.env.DB, integration, parsed.data.refreshToken);
  } else {
    throw new ApiError(400, "UNSUPPORTED_GRANT_TYPE", "grant_typeを確認してください。");
  }
  return c.json({
    access_token: token.accessToken,
    token_type: "Bearer",
    expires_in: token.expiresIn,
    ...(token.refreshToken ? { refresh_token: token.refreshToken, refresh_expires_in: token.refreshExpiresIn } : {}),
  });
});

const toolCallSchema = z.object({
  name: z.union([
    z.enum(ACCOUNT_TOOL_NAMES),
    z.string().regex(/^(?:li1|banner|logset|clip)_[a-z][a-z0-9_]*$/u),
  ]),
  input: z.record(z.string(), z.unknown()),
}).strict();

function isAccountToolName(name: string): name is AccountToolName {
  return ACCOUNT_TOOL_NAMES.some((toolName) => toolName === name);
}

async function authenticateIntegrationBearer(c: import("hono").Context<AppEnv>) {
  const authorization = c.req.header("Authorization");
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{20,500})$/u);
  if (!match?.[1]) throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Bearerアクセストークンが必要です。");
  return authenticateIntegrationAccessToken(c.env, match[1]);
}

integrationAccess.get("/navigation", async (c) => {
  await enforceBindingRateLimit(
    c.env.SSO_TOKEN_IP_LIMITER,
    `integration-navigation:${requestNetworkKey(c.req.raw)}`,
  );
  const actor = await authenticateIntegrationBearer(c);
  if (actor.userId === null) {
    throw new ApiError(403, "ACCOUNT_SCOPE_UNAVAILABLE", "この連携ではアカウント情報を利用できません。");
  }
  const config = parseInternalNavConfig(c.env);
  const staffCircleId = config !== null
    && (actor.allowedCircleIds?.some((id) => id.toLowerCase() === config.staffCircleId) ?? false)
    ? config.staffCircleId
    : null;
  const row = staffCircleId !== null
    ? await c.env.DB.prepare(
      `SELECT u.theme,
              EXISTS (
                SELECT 1
                FROM circle_members cm
                JOIN circles circle ON circle.id = cm.circle_id AND circle.status = 'active'
                WHERE cm.circle_id = ? AND cm.user_id = u.id
              ) AS is_staff_member
       FROM users u
       WHERE u.id = ? AND u.status = 'active'`,
    ).bind(staffCircleId, actor.userId).first<{ theme: Theme; is_staff_member: number }>()
    : await c.env.DB.prepare(
      "SELECT theme, 0 AS is_staff_member FROM users WHERE id = ? AND status = 'active'",
    ).bind(actor.userId).first<{ theme: Theme; is_staff_member: number }>();
  if (!row) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
  return jsonData(c, {
    theme: row.theme,
    ...(config !== null && row.is_staff_member === 1 ? { extraNavSections: config.sections } : {}),
  });
});

integrationAccess.post("/tools/call", async (c) => {
  const actor = await authenticateIntegrationBearer(c);
  const input = await parseJson(c, toolCallSchema);
  const result = isAccountToolName(input.name)
    ? await executeExternalAccountTool(actor, "integration_api", input.name, input.input)
    : await executeExternalHubTool(
      c.env,
      { kind: "integration", actor },
      "integration_api",
      input.name,
      input.input,
      null,
    );
  if (actor.userId && actor.grantClientId) await recordIntegrationClientUse(c.env.DB, actor.userId, "circle_integration", actor.grantClientId);
  return jsonData(c, result);
});

export default integrationAccess;
