import type { Context } from "hono";
import type { CircleOperationContext } from "../core/circle-operations";
import { createManagedIntegration, deleteManagedIntegration, integrationGuideBase, listManagedIntegrations,
  managedIntegrationSchema, managedIntegrationUpdateSchema, rotateManagedIntegrationSecret,
  setManagedIntegrationStatus, updateManagedIntegration } from "../core/circle-integrations";
import { WEBMCP_TOOL_NAMES } from "../../shared/account-tools";
import { consumeSensitiveActionAuthorization } from "../core/sensitive-action";
import { AuthorizationError, type AuthRequest } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { z } from "zod";
import {
  ACCOUNT_MCP_MAX_CIRCLES,
  ACCOUNT_MCP_READ_SCOPE_FOR_WRITE,
  ACCOUNT_MCP_SCOPES,
  isAccountMcpScope,
  needsCircleSelection,
  requiresReauthentication,
  type AccountMcpScope,
} from "../../shared/mcp-scopes";
import { versionedMediaUrl } from "../../shared/media";
import { executeAccountTool } from "../core/account-tools";
import { requireAuth } from "../core/auth";
import { apiMcpUsagePeriod, circleApiMcpUsage, previousApiMcpUsagePeriod } from "../core/api-mcp-usage";
import { now, randomToken, sha256 } from "../core/crypto";
import { audit } from "../core/db";
import { ApiError, jsonData, parseJson } from "../core/http";
import { cleanupRemoteMcpGrants, listIntegrationGrants, revokeIntegrationGrant } from "../core/oauth-grants";
import {
  integrationByClientId,
  parseRedirectUris,
  permissionsForIntegration,
  requireIntegrationMember,
  worksForIntegration,
} from "../core/integration-access";
import {
  requirePermission,
} from "../core/permissions";
import { ACCOUNT_ORIGIN } from "../../shared/services";
import type { AppEnv } from "../types";

const integrations = new Hono<AppEnv>();
integrations.use("*", requireAuth);

function circleOperationContext(c: Context<AppEnv>, circleId: string): CircleOperationContext {
  return { circleId, actor: { userId: c.get("user").id, auditMetadata: {}, allowedWorkIds: null } };
}

type CircleChoice = {
  id: string;
  name: string;
  iconUrl: string | null;
  role: "owner" | "admin" | "member";
};

const FOLDED_AUTHORIZATION_PARAMETERS = new Set([
  "client_id",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
]);

/**
 * Muse のカスタムコネクタは resource を専用のパラメーターにせず、authorization_url の
 * クエリ（/authorize?resource=...）に畳み込んで渡す。Muse がその URL に OAuth の
 * パラメーターを足すと、resource の値の後ろに `?` や `&` が続き、client_id などが
 * resource の中に入ってしまう。account の /authorize と MCP の resource だけを対象に、
 * 畳み込まれたパラメーターを元の位置へ戻す。resource は account の MCP に固定し、
 * それ以外の URL や resource は provider の検証にそのまま渡す。
 */
function foldedAuthorizationParameters(value: string, resourceUrl: string): URLSearchParams | null {
  const resource = new URL(resourceUrl);
  if (value.startsWith(`${resource.origin}/authorize?`)) {
    try {
      const authorizationUrl = new URL(value);
      if (authorizationUrl.origin !== resource.origin || authorizationUrl.pathname !== "/authorize"
        || authorizationUrl.hash
        || authorizationUrl.searchParams.get("resource") !== resourceUrl) return null;
      return authorizationUrl.searchParams;
    } catch {
      return null;
    }
  }
  if (value.startsWith(`${resourceUrl}?`)) {
    return new URLSearchParams(value.slice(resourceUrl.length + 1));
  }
  return null;
}

const canonicalMcp = `${ACCOUNT_ORIGIN}/mcp`;

function unfoldedAuthorizationQuery(query: string): string {
  if (!query.startsWith("?")) return query;
  const parameters = new URLSearchParams(query);
  const resources = parameters.getAll("resource");
  if (resources.length !== 1) return query;
  const folded = foldedAuthorizationParameters(resources[0]!, canonicalMcp);
  if (!folded) return query;
  const unfolded = new URLSearchParams(query);
  unfolded.delete("resource");
  unfolded.set("resource", canonicalMcp);
  for (const [name, value] of folded) {
    if (!FOLDED_AUTHORIZATION_PARAMETERS.has(name)) continue;
    const existing = unfolded.getAll(name);
    if (existing.length > 1 || (existing.length === 1 && existing[0] !== value)) return query;
    if (existing.length === 0) unfolded.append(name, value);
  }
  return `?${unfolded.toString()}`;
}

