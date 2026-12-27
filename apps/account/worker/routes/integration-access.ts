import { retryTransientD1Read } from "@service-arito/brand";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ACCOUNT_TOOL_NAMES,
  type AccountToolName,
} from "../../shared/account-tools";
import { authorizeCircle, authorizedIntegrationUserId, requireAllowedWork } from "../core/account-tools";
import { serveMediaObject } from "../core/media";
import { externalToolCatalog } from "../core/external-tool-catalog";
import { executeExternalAccountTool, executeExternalHubTool } from "../core/external-tool-execution";
import { parseInternalNavConfig } from "../core/internal-nav";
import { recordIntegrationClientUse } from "../core/oauth-grants";
import { now, sha256, timingSafeEqual } from "../core/crypto";
import { enforceBindingRateLimit, requestNetworkKey } from "../core/db";
import {
  authenticateIntegrationAccessToken,
  issueIntegrationAccessToken,
  touchCircleIntegrationLastUsed,
  verifyIntegrationClient,
} from "../core/integration-access";
import { ApiError, jsonData, parseJson } from "../core/http";
import { exchangeIntegrationCode, refreshIntegrationTokens } from "../core/integration-refresh";
import type { Theme } from "../../shared/theme";
import type { AppEnv } from "../types";

const integrationAccess = new Hono<AppEnv>();
type CatalogResponse = { body: string; version: string; etag: string; cacheable: boolean };
let cachedCatalog: CatalogResponse | undefined;

async function integrationCatalog(env: AppEnv["Bindings"]): Promise<CatalogResponse> {
  if (cachedCatalog) return cachedCatalog;
  const data = await externalToolCatalog(env, "integration_api");
  const version = data.catalogVersion;
  const catalog = {
    body: JSON.stringify({ data }),
    version,
    etag: `"${version}"`,
    cacheable: !data.unavailableServices?.length,
  };
  if (catalog.cacheable) cachedCatalog = catalog;
  return catalog;
}

