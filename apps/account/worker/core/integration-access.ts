import { retryTransientD1Read } from "@service-arito/brand";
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
  last_used_at: number | null;
  external_integrations_enabled: number;
  monthly_api_mcp_request_limit: number | null;
};

type CredentialRow = CircleIntegrationAccessRow & {
  secret_hash: string;
};

type AccessTokenRow = CircleIntegrationAccessRow & {
  is_member: number;
  configured_permissions_json: string;
  configured_works_json: string;
  granted_permissions_json: string | null;
  granted_works_json: string | null;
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

const integrationColumns = `integration.id, integration.circle_id, circle.name AS circle_name,
            integration.name, integration.description, integration.mode, integration.member_only,
            integration.client_id, integration.redirect_uris_json,
            integration.privacy_policy_url, integration.terms_of_service_url, integration.status,
            integration.updated_at, integration.last_used_at,
            entitlement.external_integrations_enabled,
            entitlement.monthly_api_mcp_request_limit`;
const activeCircleJoins = `JOIN circles circle ON circle.id = integration.circle_id AND circle.status = 'active'
     JOIN circle_entitlements entitlement ON entitlement.circle_id = integration.circle_id`;

export async function verifyIntegrationClient(
  db: D1Database,
  clientId: string,
  clientSecret: string,
): Promise<CredentialRow> {
  const integration = await retryTransientD1Read(() => db.prepare(
    `SELECT ${integrationColumns}, credential.secret_hash
     FROM circle_integrations integration
     ${activeCircleJoins}
     JOIN circle_integration_credentials credential ON credential.integration_id = integration.id
     WHERE integration.client_id = ?`,
  ).bind(clientId).first<CredentialRow>());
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
  const integration = await retryTransientD1Read(() => db.prepare(
    `SELECT ${integrationColumns}
     FROM circle_integrations integration
     ${activeCircleJoins}
     WHERE integration.client_id = ?`,
  ).bind(clientId).first<CircleIntegrationAccessRow>());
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
  const member = await retryTransientD1Read(() => db.prepare(
    `SELECT 1 AS present
     FROM circle_members membership
     JOIN users user ON user.id = membership.user_id AND user.status = 'active'
     WHERE membership.circle_id = ? AND membership.user_id = ?`,
  ).bind(integration.circle_id, userId).first<{ present: number }>());
  if (!member) {
    throw new ApiError(403, "INTEGRATION_MEMBERS_ONLY", "この外部連携は同じサークルのメンバーだけが利用できます。");
  }
}

export async function permissionsForIntegration(
  db: D1Database,
  integrationId: string,
): Promise<Permission[]> {
  const rows = await retryTransientD1Read(() => db.prepare(
    "SELECT permission FROM circle_integration_permissions WHERE integration_id = ? ORDER BY permission",
  ).bind(integrationId).all<{ permission: Permission }>());
  return rows.results.map((row) => row.permission);
}

export async function worksForIntegration(
  db: D1Database,
  integrationId: string,
): Promise<string[] | null> {
  const rows = await retryTransientD1Read(() => db.prepare(
    "SELECT work_id FROM circle_integration_works WHERE integration_id = ? ORDER BY work_id",
  ).bind(integrationId).all<{ work_id: string }>());
  return rows.results.length > 0 ? rows.results.map((row) => row.work_id) : null;
}

export function integrationScopesForPermissions(permissions: readonly Permission[]): Set<AccountMcpScope> {
  const scopes = new Set<AccountMcpScope>();
  const writePermissions = new Set<Permission>([
    "circle.manage", "circle.delete", "member.invite", "member.manage", "permission.manage",
    "work.create", "work.update", "work.delete", "integration.manage",
  ]);
  if (permissions.some((permission) => writePermissions.has(permission))) scopes.add("circles.write");
  if (scopes.has("circles.write") || permissions.includes("circle.view") || permissions.includes("member.view") || permissions.includes("work.view")) {
    scopes.add("circles.read");
  }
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

const lastUsage = new Map<string, { observed: number | null; usedAt: number }>();

export async function touchCircleIntegrationLastUsed(
  db: D1Database,
  integrationId: string,
  lastUsedAt: number | null = null,
  throttleMs = 5 * 60 * 1000,
): Promise<void> {
  const current = now();
  const cached = lastUsage.get(integrationId);
  if (cached && current - cached.usedAt < throttleMs &&
    (lastUsedAt === null || lastUsedAt === cached.observed || lastUsedAt === cached.usedAt)) return;
  if (!cached && lastUsage.size >= 4096) lastUsage.clear();
  if (lastUsedAt !== null && current - lastUsedAt < throttleMs) {
    lastUsage.set(integrationId, { observed: lastUsedAt, usedAt: lastUsedAt });
    return;
  }
  const pending = { observed: lastUsedAt, usedAt: current };
  lastUsage.set(integrationId, pending);
  try {
    await db.prepare(
      `UPDATE circle_integrations SET last_used_at = ?
       WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`,
    ).bind(current, integrationId, current - throttleMs).run();
  } catch (error) {
    if (lastUsage.get(integrationId) === pending) lastUsage.delete(integrationId);
    throw error;
  }
}

export async function authenticateIntegrationAccessToken(
  env: Bindings,
  rawToken: string,
): Promise<Extract<AccountToolActor, { kind: "integration" }> & { mode: CircleIntegrationMode; lastUsedAt: number | null }> {
  const db = env.DB;
  const current = now();
  const hash = await sha256(rawToken);
  const token = await retryTransientD1Read(() => db.prepare(
    `SELECT ${integrationColumns},
            EXISTS (SELECT 1 FROM circle_members m
                    WHERE m.user_id = token.user_id AND m.circle_id = integration.circle_id) AS is_member,
            token.grant_id, token.user_id, token.expires_at AS token_expires_at,
            token.revoked_at AS token_revoked_at, user_grant.revoked_at AS grant_revoked_at,
            user_grant.member_only AS grant_member_only,
            user_grant.all_works AS grant_all_works,
            token_user.status AS user_status, token.refresh_family_id,
            refresh_family.expires_at AS refresh_family_expires_at,
            refresh_family.revoked_at AS refresh_family_revoked_at,
            COALESCE((SELECT json_group_array(permission) FROM (
              SELECT permission FROM circle_integration_permissions
              WHERE integration_id = token.integration_id ORDER BY permission
            )), '[]') AS configured_permissions_json,
            COALESCE((SELECT json_group_array(work_id) FROM (
              SELECT work_id FROM circle_integration_works
              WHERE integration_id = token.integration_id ORDER BY work_id
            )), '[]') AS configured_works_json,
            CASE WHEN token.grant_id IS NULL THEN NULL ELSE
              COALESCE((SELECT json_group_array(permission) FROM (
                SELECT permission FROM circle_integration_user_grant_permissions
                WHERE grant_id = token.grant_id ORDER BY permission
              )), '[]') END AS granted_permissions_json,
            CASE WHEN token.grant_id IS NULL OR user_grant.all_works = 1 THEN NULL ELSE
              COALESCE((SELECT json_group_array(work_id) FROM (
                SELECT work_id FROM circle_integration_user_grant_works
                WHERE grant_id = token.grant_id ORDER BY work_id
              )), '[]') END AS granted_works_json
     FROM circle_integration_tokens token
     JOIN circle_integrations integration ON integration.id = token.integration_id
     ${activeCircleJoins}
     LEFT JOIN circle_integration_user_grants user_grant ON user_grant.id = token.grant_id
       AND user_grant.integration_id = token.integration_id AND user_grant.user_id = token.user_id
     LEFT JOIN users token_user ON token_user.id = token.user_id
     LEFT JOIN circle_integration_refresh_families refresh_family ON refresh_family.id = token.refresh_family_id
     WHERE token.token_hash = ?`,
  ).bind(hash).first<AccessTokenRow>());
  if (!token || token.token_revoked_at !== null || token.token_expires_at <= current
    || (token.grant_id !== null && token.grant_revoked_at !== null)
    || (token.grant_id !== null && (token.grant_member_only === null || token.grant_all_works === null))
    || (token.user_id !== null && token.user_status !== "active")
    || (token.refresh_family_id !== null && (token.refresh_family_expires_at === null
      || token.refresh_family_expires_at <= current || token.refresh_family_revoked_at !== null))) {
    throw new ApiError(401, "INVALID_ACCESS_TOKEN", "アクセストークンを確認してください。");
  }
  assertAvailable(token);
  if (token.user_id && (token.member_only || token.grant_member_only) && !token.is_member) {
    throw new ApiError(403, "INTEGRATION_MEMBERS_ONLY", "この外部連携は同じサークルのメンバーだけが利用できます。");
  }
  const configuredPermissions = new Set<Permission>(JSON.parse(token.configured_permissions_json));
  const works: string[] = JSON.parse(token.configured_works_json);
  const configuredWorkIds = works.length ? works : null;
  const permissions = token.grant_id === null
    ? [...configuredPermissions]
    : (JSON.parse(token.granted_permissions_json!) as Permission[]).filter(value => configuredPermissions.has(value));
  let allowedWorkIds = configuredWorkIds;
  if (token.grant_id !== null && !token.grant_all_works) {
    const grantedWorkIds: string[] = JSON.parse(token.granted_works_json!);
    const configuredIds = new Set(configuredWorkIds);
    allowedWorkIds = configuredWorkIds === null ? grantedWorkIds : grantedWorkIds.filter(id => configuredIds.has(id));
  }
  return {
    kind: "integration",
    env,
    userId: token.user_id,
    integrationId: token.id,
    lastUsedAt: token.last_used_at,
    verifiedActiveUser: token.user_id !== null,
    verifiedExternalEntitlementCircleId: token.circle_id,
    mode: token.mode,
    grantClientId: token.grant_id !== null ? token.client_id : null,
    requireUserPermissions: token.user_id !== null,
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