function authorizationRequest(c: import("hono").Context<AppEnv>, query: string): Request {
  if (!query.startsWith("?") || query.length > 8_000) {
    throw new ApiError(422, "INVALID_AUTHORIZATION_REQUEST", "連携リクエストを確認できませんでした。");
  }
  const url = new URL("/authorize", c.req.url);
  url.search = query;
  return new Request(url, { method: "GET", headers: c.req.raw.headers });
}

async function parseAuthorizationRequest(c: import("hono").Context<AppEnv>, query: string): Promise<AuthRequest> {
  if (query.length > 8_000) {
    throw new ApiError(422, "INVALID_AUTHORIZATION_REQUEST", "連携リクエストを確認できませんでした。");
  }
  const request = authorizationRequest(c, unfoldedAuthorizationQuery(query));
  try {
    return await c.env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      throw new ApiError(422, "INVALID_AUTHORIZATION_REQUEST", "連携リクエストを確認できませんでした。");
    }
    throw error;
  }
}

function supportedScopes(request: AuthRequest): AccountMcpScope[] {
  const scopes = request.scope.filter(isAccountMcpScope);
  if (scopes.length !== request.scope.length) {
    throw new ApiError(422, "UNSUPPORTED_OAUTH_SCOPE", "この連携が要求する権限には対応していません。");
  }
  return scopes;
}


