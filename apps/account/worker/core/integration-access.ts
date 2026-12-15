import type { CircleIntegrationMode } from "../../shared/account-types";
export type { CircleIntegrationMode } from "../../shared/account-types";
import type { AccountMcpScope } from "../../shared/mcp-scopes";
import type { AccountToolActor } from "./account-tools";
import { now, randomToken, sha256, timingSafeEqual } from "./crypto";
import { ApiError } from "./http";
import { CLIP_PERMISSIONS, type Permission } from "./permissions";
import type { Bindings } from "../types";



export { CIRCLE_INTEGRATION_PERMISSIONS } from "../../shared/permissions";

const CLIP_WRITE_PERMISSIONS = [
  "clip.manage",
  "clip.project.settings.manage",
  "clip.circle.settings.manage",
  "clip.connector.manage",
  "clip.delivery.manage",
] as const satisfies readonly Permission[];

export type CircleIntegrationAccessRow = {
  id: string;
  circle_id: string;
  circle_name: string;
  name: string;
  description: string;
  mode: CircleIntegrationMode;
  member_only: number;
  client_id: string;
  redirect_uris_json: string;
  privacy_policy_url: string | null;
  terms_of_service_url: string | null;
  status: "active" | "disabled";
  updated_at: number;
  external_integrations_enabled: number;
  monthly_api_mcp_request_limit: number | null;
};

type CredentialRow = CircleIntegrationAccessRow & {
  secret_hash: string;
};

type AccessTokenRow = CircleIntegrationAccessRow & {
  grant_id: string | null;
  grant_member_only: number | null;
  grant_all_works: number | null;
  user_id: string | null;
  token_expires_at: number;
  token_revoked_at: number | null;
  grant_revoked_at: number | null;
  user_status: "active" | "deletion_requested" | "deleted" | null;
  refresh_family_id: string | null;
  refresh_family_expires_at: number | null;
  refresh_family_revoked_at: number | null;
};

function assertAvailable(integration: CircleIntegrationAccessRow): void {
  if (integration.status !== "active") {
    throw new ApiError(403, "INTEGRATION_DISABLED", "この外部連携は無効化されています。");
  }
  if (!integration.external_integrations_enabled) {
    throw new ApiError(403, "INTEGRATION_PLAN_UNAVAILABLE", "このサークルでは外部連携を利用できません。");
  }
}

export function parseRedirectUris(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.some((uri) => typeof uri !== "string")) {
    throw new ApiError(500, "INVALID_INTEGRATION_CONFIGURATION", "外部連携の設定を確認できませんでした。");
  }
  return parsed;
}

export async function verifyIntegrationClient(
  db: D1Database,
  clientId: string,
  clientSecret: string,
): Promise<CredentialRow> {
  const integration = await db.prepare(
    `SELECT integration.id, integration.circle_id, circle.name AS circle_name,
            integration.name, integration.description, integration.mode, integration.member_only,
            integration.client_id, integration.redirect_uris_json,
            integration.privacy_policy_url, integration.terms_of_service_url, integration.status,
            integration.updated_at,
            entitlement.external_integrations_enabled,
            entitlement.monthly_api_mcp_request_limit, credential.secret_hash
     FROM circle_integrations integration
     JOIN circles circle ON circle.id = integration.circle_id AND circle.status = 'active'
     JOIN circle_entitlements entitlement ON entitlement.circle_id = integration.circle_id
     JOIN circle_integration_credentials credential ON credential.integration_id = integration.id
     WHERE integration.client_id = ?`,
  ).bind(clientId).first<CredentialRow>();
  if (!integration) throw new ApiError(401, "INVALID_CLIENT", "連携用の認証情報を確認してください。");
  const providedHash = await sha256(clientSecret);
  if (!await timingSafeEqual(providedHash, integration.secret_hash)) {
    throw new ApiError(401, "INVALID_CLIENT", "連携用の認証情報を確認してください。");
  }
  assertAvailable(integration);
  return integration;
}

export async function integrationByClientId(
  db: D1Database,
  clientId: string,
): Promise<CircleIntegrationAccessRow> {
  const integration = await db.prepare(
    `SELECT integration.id, integration.circle_id, circle.name AS circle_name,
            integration.name, integration.description, integration.mode, integration.member_only,
            integration.client_id, integration.redirect_uris_json,
            integration.privacy_policy_url, integration.terms_of_service_url, integration.status,
            integration.updated_at,
            entitlement.external_integrations_enabled,
            entitlement.monthly_api_mcp_request_limit
     FROM circle_integrations integration
     JOIN circles circle ON circle.id = integration.circle_id AND circle.status = 'active'
     JOIN circle_entitlements entitlement ON entitlement.circle_id = integration.circle_id
     WHERE integration.client_id = ?`,
  ).bind(clientId).first<CircleIntegrationAccessRow>();
  if (!integration) throw new ApiError(404, "INTEGRATION_NOT_FOUND", "外部連携が見つかりません。");
  assertAvailable(integration);
  return integration;
}