integrationAccess.get("/tools/list", async (c) => {
  await enforceBindingRateLimit(
    c.env.AUTH_IP_LIMITER,
    `integration-tools-list:${requestNetworkKey(c.req.raw)}`,
  );
  const { body, version, etag, cacheable } = await integrationCatalog(c.env);
  const headers = new Headers({
    ETag: etag,
    "Cache-Control": cacheable ? "public, max-age=0, must-revalidate" : "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "X-Account-Catalog-Version": version,
  });
  if (cacheable && c.req.header("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Type", "application/json");
  return new Response(body, { headers });
});

async function tokenForm(c: Context<AppEnv>): Promise<URLSearchParams> {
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
    const codeHash = await sha256(parsed.data.code);
    const code = await retryTransientD1Read(() => c.env.DB.prepare(
      `SELECT authorization.grant_id, authorization.user_id, authorization.redirect_uri,
              authorization.code_challenge, authorization.expires_at, authorization.used_at
       FROM circle_integration_authorization_codes authorization
       JOIN circle_integration_user_grants user_grant
         ON user_grant.id = authorization.grant_id AND user_grant.revoked_at IS NULL
       WHERE authorization.code_hash = ? AND authorization.integration_id = ?`,
    ).bind(codeHash, integration.id).first<{
      grant_id: string;
      user_id: string;
      redirect_uri: string;
      code_challenge: string;
      expires_at: number;
      used_at: number | null;
    }>());
    const current = now();
    const challenge = await sha256(parsed.data.codeVerifier);
    if (!code || code.used_at !== null || code.expires_at <= current
      || code.redirect_uri !== parsed.data.redirectUri
      || !await timingSafeEqual(challenge, code.code_challenge)) {
      throw new ApiError(400, "INVALID_AUTHORIZATION_CODE", "認可コードを確認してください。");
    }
    token = await exchangeIntegrationCode(c.env.DB, integration, {
      codeHash,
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

async function authenticateIntegrationBearer(c: Context<AppEnv>) {
  const authorization = c.req.header("Authorization");
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{20,500})$/u);
  if (!match?.[1]) throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Bearerアクセストークンが必要です。");
  return authenticateIntegrationAccessToken(c.env, match[1]);
}

async function authenticateMediaRequest(c: Context<AppEnv>) {
  await enforceBindingRateLimit(
    c.env.SSO_TOKEN_IP_LIMITER,
    `integration-media:${requestNetworkKey(c.req.raw)}`,
  );
  return authenticateIntegrationBearer(c);
}

function serveIcon(c: Context<AppEnv>, key: string | null) {
  if (!key) throw new ApiError(404, "ICON_NOT_FOUND", "アイコンがありません。");
  return serveMediaObject(c, key, {
    cacheControl: "private, max-age=300",
    missingCode: "ICON_NOT_FOUND",
    missingMessage: "アイコンがありません。",
  });
}

integrationAccess.get("/account/me/avatar", async (c) => {
  const actor = await authenticateMediaRequest(c);
  if (actor.mode !== "user_authorized") {
    throw new ApiError(403, "ACCOUNT_SCOPE_UNAVAILABLE", "この連携ではアカウント情報を利用できません。");
  }
  const userId = await authorizedIntegrationUserId(actor);
  const user = await retryTransientD1Read(() => c.env.DB.prepare("SELECT avatar_key FROM users WHERE id = ? AND status = 'active'")
    .bind(userId).first<{ avatar_key: string | null }>());
  if (!user) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
  if (!user.avatar_key) throw new ApiError(404, "AVATAR_NOT_FOUND", "プロフィール画像がありません。");
  return serveMediaObject(c, user.avatar_key, {
    cacheControl: "private, max-age=300",
    missingCode: "AVATAR_NOT_FOUND",
    missingMessage: "プロフィール画像がありません。",
  });
});

integrationAccess.get("/circles/:circleId/icon", async (c) => {
  const actor = await authenticateMediaRequest(c);
  const circleId = c.req.param("circleId");
  await authorizeCircle(actor, circleId, "circle.view");
  const circle = await retryTransientD1Read(() => c.env.DB.prepare("SELECT icon_key FROM circles WHERE id = ? AND status = 'active'")
    .bind(circleId).first<{ icon_key: string | null }>());
  return serveIcon(c, circle?.icon_key ?? null);
});

integrationAccess.get("/circles/:circleId/works/:workId/icon", async (c) => {
  const actor = await authenticateMediaRequest(c);
  const { circleId, workId } = c.req.param();
  await authorizeCircle(actor, circleId, "work.view");
  requireAllowedWork(actor, workId);
  const work = await retryTransientD1Read(() => c.env.DB.prepare("SELECT icon_key FROM works WHERE id = ? AND circle_id = ? AND status = 'active'")
    .bind(workId, circleId).first<{ icon_key: string | null }>());
  if (!work) throw new ApiError(403, "WORK_NOT_GRANTED", "この連携には対象作品が許可されていません。");
  return serveIcon(c, work.icon_key);
});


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
    ? await retryTransientD1Read(() => c.env.DB.prepare(
      `SELECT u.theme,
              EXISTS (
                SELECT 1
                FROM circle_members cm
                JOIN circles circle ON circle.id = cm.circle_id AND circle.status = 'active'
                WHERE cm.circle_id = ? AND cm.user_id = u.id
              ) AS is_staff_member
       FROM users u
       WHERE u.id = ? AND u.status = 'active'`,
    ).bind(staffCircleId, actor.userId).first<{ theme: Theme; is_staff_member: number }>())
    : await retryTransientD1Read(() => c.env.DB.prepare(
      "SELECT theme, 0 AS is_staff_member FROM users WHERE id = ? AND status = 'active'",
    ).bind(actor.userId).first<{ theme: Theme; is_staff_member: number }>());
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
  c.executionCtx.waitUntil(touchCircleIntegrationLastUsed(c.env.DB, actor.integrationId, actor.lastUsedAt).catch(() => {}));
  if (actor.userId && actor.grantClientId) c.executionCtx.waitUntil(recordIntegrationClientUse(c.env.DB, actor.userId, "circle_integration", actor.grantClientId));
  return jsonData(c, result);
});

export default integrationAccess;