async function circlesForUser(c: import("hono").Context<AppEnv>): Promise<CircleChoice[]> {
  const rows = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.icon_key, c.updated_at, m.role
     FROM circles c
     JOIN circle_members m ON m.circle_id = c.id
     JOIN circle_entitlements ce ON ce.circle_id = c.id AND ce.external_integrations_enabled = 1
     WHERE m.user_id = ? AND c.status = 'active'
     ORDER BY c.name COLLATE NOCASE`,
  ).bind(c.get("user").id).all<{
    id: string;
    name: string;
    icon_key: string | null;
    updated_at: number;
    role: "owner" | "admin" | "member";
  }>();
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    iconUrl: row.icon_key ? versionedMediaUrl(`/api/v1/circles/${row.id}/icon`, row.updated_at) : null,
    role: row.role,
  }));
}

function clientRegistrationKind(clientId: string): "metadata_document" | "dynamic_registration" {
  return URL.canParse(clientId) && new URL(clientId).protocol === "https:"
    ? "metadata_document"
    : "dynamic_registration";
}

function redirectDestination(redirectUri: string): { uri: string; host: string; local: boolean } {
  const url = new URL(redirectUri);
  return {
    uri: redirectUri,
    host: url.host,
    local: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
  };
}

integrations.get("/authorization-request", async (c) => {
  const query = new URL(c.req.url).search;
  const request = await parseAuthorizationRequest(c, query);
  const scopes = supportedScopes(request);
  const [client, circles] = await Promise.all([
    c.env.OAUTH_PROVIDER.lookupClient(request.clientId),
    circlesForUser(c),
  ]);
  if (!client) throw new ApiError(422, "OAUTH_CLIENT_NOT_FOUND", "連携元を確認できませんでした。");
  return jsonData(c, {
    client: {
      id: client.clientId,
      name: client.clientName ?? "外部アプリ",
      uri: client.clientUri ?? null,
      logoUri: client.logoUri ?? null,
      registration: clientRegistrationKind(client.clientId),
    },
    redirect: redirectDestination(request.redirectUri),
    requestedScopes: scopes,
    circles,
  });
});

const authorizeSchema = z.object({
  authorization: z.string().min(1).max(200).optional(),
  authorizationQuery: z.string().min(2).max(8_000),
  approved: z.boolean(),
  scopes: z.array(z.enum(ACCOUNT_MCP_SCOPES)).max(ACCOUNT_MCP_SCOPES.length),
  circleIds: z.array(z.uuid()).max(ACCOUNT_MCP_MAX_CIRCLES),
}).strict();

integrations.post("/authorization-request", async (c) => {
  const input = await parseJson(c, authorizeSchema);
  const request = await parseAuthorizationRequest(c, input.authorizationQuery);
  const requestedScopes = supportedScopes(request);
  const client = await c.env.OAUTH_PROVIDER.lookupClient(request.clientId);
  if (!client) throw new ApiError(422, "OAUTH_CLIENT_NOT_FOUND", "連携元を確認できませんでした。");

  if (!input.approved) {
    const redirect = new URL(request.redirectUri);
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("state", request.state);
    if (request.issuer) redirect.searchParams.set("iss", request.issuer);
    return jsonData(c, { redirectTo: redirect.toString() });
  }

  const grantedScopes = [...new Set(input.scopes)];
  if (grantedScopes.some((scope) => !requestedScopes.includes(scope))) {
    throw new ApiError(422, "OAUTH_SCOPE_NOT_REQUESTED", "要求されていない権限は許可できません。");
  }
  for (const [writeScope, readScope] of Object.entries(ACCOUNT_MCP_READ_SCOPE_FOR_WRITE) as Array<[AccountMcpScope, AccountMcpScope]>) {
    if (grantedScopes.includes(writeScope) && !grantedScopes.includes(readScope)) {
      throw new ApiError(422, "OAUTH_READ_SCOPE_REQUIRED", "変更を許可するには、対応する閲覧も許可してください。", {
        writeScope,
        readScope,
      });
    }
  }

  const availableCircles = await circlesForUser(c);
  const availableIds = new Set(availableCircles.map((circle) => circle.id));
  const circleIds = [...new Set(input.circleIds)];
  if (circleIds.some((circleId) => !availableIds.has(circleId))) {
    throw new ApiError(422, "INVALID_CIRCLE_SELECTION", "許可するサークルを確認してください。");
  }
  if (!needsCircleSelection(grantedScopes) && circleIds.length > 0) {
    throw new ApiError(422, "CIRCLE_SCOPE_REQUIRED", "サークルを選択するには対象サービスの閲覧権限が必要です。");
  }
  if (needsCircleSelection(grantedScopes) && circleIds.length === 0) {
    throw new ApiError(422, "CIRCLE_SELECTION_REQUIRED", "対象サークルを1件以上選択してください。");
  }

  if (requiresReauthentication(grantedScopes)) {
    if (!input.authorization) throw new ApiError(401, "REAUTHENTICATION_REQUIRED", "もう一度本人確認を行ってください。");
    await consumeSensitiveActionAuthorization(c.env.DB, {
      authorization: input.authorization, userId: c.get("user").id,
      sessionId: c.get("session").id, action: "mcp_authorize",
    });
  }
  const user = c.get("user");
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request,
    userId: user.id,
    // 同じクライアントIDを複数のエージェントセッションが共有するため、
    // 既存グラントを失効させると他セッションのトークンが即座に無効になり再認可が連鎖する。
    revokeExistingGrants: false,
    metadata: {
      clientName: client.clientName ?? "外部アプリ",
      circleNames: availableCircles.filter((circle) => circleIds.includes(circle.id)).map((circle) => circle.name),
    },
    scope: grantedScopes,
    props: {
      userId: user.id,
      circleIds,
      clientId: client.clientId,
      scopes: grantedScopes,
    },
  });
  await audit(c.env.DB, {
    actorUserId: user.id,
    action: "integration.authorized",
    targetType: "oauth_client",
    targetId: client.clientId,
    metadata: { scopes: grantedScopes, circleIds },
  });
  return jsonData(c, { redirectTo });
});

integrations.get("/circles/:circleId/clients", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  return jsonData(c, await listManagedIntegrations(c.env, { ...circleOperationContext(c, circleId), authorization }));
});

integrations.get("/circles/:circleId/usage", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  const requested = c.req.query("period");
  if (requested !== undefined && requested !== "current" && requested !== "previous") {
    throw new ApiError(400, "INVALID_PERIOD", "期間の指定が正しくありません。");
  }
  const period = requested === "previous" ? previousApiMcpUsagePeriod() : apiMcpUsagePeriod();
  return jsonData(c, await circleApiMcpUsage(c.env.DB, circleId, period, {
    canViewMembers: authorization.permissions.has("member.view"),
    allowedWorkIds: null,
    allowedPermissions: authorization.permissions,
  }));
});

integrations.post("/circles/:circleId/clients", async (c) => {
  const circleId = c.req.param("circleId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  const input = await parseJson(c, managedIntegrationSchema);
  return jsonData(c, await createManagedIntegration(c.env, { ...circleOperationContext(c, circleId), authorization }, input), 201);
});

integrations.put("/circles/:circleId/clients/:integrationId", async (c) => {
  const circleId = c.req.param("circleId");
  const integrationId = c.req.param("integrationId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  const input = await parseJson(c, managedIntegrationUpdateSchema);
  return jsonData(c, await updateManagedIntegration(c.env, { ...circleOperationContext(c, circleId), authorization }, { integrationId, ...input }));
});

integrations.post("/circles/:circleId/clients/:integrationId/disable", async (c) => {
  const circleId = c.req.param("circleId");
  const integrationId = c.req.param("integrationId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  try {
    return jsonData(c, await setManagedIntegrationStatus(c.env, { ...circleOperationContext(c, circleId), authorization }, { integrationId, status: "disabled" }));
  } catch (error) {
    if (error instanceof ApiError && error.code === "INTEGRATION_STATUS_UNCHANGED") {
      throw new ApiError(404, "INTEGRATION_NOT_FOUND", "有効な外部連携が見つかりません。");
    }
    throw error;
  }
});

integrations.post("/circles/:circleId/clients/:integrationId/enable", async (c) => {
  const circleId = c.req.param("circleId");
  const integrationId = c.req.param("integrationId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  return jsonData(c, await setManagedIntegrationStatus(c.env, { ...circleOperationContext(c, circleId), authorization }, { integrationId, status: "active" }));
});

integrations.delete("/circles/:circleId/clients/:integrationId", async (c) => {
  const circleId = c.req.param("circleId");
  const integrationId = c.req.param("integrationId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  return jsonData(c, await deleteManagedIntegration(c.env, { ...circleOperationContext(c, circleId), authorization }, { integrationId }));
});

integrations.post("/circles/:circleId/clients/:integrationId/credentials/rotate", async (c) => {
  const circleId = c.req.param("circleId");
  const integrationId = c.req.param("integrationId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  return jsonData(c, await rotateManagedIntegrationSecret(c.env, { ...circleOperationContext(c, circleId), authorization }, { integrationId }));
});

integrations.get("/circles/:circleId/clients/:integrationId/guide", async (c) => {
  const circleId = c.req.param("circleId");
  const integrationId = c.req.param("integrationId");
  const authorization = await requirePermission(c, circleId, "integration.manage");
  const { integration, base } = await integrationGuideBase(c.env, {
    ...circleOperationContext(c, circleId),
    authorization,
  }, integrationId);
  const authorizationUrl = `${c.env.APP_ORIGIN}/integration/authorize`;
  const tokenRequest: { method: string; contentType: string; body: Record<string, string> } = integration.mode === "user_authorized"
    ? {
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: {
        grant_type: "authorization_code",
        client_id: integration.clientId,
        client_secret: "<client_secret>",
        code: "<authorization_code>",
        redirect_uri: integration.redirectUris[0]!,
        code_verifier: "<pkce_code_verifier>",
      },
    }
    : {
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: {
        grant_type: "client_credentials",
        client_id: integration.clientId,
        client_secret: "<client_secret>",
      },
    };
  const refreshTokenRequest = {
    method: "POST",
    contentType: "application/x-www-form-urlencoded",
    body: {
      grant_type: "refresh_token", client_id: integration.clientId,
      client_secret: "<client_secret>", refresh_token: "<refresh_token>",
    },
  };
  const tokenRequestSchema = (body: Record<string, string>) => ({
    type: "object", additionalProperties: false, required: Object.keys(body),
    properties: Object.fromEntries(Object.entries(body).map(([key, example]) => [key,
      key === "grant_type" ? { type: "string", const: example } : { type: "string", example }])),
  });
  c.header("Cache-Control", "private, no-store");
  return jsonData(c, {
    ...base,
    oauth: integration.mode === "user_authorized"
      ? {
        grantType: "authorization_code",
        pkce: "S256",
        redirectUris: integration.redirectUris,
        authorizationRequest: {
          method: "GET",
          url: authorizationUrl,
          query: {
            response_type: "code",
            client_id: integration.clientId,
            redirect_uri: integration.redirectUris[0]!,
            state: "<random_state_at_least_16_characters>",
            code_challenge: "<base64url_sha256_code_verifier>",
            code_challenge_method: "S256",
          },
        },
        tokenRequest,
        refreshTokenRequest,
      }
      : { grantType: "client_credentials", tokenRequest },
    request: {
      method: "POST",
      contentType: "application/json",
      headers: { Authorization: "Bearer <access_token>" },
      body: { name: "list_circle_works", input: { circleId } },
    },
    openapi: {
      openapi: "3.1.0",
      info: { title: `${integration.name} API`, version: "3.1.0" },
      servers: [{ url: c.env.APP_ORIGIN }],
      paths: {
        "/integration/v1/tools/list": {
          get: {
            summary: "現在利用できるツール契約を取得",
            parameters: [{
              name: "If-None-Match",
              in: "header",
              required: false,
              schema: { type: "string" },
            }],
            responses: {
              "200": {
                description: "catalogVersionと完全なツール入力スキーマ",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["data"],
                      properties: {
                        data: {
                          type: "object",
                          required: ["catalogVersion", "tools"],
                          properties: {
                            catalogVersion: { type: "string" },
                            tools: { type: "array", items: { type: "object" } },
                          },
                        },
                      },
                    },
                  },
                },
              },
              "304": { description: "指定したカタログが現在も有効" },
            },
          },
        },
        "/integration/v1/token": {
          post: {
            summary: "アクセストークンを発行",
            requestBody: {
              required: true,
              content: {
                "application/x-www-form-urlencoded": {
                  schema: integration.mode === "user_authorized"
                    ? { oneOf: [tokenRequestSchema(tokenRequest.body), tokenRequestSchema(refreshTokenRequest.body)] }
                    : tokenRequestSchema(tokenRequest.body),
                },
              },
            },
            responses: {
              "200": {
                description: integration.mode === "user_authorized"
                  ? "最大1時間のaccess tokenと毎回交換するrefresh token。refresh_expires_inは初回交換から最大30日の残り秒数。"
                  : "有効期間1時間のBearerアクセストークン",
                content: { "application/json": { schema: {
                  type: "object", additionalProperties: false,
                  required: integration.mode === "user_authorized"
                    ? ["access_token", "token_type", "expires_in", "refresh_token", "refresh_expires_in"]
                    : ["access_token", "token_type", "expires_in"],
                  properties: {
                    access_token: { type: "string" }, token_type: { type: "string", const: "Bearer" },
                    expires_in: { type: "integer", minimum: 1, maximum: 3600 },
                    ...(integration.mode === "user_authorized" ? {
                      refresh_token: { type: "string" }, refresh_expires_in: { type: "integer", minimum: 1, maximum: 2592000 },
                    } : {}),
                  },
                } } },
              },
              "400": { description: "リクエスト、認可コード、更新用トークンまたは現在の許可が不正" },
              "401": { description: "Client IDまたはClient secretが不正" },
              "403": { description: "連携が利用不可" },
              "413": { description: "本文が16 KiBの上限を超過" },
            },
          },
        },
        "/integration/v1/tools/call": {
          post: {
            summary: "許可された操作を実行",
            security: [{ bearerAuth: [] }],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["name", "input"],
                    properties: {
                      name: {
                        type: "string",
                        pattern: "^(?:[a-z][a-z0-9_]*|(?:li1|banner|logset|clip)_[a-z][a-z0-9_]*)$",
                      },
                      input: { type: "object", additionalProperties: true },
                    },
                  },
                },
              },
            },
            responses: {
              "200": { description: "操作結果" },
              "401": { description: "アクセストークンが不正または失効" },
              "403": { description: "サークル・権限・作品の許可範囲外" },
              "413": { description: "本文が15 MiBの上限を超過" },
              "429": { description: "月間利用枠に到達" },
            },
          },
        },
      },
      components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
    },
  });
});

type ManagedAuthorizationRequest = {
  integration: Awaited<ReturnType<typeof integrationByClientId>>;
  redirectUri: string;
  state: string;
  codeChallenge: string;
};

const currentGrantConfigurationPredicate = `
  user_grant.member_only = integration.member_only
  AND user_grant.all_works = CASE WHEN EXISTS (
    SELECT 1 FROM circle_integration_works configured_work
    WHERE configured_work.integration_id = integration.id
  ) THEN 0 ELSE 1 END
  AND NOT EXISTS (
    SELECT 1 FROM circle_integration_permissions configured_permission
    WHERE configured_permission.integration_id = integration.id
      AND NOT EXISTS (
        SELECT 1 FROM circle_integration_user_grant_permissions granted_permission
        WHERE granted_permission.grant_id = user_grant.id
          AND granted_permission.permission = configured_permission.permission
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM circle_integration_user_grant_permissions granted_permission
    WHERE granted_permission.grant_id = user_grant.id
      AND NOT EXISTS (
        SELECT 1 FROM circle_integration_permissions configured_permission
        WHERE configured_permission.integration_id = integration.id
          AND configured_permission.permission = granted_permission.permission
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM circle_integration_works configured_work
    WHERE configured_work.integration_id = integration.id
      AND NOT EXISTS (
        SELECT 1 FROM circle_integration_user_grant_works granted_work
        WHERE granted_work.grant_id = user_grant.id
          AND granted_work.work_id = configured_work.work_id
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM circle_integration_user_grant_works granted_work
    WHERE granted_work.grant_id = user_grant.id
      AND NOT EXISTS (
        SELECT 1 FROM circle_integration_works configured_work
        WHERE configured_work.integration_id = integration.id
          AND configured_work.work_id = granted_work.work_id
      )
  )`;

async function currentUserGrantId(
  db: D1Database,
  integrationId: string,
  userId: string,
): Promise<string | null> {
  const grant = await db.prepare(
    `SELECT user_grant.id
     FROM circle_integration_user_grants user_grant
     JOIN circle_integrations integration ON integration.id = user_grant.integration_id
     WHERE integration.id = ? AND user_grant.user_id = ? AND user_grant.revoked_at IS NULL
       AND (${currentGrantConfigurationPredicate})`,
  ).bind(integrationId, userId).first<{ id: string }>();
  return grant?.id ?? null;
}

function authorizationCodeStatement(
  db: D1Database,
  input: {
    codeHash: string;
    integrationId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    current: number;
    configurationUpdatedAt: number;
  },
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO circle_integration_authorization_codes
      (code_hash, integration_id, grant_id, user_id, redirect_uri, code_challenge,
       created_at, expires_at)
     SELECT ?, integration.id, user_grant.id, user_grant.user_id, ?, ?, ?, ?
     FROM circle_integration_user_grants user_grant
     JOIN circle_integrations integration ON integration.id = user_grant.integration_id
     WHERE integration.id = ? AND integration.updated_at = ?
       AND user_grant.user_id = ? AND user_grant.revoked_at IS NULL
       AND (${currentGrantConfigurationPredicate})`,
  ).bind(
    input.codeHash,
    input.redirectUri,
    input.codeChallenge,
    input.current,
    input.current + 5 * 60_000,
    input.integrationId,
    input.configurationUpdatedAt,
    input.userId,
  );
}

async function managedAuthorizationRequest(
  c: import("hono").Context<AppEnv>,
  rawQuery: string,
): Promise<ManagedAuthorizationRequest> {
  if (!rawQuery.startsWith("?") || rawQuery.length > 8_000) {
    throw new ApiError(422, "INVALID_AUTHORIZATION_REQUEST", "連携リクエストを確認できませんでした。");
  }
  const query = new URLSearchParams(rawQuery.slice(1));
  const parsed = z.object({
    responseType: z.literal("code"),
    clientId: z.string().min(1).max(200),
    redirectUri: z.url().max(2_000),
    state: z.string().min(16).max(500),
    codeChallenge: z.string().min(43).max(128).regex(/^[A-Za-z0-9_-]+$/u),
    codeChallengeMethod: z.literal("S256"),
  }).safeParse({
    responseType: query.get("response_type"),
    clientId: query.get("client_id"),
    redirectUri: query.get("redirect_uri"),
    state: query.get("state"),
    codeChallenge: query.get("code_challenge"),
    codeChallengeMethod: query.get("code_challenge_method"),
  });
  if (!parsed.success) {
    throw new ApiError(422, "INVALID_AUTHORIZATION_REQUEST", "連携リクエストを確認できませんでした。");
  }
  const integration = await integrationByClientId(c.env.DB, parsed.data.clientId);
  if (integration.mode !== "user_authorized") {
    throw new ApiError(422, "INVALID_AUTHORIZATION_FLOW", "この外部連携はユーザー許可型ではありません。");
  }
  if (!parseRedirectUris(integration.redirect_uris_json).includes(parsed.data.redirectUri)) {
    throw new ApiError(422, "INVALID_REDIRECT_URI", "リダイレクトURLが登録内容と一致しません。");
  }
  await requireIntegrationMember(c.env.DB, integration, c.get("user").id);
  return {
    integration,
    redirectUri: parsed.data.redirectUri,
    state: parsed.data.state,
    codeChallenge: parsed.data.codeChallenge,
  };
}

integrations.get("/managed-authorization-request", async (c) => {
  const request = await managedAuthorizationRequest(c, new URL(c.req.url).search);
  const userId = c.get("user").id;
  const [permissions, workIds, existingGrantId] = await Promise.all([
    permissionsForIntegration(c.env.DB, request.integration.id),
    worksForIntegration(c.env.DB, request.integration.id),
    currentUserGrantId(c.env.DB, request.integration.id, userId),
  ]);
  const works = workIds === null || workIds.length === 0
    ? []
    : (await c.env.DB.prepare(
      `SELECT id, name FROM works
       WHERE circle_id = ? AND status = 'active' AND id IN (SELECT value FROM json_each(?))
       ORDER BY name COLLATE NOCASE`,
    ).bind(request.integration.circle_id, JSON.stringify(workIds)).all<{ id: string; name: string }>()).results;
  return jsonData(c, {
    client: { id: request.integration.client_id, name: request.integration.name },
    circle: { id: request.integration.circle_id, name: request.integration.circle_name },
    description: request.integration.description,
    memberOnly: Boolean(request.integration.member_only),
    privacyPolicyUrl: request.integration.privacy_policy_url,
    termsOfServiceUrl: request.integration.terms_of_service_url,
    configurationUpdatedAt: request.integration.updated_at,
    permissions,
    works,
    allWorks: workIds === null,
    previouslyAuthorized: existingGrantId !== null,
  });
});

const managedAuthorizationDecisionSchema = z.object({
  authorizationQuery: z.string().min(2).max(8_000),
  approved: z.boolean(),
  configurationUpdatedAt: z.number().int().nonnegative(),
}).strict();

integrations.post("/managed-authorization-request", async (c) => {
  const input = await parseJson(c, managedAuthorizationDecisionSchema);
  const request = await managedAuthorizationRequest(c, input.authorizationQuery);
  const redirect = new URL(request.redirectUri);
  redirect.searchParams.set("state", request.state);
  if (!input.approved) {
    redirect.searchParams.set("error", "access_denied");
    return jsonData(c, { redirectTo: redirect.toString() });
  }
  if (input.configurationUpdatedAt !== request.integration.updated_at) {
    throw new ApiError(
      409,
      "INTEGRATION_CONFIGURATION_CHANGED",
      "連携内容が変更されました。内容を確認し直してください。",
    );
  }
  const userId = c.get("user").id;
  const grantId = crypto.randomUUID();
  const rawCode = randomToken(32);
  const current = now();
  const codeStatement = authorizationCodeStatement(c.env.DB, {
    codeHash: await sha256(rawCode),
    integrationId: request.integration.id,
    userId,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    current,
    configurationUpdatedAt: input.configurationUpdatedAt,
  });
  const existingGrantId = await currentUserGrantId(c.env.DB, request.integration.id, userId);
  let authorizationCodeCreated: D1Result;
  if (existingGrantId !== null) {
    authorizationCodeCreated = await codeStatement.run();
  } else {
    const results = await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE circle_integration_tokens SET revoked_at = ?
         WHERE grant_id IN (
           SELECT user_grant.id
           FROM circle_integration_user_grants user_grant
           JOIN circle_integrations integration ON integration.id = user_grant.integration_id
           WHERE integration.id = ? AND integration.updated_at = ?
             AND user_grant.user_id = ? AND user_grant.revoked_at IS NULL
             AND NOT (${currentGrantConfigurationPredicate})
         ) AND revoked_at IS NULL`,
      ).bind(current, request.integration.id, input.configurationUpdatedAt, userId),
      c.env.DB.prepare(
        `UPDATE circle_integration_user_grants AS user_grant SET revoked_at = ?
         WHERE user_grant.integration_id = ? AND user_grant.user_id = ?
           AND user_grant.revoked_at IS NULL
           AND EXISTS (
             SELECT 1 FROM circle_integrations integration
             WHERE integration.id = user_grant.integration_id AND integration.updated_at = ?
               AND NOT (${currentGrantConfigurationPredicate})
           )`,
      ).bind(current, request.integration.id, userId, input.configurationUpdatedAt),
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO circle_integration_user_grants
          (id, integration_id, user_id, member_only, all_works, created_at)
         SELECT ?, integration.id, ?, integration.member_only,
                CASE WHEN EXISTS (
                  SELECT 1 FROM circle_integration_works configured_work
                  WHERE configured_work.integration_id = integration.id
                ) THEN 0 ELSE 1 END,
                ?
         FROM circle_integrations integration
         WHERE integration.id = ? AND integration.updated_at = ?
           AND NOT EXISTS (
             SELECT 1 FROM circle_integration_user_grants active_grant
             WHERE active_grant.integration_id = integration.id
               AND active_grant.user_id = ? AND active_grant.revoked_at IS NULL
           )`,
      ).bind(
        grantId,
        userId,
        current,
        request.integration.id,
        input.configurationUpdatedAt,
        userId,
      ),
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO circle_integration_user_grant_permissions (grant_id, permission)
         SELECT user_grant.id, permission.permission
         FROM circle_integration_user_grants user_grant
         JOIN circle_integrations integration ON integration.id = user_grant.integration_id
         JOIN circle_integration_permissions permission ON permission.integration_id = integration.id
         WHERE integration.id = ? AND integration.updated_at = ?
           AND user_grant.user_id = ? AND user_grant.revoked_at IS NULL`,
      ).bind(request.integration.id, input.configurationUpdatedAt, userId),
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO circle_integration_user_grant_works (grant_id, work_id)
         SELECT user_grant.id, scope.work_id
         FROM circle_integration_user_grants user_grant
         JOIN circle_integrations integration ON integration.id = user_grant.integration_id
         JOIN circle_integration_works scope ON scope.integration_id = integration.id
         WHERE integration.id = ? AND integration.updated_at = ?
           AND user_grant.user_id = ? AND user_grant.revoked_at IS NULL`,
      ).bind(request.integration.id, input.configurationUpdatedAt, userId),
      codeStatement,
    ]);
    authorizationCodeCreated = results[5]!;
  }
  if (authorizationCodeCreated.meta.changes !== 1) {
    throw new ApiError(
      409,
      "INTEGRATION_CONFIGURATION_CHANGED",
      "連携内容が変更されました。内容を確認し直してください。",
    );
  }
  await audit(c.env.DB, {
    actorUserId: userId,
    circleId: request.integration.circle_id,
    action: "integration.user_authorized",
    targetType: "circle_integration",
    targetId: request.integration.id,
  });
  redirect.searchParams.set("code", rawCode);
  c.header("Cache-Control", "no-store");
  return jsonData(c, { redirectTo: redirect.toString() });
});