export async function requireIntegrationMember(
  db: D1Database,
  integration: CircleIntegrationAccessRow,
  userId: string,
  memberOnly = Boolean(integration.member_only),
): Promise<void> {
  if (!memberOnly) return;
  const member = await db.prepare(
    `SELECT 1 AS present
     FROM circle_members membership
     JOIN users user ON user.id = membership.user_id AND user.status = 'active'
     WHERE membership.circle_id = ? AND membership.user_id = ?`,
  ).bind(integration.circle_id, userId).first<{ present: number }>();
  if (!member) {
    throw new ApiError(403, "INTEGRATION_MEMBERS_ONLY", "この外部連携は同じサークルのメンバーだけが利用できます。");
  }
}

export async function permissionsForIntegration(
  db: D1Database,
  integrationId: string,
): Promise<Permission[]> {
  const rows = await db.prepare(
    "SELECT permission FROM circle_integration_permissions WHERE integration_id = ? ORDER BY permission",
  ).bind(integrationId).all<{ permission: Permission }>();
  return rows.results.map((row) => row.permission);
}

export async function worksForIntegration(
  db: D1Database,
  integrationId: string,
): Promise<string[] | null> {
  const rows = await db.prepare(
    "SELECT work_id FROM circle_integration_works WHERE integration_id = ? ORDER BY work_id",
  ).bind(integrationId).all<{ work_id: string }>();
  return rows.results.length > 0 ? rows.results.map((row) => row.work_id) : null;
}

export async function permissionsForUserGrant(db: D1Database, grantId: string): Promise<Permission[]> {
  const rows = await db.prepare(
    `SELECT permission FROM circle_integration_user_grant_permissions
     WHERE grant_id = ? ORDER BY permission`,
  ).bind(grantId).all<{ permission: Permission }>();
  return rows.results.map((row) => row.permission);
}

export async function worksForUserGrant(
  db: D1Database,
  grantId: string,
  allWorks: boolean,
): Promise<string[] | null> {
  if (allWorks) return null;
  const rows = await db.prepare(
    "SELECT work_id FROM circle_integration_user_grant_works WHERE grant_id = ? ORDER BY work_id",
  ).bind(grantId).all<{ work_id: string }>();
  return rows.results.map((row) => row.work_id);
}

function intersectWorkScopes(
  grantedWorkIds: readonly string[] | null,
  configuredWorkIds: readonly string[] | null,
): string[] | null {
  if (grantedWorkIds === null) return configuredWorkIds === null ? null : [...configuredWorkIds];
  if (configuredWorkIds === null) return [...grantedWorkIds];
  const configured = new Set(configuredWorkIds);
  return grantedWorkIds.filter((workId) => configured.has(workId));
}

export function integrationScopesForPermissions(permissions: readonly Permission[]): Set<AccountMcpScope> {
  const scopes = new Set<AccountMcpScope>(["account.read", "circles.read"]);
  const writePermissions = new Set<Permission>([
    "circle.manage", "circle.delete", "member.invite", "member.manage", "permission.manage",
    "work.create", "work.update", "work.delete", "integration.manage",
  ]);
  if (permissions.some((permission) => writePermissions.has(permission))) scopes.add("circles.write");
  if (permissions.includes("integration.manage")) {
    scopes.add("integrations.read");
    scopes.add("integrations.write");
  }
  const serviceScopes = [
    { read: "link.view", writes: ["link.create", "link.update", "link.delete"], readScope: "links.read", writeScope: "links.write" },
    { read: "banner.view", writes: ["banner.create", "banner.update", "banner.delete"], readScope: "banners.read", writeScope: "banners.write" },
    { read: "logset.view", writes: ["logset.create", "logset.update", "logset.delete"], readScope: "changelogs.read", writeScope: "changelogs.write" },
  ] as const satisfies ReadonlyArray<{
    read: Permission;
    writes: readonly Permission[];
    readScope: AccountMcpScope;
    writeScope: AccountMcpScope;
  }>;
  for (const service of serviceScopes) {
    if (permissions.includes(service.read)) scopes.add(service.readScope);
    if (service.writes.some((permission) => permissions.includes(permission))) scopes.add(service.writeScope);
  }
  if (CLIP_PERMISSIONS.some((permission) => permissions.includes(permission))) {
    scopes.add("clip.read");
  }
  if (permissions.includes("clip.raw.view")) scopes.add("clip.raw.read");
  if (CLIP_WRITE_PERMISSIONS.some((permission) => permissions.includes(permission))) {
    scopes.add("clip.write");
  }
  return scopes;
}