const grantListQuerySchema = z.object({
  cursor: z.string().min(1).max(2_000).optional(),
}).strict();

integrations.get("/grants", async (c) => {
  const query = grantListQuerySchema.safeParse(c.req.query());
  if (!query.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return jsonData(c, await listIntegrationGrants(c.env, c.get("user").id, query.data.cursor ?? null));
});

const grantCleanupSchema = z.object({
  clientId: z.string().min(1).max(2_000),
  keep: z.enum(["latest", "none"]),
}).strict();

integrations.post("/grants/remote_mcp/cleanup", async (c) => {
  const input = await parseJson(c, grantCleanupSchema);
  const userId = c.get("user").id;
  const result = await cleanupRemoteMcpGrants(c.env, userId, input);
  if (result.revokedGrantIds.length > 0) {
    await audit(c.env.DB, {
      actorUserId: userId,
      action: "integration.revoked",
      targetType: "oauth_client",
      targetId: input.clientId,
      metadata: { grantIds: result.revokedGrantIds, keep: input.keep, keptGrantId: result.kept },
    });
  }
  return jsonData(c, { revoked: result.revokedGrantIds.length, remaining: result.remaining });
});

integrations.delete("/grants/:source/:grantId", async (c) => {
  const source = z.enum(["remote_mcp", "circle_integration"]).safeParse(c.req.param("source"));
  if (!source.success) throw new ApiError(404, "GRANT_NOT_FOUND", "外部連携が見つかりません。");
  const grantId = c.req.param("grantId");
  const userId = c.get("user").id;
  await revokeIntegrationGrant(c.env, userId, source.data, grantId);
  await audit(c.env.DB, {
    actorUserId: userId,
    action: "integration.revoked",
    targetType: source.data === "remote_mcp" ? "oauth_grant" : "circle_integration_grant",
    targetId: grantId,
  });
  return jsonData(c, { revoked: true });
});

const webMcpCallSchema = z.object({
  name: z.enum(WEBMCP_TOOL_NAMES),
  input: z.record(z.string(), z.unknown()),
}).strict();

integrations.post("/webmcp/call", async (c) => {
  const input = await parseJson(c, webMcpCallSchema);
  const result = await executeAccountTool({
    kind: "user",
    env: c.env,
    userId: c.get("user").id,
    scopes: new Set<AccountMcpScope>(["account.read", "circles.read"]),
    allowedCircleIds: null,
    allowedWorkIds: null,
  }, input.name, input.input);
  return jsonData(c, result);
});

export default integrations;