export async function issueIntegrationAccessToken(
  db: D1Database,
  input: { integrationId: string; grantId?: string | null; userId?: string | null },
): Promise<{ accessToken: string; expiresIn: number }> {
  const accessToken = randomToken(32);
  const current = now();
  const expiresIn = 60 * 60;
  await db.prepare(
    `INSERT INTO circle_integration_tokens
      (token_hash, integration_id, grant_id, user_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(
    await sha256(accessToken),
    input.integrationId,
    input.grantId ?? null,
    input.userId ?? null,
    current,
    current + expiresIn * 1000,
  ).run();
  return { accessToken, expiresIn };
}

export async function authenticateIntegrationAccessToken(
  env: Bindings,
  rawToken: string,
): Promise<Extract<AccountToolActor, { kind: "integration" }>> {
  const db = env.DB;
  const current = now();
  const token = await db.prepare(
    `SELECT integration.id, integration.circle_id, circle.name AS circle_name,
            integration.name, integration.description, integration.mode, integration.member_only,
            integration.client_id, integration.redirect_uris_json,
            integration.privacy_policy_url, integration.terms_of_service_url, integration.status,
            integration.updated_at,
            entitlement.external_integrations_enabled,
            entitlement.monthly_api_mcp_request_limit,
            token.grant_id, token.user_id, token.expires_at AS token_expires_at,
            token.revoked_at AS token_revoked_at, user_grant.revoked_at AS grant_revoked_at,
            user_grant.member_only AS grant_member_only,
            user_grant.all_works AS grant_all_works,
            token_user.status AS user_status, token.refresh_family_id,
            refresh_family.expires_at AS refresh_family_expires_at,
            refresh_family.revoked_at AS refresh_family_revoked_at
     FROM circle_integration_tokens token
     JOIN circle_integrations integration ON integration.id = token.integration_id
     JOIN circles circle ON circle.id = integration.circle_id AND circle.status = 'active'
     JOIN circle_entitlements entitlement ON entitlement.circle_id = integration.circle_id
     LEFT JOIN circle_integration_user_grants user_grant ON user_grant.id = token.grant_id
     LEFT JOIN users token_user ON token_user.id = token.user_id
     LEFT JOIN circle_integration_refresh_families refresh_family ON refresh_family.id = token.refresh_family_id
     WHERE token.token_hash = ?`,
  ).bind(await sha256(rawToken)).first<AccessTokenRow>();
  if (!token || token.token_revoked_at !== null || token.token_expires_at <= current
    || (token.grant_id !== null && token.grant_revoked_at !== null)
    || (token.grant_id !== null && (token.grant_member_only === null || token.grant_all_works === null))
    || (token.user_id !== null && token.user_status !== "active")
    || (token.refresh_family_id !== null && (token.refresh_family_expires_at === null
      || token.refresh_family_expires_at <= current || token.refresh_family_revoked_at !== null))) {
    throw new ApiError(401, "INVALID_ACCESS_TOKEN", "アクセストークンを確認してください。");
  }
  assertAvailable(token);
  const [configuredPermissions, configuredWorkIds] = await Promise.all([
    permissionsForIntegration(db, token.id),
    worksForIntegration(db, token.id),
  ]);
  let permissions = configuredPermissions;
  let allowedWorkIds = configuredWorkIds;
  let requireUserPermissions = token.user_id !== null;
  if (token.grant_id !== null) {
    const [grantedPermissions, grantedWorkIds] = await Promise.all([
      permissionsForUserGrant(db, token.grant_id),
      worksForUserGrant(db, token.grant_id, Boolean(token.grant_all_works)),
    ]);
    const configured = new Set(configuredPermissions);
    permissions = grantedPermissions.filter((permission) => configured.has(permission));
    allowedWorkIds = intersectWorkScopes(grantedWorkIds, configuredWorkIds);
  }
  if (token.user_id) {
    await requireIntegrationMember(db, token, token.user_id, Boolean(token.member_only || token.grant_member_only));
  }
  return {
    kind: "integration",
    env,
    userId: token.user_id,
    integrationId: token.id,
    grantClientId: token.grant_id !== null ? token.client_id : null,
    requireUserPermissions,
    scopes: integrationScopesForPermissions(permissions),
    allowedCircleIds: [token.circle_id],
    allowedWorkIds,
    allowedPermissions: new Set(permissions),
  };
}

export async function purgeExpiredIntegrationAccess(db: D1Database): Promise<{
  authorizationCodesDeleted: number;
  tokensDeleted: number;
  refreshFamiliesDeleted: number;
}> {
  const current = now();
  const results = await db.batch([
    db.prepare(
      "DELETE FROM circle_integration_authorization_codes WHERE expires_at <= ? OR used_at IS NOT NULL",
    ).bind(current),
    db.prepare(
      "DELETE FROM circle_integration_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL",
    ).bind(current),
    db.prepare(
      `DELETE FROM circle_integration_refresh_families WHERE expires_at <= ? OR revoked_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM circle_integration_user_grants user_grant
         WHERE user_grant.id = circle_integration_refresh_families.grant_id AND user_grant.revoked_at IS NULL)`,
    ).bind(current),
  ]);
  const codes = results[0];
  const tokens = results[1];
  const families = results[2];
  if (!codes || !tokens || !families) throw new Error("Integration cleanup did not return all D1 results.");
  return {
    authorizationCodesDeleted: codes.meta.changes,
    tokensDeleted: tokens.meta.changes,
    refreshFamiliesDeleted: families.meta.changes,
  };
}
