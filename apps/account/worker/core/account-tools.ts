import { renamePasskey, setAccountAvatar, updateAccountProfile } from "./account-operations";
import { requestCircleDeletion, setCircleIcon, updateCircle } from "./circle-management";
import { decodeImage, imageSchema } from "./media";
import { createWork, deleteWork, setWorkIcon, updateWork } from "./works";
import { leaveCircle, listCircleMembers, removeCircleMember, revokeCircleInvitation, updateCircleMember, type MemberUpdateInput } from "./circle-members";
import { createPermissionGroup, deletePermissionGroup, permissionGroupFieldsSchema, updatePermissionGroup, type PermissionGroupInput } from "./permission-groups";
import type { CircleOperationContext } from "./circle-operations";
import { createManagedIntegration, deleteManagedIntegration, integrationConfigurationFields, integrationGuideBase,
  listManagedIntegrations, managedIntegrationSchema, rotateManagedIntegrationSecret, setManagedIntegrationStatus,
  updateManagedIntegration, type ManagedIntegrationInput, type ManagedIntegrationUpdateInput } from "./circle-integrations";
import { revokeOwnedSession } from "./session-revocation";
import { accountDeletionBlockers, revokeAllUserAccess } from "./deletion";
import { requireActiveUser } from "./auth";
import { z } from "zod";
import type { AccountToolName, ToolUsageScope } from "../../shared/account-tools";
import type { AccountMcpScope } from "../../shared/mcp-scopes";
import { versionedMediaUrl } from "../../shared/media";
import type { Bindings, CircleRole } from "../types";
import { audit } from "./db";
import { now } from "./crypto";
import { ApiError } from "./http";
import { circleApiMcpUsage } from "./api-mcp-usage";
import { createCircle } from "./circle-creation";
import { createCircleInvitations } from "./invitations";
import { listIntegrationGrants, revokeIntegrationGrant, type IntegrationGrantSource } from "./oauth-grants";
import {
  assertAssignablePermissions,
  assertAssignableRole,
  invitationPermissionGroupPermissions,
  permissionsForUser,
  requirePermissionForUser,
  type Permission,
} from "./permissions";
import {
  workLanguageSettingsSchema,
  workLanguagesFromRow,
} from "./work-languages";
import { setWorkLanguageSettings, syncCreatedWorkLanguages } from "./work-language-sync";


type AccountToolActorBase = {
  env: Bindings;
  scopes: ReadonlySet<AccountMcpScope>;
  allowedCircleIds: readonly string[] | null;
  allowedWorkIds: readonly string[] | null;
  requireExternalIntegrationsEnabled?: boolean;
};

export type AccountToolActor = AccountToolActorBase & ({
  kind: "user";
  userId: string;
} | {
  kind: "integration";
  userId: string | null;
  integrationId: string;
  grantClientId: string | null;
  allowedPermissions: ReadonlySet<Permission>;
  requireUserPermissions: boolean;
});

const circleIdSchema = z.object({ circleId: z.uuid().describe("対象サークルのID") }).strict();
const domainSchema = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u);
export const ACCOUNT_TOOL_INPUT_SCHEMAS = {
  get_account: z.object({}).strict(),
  update_account: z.object({
    displayName: z.string().trim().min(1).max(80).optional(),
    theme: z.enum(["system", "light", "dark"]).optional(),
    developerMode: z.boolean().optional(),
  }).strict().refine((value) => value.displayName !== undefined || value.theme !== undefined || value.developerMode !== undefined),
  set_account_avatar: imageSchema,
  get_account_security: z.object({}).strict(),
  get_account_profile_action_url: z.object({ action: z.enum(["email_change", "account_delete"]) }).strict(),
  get_account_security_action_url: z.object({
    action: z.enum([
      "add_passkey", "manage_passkeys", "manage_identities",
      "link_google", "link_discord", "link_github",
    ]),
  }).strict(),
  rename_passkey: z.object({
    credentialId: z.string().min(1).max(1_024),
    name: z.string().trim().min(1).max(80),
  }).strict(),
  revoke_session: z.object({ sessionId: z.uuid() }).strict(),
  revoke_all_sessions: z.object({}).strict(),
  revoke_all_access: z.object({}).strict(),
  get_account_deletion_impact: z.object({}).strict(),
  list_account_integrations: z.object({
    cursor: z.string().min(1).max(2_000).optional(),
  }).strict(),
  revoke_account_integration: z.object({
    source: z.enum(["remote_mcp", "circle_integration"]),
    grantId: z.string().min(1).max(500),
  }).strict(),
  list_circles: z.object({}).strict(),
  create_circle: z.object({
    name: z.string().trim().min(1).max(100),
    allowedEmailDomains: z.array(domainSchema).max(20).default([]),
  }).strict(),
  get_circle: circleIdSchema,
  list_circle_members: circleIdSchema,
  list_circle_permission_groups: circleIdSchema,
  list_circle_invitations: circleIdSchema,
  list_circle_works: circleIdSchema,
  get_work: z.object({ circleId: z.uuid(), workId: z.uuid() }).strict(),
  update_circle: z.object({
    circleId: z.uuid().describe("対象サークルのID"),
    name: z.string().trim().min(1).max(100).optional().describe("新しいサークル名"),
    allowedEmailDomains: z.array(domainSchema).max(20).optional().describe("参加を許可するメールドメイン。空配列は制限なし"),
  }).strict().refine((value) => value.name !== undefined || value.allowedEmailDomains !== undefined),
  set_circle_icon: z.object({ circleId: z.uuid(), ...imageSchema.shape }).strict(),
  leave_circle: circleIdSchema,
  update_circle_member: z.object({
    circleId: z.uuid(),
    userId: z.uuid(),
    role: z.enum(["owner", "admin", "member"]).optional(),
    permissionGroupIds: z.array(z.uuid()).max(30).optional(),
  }).strict().refine((value) => value.role !== undefined || value.permissionGroupIds !== undefined),
  remove_circle_member: z.object({ circleId: z.uuid(), userId: z.uuid() }).strict(),
  create_circle_permission_group: z.object({ circleId: z.uuid(), ...permissionGroupFieldsSchema.shape }).strict(),
  update_circle_permission_group: z.object({
    circleId: z.uuid(),
    groupId: z.uuid(),
    ...permissionGroupFieldsSchema.shape,
  }).strict(),
  delete_circle_permission_group: z.object({ circleId: z.uuid(), groupId: z.uuid() }).strict(),
  create_circle_invitation: z.object({
    circleId: z.uuid().describe("対象サークルのID"),
    targetEmail: z.email().max(254).optional().describe("招待先メールアドレス"),
    role: z.enum(["admin", "member"]).default("member").describe("参加後の役割"),
    permissionGroupId: z.uuid().optional().describe("追加で割り当てる権限グループID"),
    expiresInHours: z.number().int().min(1).max(24 * 30).nullable().default(24 * 7).describe("有効時間。nullは無期限"),
    maxUses: z.number().int().min(1).max(100).nullable().default(1).describe("利用可能回数。nullは無制限"),
  }).strict(),
  create_circle_invitations: z.object({
    circleId: z.uuid().describe("対象サークルのID"),
    targetEmails: z.array(z.email().max(254)).min(1).max(100).describe("招待メールの送信先。重複するアドレスは1件にまとめます。"),
    role: z.enum(["admin", "member"]).default("member").describe("参加後の役割"),
    permissionGroupId: z.uuid().optional().describe("追加で割り当てる権限グループID"),
    expiresInHours: z.number().int().min(1).max(24 * 30).nullable().default(24 * 7).describe("有効時間。nullは無期限"),
    maxUses: z.number().int().min(1).max(100).nullable().default(1).describe("招待ごとの利用可能回数。nullは無制限"),
  }).strict(),
  revoke_circle_invitation: z.object({ circleId: z.uuid().describe("対象サークルのID"), invitationId: z.uuid().describe("無効化する招待ID") }).strict(),
  create_work: z.object({ circleId: z.uuid().describe("対象サークルのID"), name: z.string().trim().min(1).max(100).describe("作品名") }).strict(),
  update_work: z.object({
    circleId: z.uuid().describe("対象サークルのID"),
    workId: z.uuid().describe("対象作品のID"),
    name: z.string().trim().min(1).max(100).describe("新しい作品名"),
  }).strict(),
  set_work_languages: z.object({
    circleId: z.uuid().describe("対象サークルのID"),
    workId: z.uuid().describe("対象作品のID"),
    primaryLocale: workLanguageSettingsSchema.shape.primaryLocale.describe("基準にするBCP 47形式の言語コード"),
    locales: workLanguageSettingsSchema.shape.locales.describe("作品で使用する言語コード。配列の順序を表示順として使用します"),
  }).strict().superRefine((value, context) => {
    const parsed = workLanguageSettingsSchema.safeParse({
      primaryLocale: value.primaryLocale,
      locales: value.locales,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    }
  }),
  set_work_icon: z.object({ circleId: z.uuid(), workId: z.uuid(), ...imageSchema.shape }).strict(),
  delete_work: z.object({ circleId: z.uuid().describe("対象サークルのID"), workId: z.uuid().describe("削除する作品のID") }).strict(),
  delete_circle: circleIdSchema,
  get_circle_api_mcp_usage: circleIdSchema,
  list_circle_integrations: circleIdSchema,
  create_circle_integration: z.object({ circleId: z.uuid(), ...managedIntegrationSchema.shape }).strict()
    .superRefine((value, context) => {
      const { circleId: _circleId, ...configuration } = value;
      const result = managedIntegrationSchema.safeParse(configuration);
      if (!result.success) {
        for (const issue of result.error.issues) {
          context.addIssue({ code: "custom", path: issue.path, message: issue.message });
        }
      }
    }),
  update_circle_integration: z.object({
    circleId: z.uuid(),
    integrationId: z.uuid(),
    ...integrationConfigurationFields,
  }).strict(),
  set_circle_integration_status: z.object({
    circleId: z.uuid(),
    integrationId: z.uuid(),
    status: z.enum(["active", "disabled"]),
  }).strict(),
  delete_circle_integration: z.object({ circleId: z.uuid(), integrationId: z.uuid() }).strict(),
  rotate_circle_integration_secret: z.object({ circleId: z.uuid(), integrationId: z.uuid() }).strict(),
  get_circle_integration_guide: z.object({ circleId: z.uuid(), integrationId: z.uuid() }).strict(),
} satisfies Record<AccountToolName, z.ZodType>;

export const ACCOUNT_TOOL_SCOPES = {
  get_account: "account.read",
  update_account: "account.write",
  set_account_avatar: "account.write",
  get_account_security: "security.read",
  get_account_profile_action_url: "account.write",
  get_account_security_action_url: "security.write",
  rename_passkey: "security.write",
  revoke_session: "security.write",
  revoke_all_sessions: "security.write",
  revoke_all_access: "security.write",
  get_account_deletion_impact: "account.read",
  list_account_integrations: "account.read",
  revoke_account_integration: "account.write",
  list_circles: "circles.read",
  create_circle: "account.write",
  get_circle: "circles.read",
  list_circle_members: "circles.read",
  list_circle_permission_groups: "circles.read",
  list_circle_invitations: "circles.read",
  list_circle_works: "circles.read",
  get_work: "circles.read",
  update_circle: "circles.write",
  set_circle_icon: "circles.write",
  leave_circle: "circles.write",
  update_circle_member: "circles.write",
  remove_circle_member: "circles.write",
  create_circle_permission_group: "circles.write",
  update_circle_permission_group: "circles.write",
  delete_circle_permission_group: "circles.write",
  create_circle_invitation: "circles.write",
  create_circle_invitations: "circles.write",
  revoke_circle_invitation: "circles.write",
  create_work: "circles.write",
  update_work: "circles.write",
  set_work_languages: "circles.write",
  set_work_icon: "circles.write",
  delete_work: "circles.write",
  delete_circle: "circles.write",
  get_circle_api_mcp_usage: "integrations.read",
  list_circle_integrations: "integrations.read",
  create_circle_integration: "integrations.write",
  update_circle_integration: "integrations.write",
  set_circle_integration_status: "integrations.write",
  delete_circle_integration: "integrations.write",
  rotate_circle_integration_secret: "integrations.write",
  get_circle_integration_guide: "integrations.read",
} satisfies Record<AccountToolName, AccountMcpScope>;

export function requiredScopeForTool(name: AccountToolName): AccountMcpScope {
  return ACCOUNT_TOOL_SCOPES[name];
}

export function accountToolUsageScope(name: AccountToolName): ToolUsageScope {
  return "circleId" in ACCOUNT_TOOL_INPUT_SCHEMAS[name].shape ? "circle" : "account";
}

function requireScope(actor: AccountToolActor, name: AccountToolName): void {
  const required = requiredScopeForTool(name);
  if (!actor.scopes.has(required)) {
    throw new ApiError(403, "OAUTH_SCOPE_REQUIRED", "この連携には必要な許可がありません。", { scope: required });
  }
}

function requireAllowedCircle(actor: AccountToolActor, circleId: string): void {
  if (actor.allowedCircleIds !== null && !actor.allowedCircleIds.includes(circleId)) {
    throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", { circleId });
  }
}

function requireAllowedWork(actor: AccountToolActor, workId: string): void {
  if (actor.allowedWorkIds !== null && !actor.allowedWorkIds.includes(workId)) {
    throw new ApiError(403, "WORK_NOT_GRANTED", "この連携には対象作品が許可されていません。", { workId });
  }
}

function requireCircleWideScope(actor: AccountToolActor): void {
  if (actor.allowedWorkIds !== null) {
    throw new ApiError(403, "WORK_SCOPE_RESTRICTED", "対象作品が制限された連携ではサークル全体の操作を実行できません。");
  }
}

async function requireExternalIntegrationEntitlement(actor: AccountToolActor, circleId: string): Promise<void> {
  if (actor.kind !== "integration" && !actor.requireExternalIntegrationsEnabled) return;
  const row = await actor.env.DB.prepare(
    "SELECT external_integrations_enabled FROM circle_entitlements WHERE circle_id = ?",
  ).bind(circleId).first<{ external_integrations_enabled: number }>();
  if (!row) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (!row.external_integrations_enabled) {
    throw new ApiError(403, "INTEGRATION_PLAN_UNAVAILABLE", "このサークルでは外部連携を利用できません。");
  }
}

async function authorizeCircle(actor: AccountToolActor, circleId: string, permission: Permission) {
  requireAllowedCircle(actor, circleId);
  if (actor.kind === "integration") {
    if (!actor.allowedPermissions.has(permission)) {
      throw new ApiError(403, "INTEGRATION_PERMISSION_REQUIRED", "この連携には必要な操作が許可されていません。", {
        permission,
      });
    }
    if (actor.requireUserPermissions && actor.userId) {
      const userAuthorization = await requirePermissionForUser(actor.env.DB, actor.userId, circleId, permission);
      return {
        role: null,
        permissions: new Set(
          [...actor.allowedPermissions].filter((allowed) => userAuthorization.permissions.has(allowed)),
        ),
      };
    }
    return { role: null, permissions: new Set(actor.allowedPermissions) };
  }
  return requirePermissionForUser(actor.env.DB, actor.userId, circleId, permission);
}

function circleOperationContext(actor: AccountToolActor, circleId: string, userId = actor.userId): CircleOperationContext {
  return { circleId, actor: { userId, auditMetadata: auditSource(actor), allowedWorkIds: actor.allowedWorkIds } };
}

function auditSource(actor: AccountToolActor): Record<string, unknown> {
  return actor.kind === "integration"
    ? { source: "circle_integration", integrationId: actor.integrationId }
    : { source: "mcp" };
}

function requireDirectUser(actor: AccountToolActor): string {
  if (actor.kind !== "user") {
    throw new ApiError(403, "USER_ACCOUNT_REQUIRED", "この操作は本人が許可したaccount.arito MCPから実行してください。");
  }
  return actor.userId;
}

async function accountableUserId(actor: AccountToolActor): Promise<string> {
  if (actor.userId) return actor.userId;
  if (actor.kind === "integration") {
    const integration = await actor.env.DB.prepare(
      "SELECT created_by FROM circle_integrations WHERE id = ?",
    ).bind(actor.integrationId).first<{ created_by: string | null }>();
    if (integration && integration.created_by !== null) return integration.created_by;
  }
  throw new ApiError(403, "USER_ACCOUNT_REQUIRED", "この操作には実行者となるアカウントが必要です。");
}

function absoluteAppUrl(env: Bindings, path: string): string {
  return new URL(path, env.APP_ORIGIN).toString();
}



function parseToolInput(name: AccountToolName, input: unknown): Record<string, unknown> {
  const result = ACCOUNT_TOOL_INPUT_SCHEMAS[name].safeParse(input);
  if (!result.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", {
      fields: result.error.flatten().fieldErrors,
    });
  }
  return result.data as Record<string, unknown>;
}

export async function executeAccountTool(
  actor: AccountToolActor,
  name: AccountToolName,
  rawInput: unknown,
): Promise<unknown> {
  if (actor.userId !== null) await requireActiveUser(actor.env.DB, actor.userId);
  requireScope(actor, name);
  const input = parseToolInput(name, rawInput);

  if (name === "get_account") {
    if (actor.userId === null) {
      throw new ApiError(403, "ACCOUNT_SCOPE_UNAVAILABLE", "この連携ではアカウント情報を利用できません。");
    }
    if (actor.kind === "integration") {
      const user = await actor.env.DB.prepare(
        "SELECT id FROM users WHERE id = ? AND status = 'active'",
      ).bind(actor.userId).first<{ id: string }>();
      if (!user) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
      return { id: user.id };
    }
    const user = await actor.env.DB.prepare(
      "SELECT id, email, display_name, theme, developer_mode, avatar_key, created_at, updated_at FROM users WHERE id = ? AND status = 'active'",
    ).bind(actor.userId).first<{
      id: string; email: string; display_name: string; theme: string; developer_mode: number; avatar_key: string | null;
      created_at: number; updated_at: number;
    }>();
    if (!user) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
    return {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      theme: user.theme,
      developerMode: Boolean(user.developer_mode),
      avatarUrl: user.avatar_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl("/api/v1/account/me/avatar", user.updated_at))
        : null,
      createdAt: user.created_at,
    };
  }

  if (name === "update_account") {
    const userId = requireDirectUser(actor);
    return updateAccountProfile(actor.env, { userId, auditMetadata: auditSource(actor) }, input as { displayName?: string; theme?: "system" | "light" | "dark"; developerMode?: boolean });
  }

  if (name === "set_account_avatar") {
    const userId = requireDirectUser(actor);
    const current = await actor.env.DB.prepare(
      "SELECT avatar_key FROM users WHERE id = ? AND status = 'active'",
    ).bind(userId).first<{ avatar_key: string | null }>();
    if (!current) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
    const result = await setAccountAvatar(actor.env, { userId, auditMetadata: auditSource(actor) }, decodeImage(input), current.avatar_key);
    return { avatarUrl: absoluteAppUrl(actor.env, result.avatarUrl) };
  }

  if (name === "get_account_security") {
    const userId = requireDirectUser(actor);
    const [identities, passkeys, sessions] = await Promise.all([
      actor.env.DB.prepare(
        `SELECT id, provider, provider_email, created_at, last_used_at
         FROM external_identities WHERE user_id = ? ORDER BY provider`,
      ).bind(userId).all<{
        id: string; provider: "google" | "discord" | "github"; provider_email: string | null;
        created_at: number; last_used_at: number;
      }>(),
      actor.env.DB.prepare(
        `SELECT credential_id, name, device_type, backed_up, created_at, last_used_at
         FROM passkeys WHERE user_id = ? ORDER BY created_at`,
      ).bind(userId).all<{
        credential_id: string; name: string; device_type: "singleDevice" | "multiDevice";
        backed_up: number; created_at: number; last_used_at: number | null;
      }>(),
      actor.env.DB.prepare(
        `SELECT id, device_name, user_agent, country, created_at, last_used_at, expires_at
         FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY last_used_at DESC`,
      ).bind(userId, now()).all<{
        id: string; device_name: string; user_agent: string; country: string | null;
        created_at: number; last_used_at: number; expires_at: number;
      }>(),
    ]);
    return {
      identities: identities.results.map((identity) => ({
        id: identity.id,
        provider: identity.provider,
        email: identity.provider_email,
        createdAt: identity.created_at,
        lastUsedAt: identity.last_used_at,
      })),
      passkeys: passkeys.results.map((passkey) => ({
        id: passkey.credential_id,
        name: passkey.name,
        deviceType: passkey.device_type,
        backedUp: Boolean(passkey.backed_up),
        createdAt: passkey.created_at,
        lastUsedAt: passkey.last_used_at,
      })),
      sessions: sessions.results.map((session) => ({
        id: session.id,
        deviceName: session.device_name,
        userAgent: session.user_agent,
        country: session.country,
        createdAt: session.created_at,
        lastUsedAt: session.last_used_at,
        expiresAt: session.expires_at,
      })),
    };
  }

  if (name === "get_account_profile_action_url") {
    requireDirectUser(actor);
    return {
      action: input.action,
      url: absoluteAppUrl(actor.env, `/app/account/profile?action=${encodeURIComponent(String(input.action))}`),
      requiresBrowser: true,
    };
  }

  if (name === "get_account_security_action_url") {
    requireDirectUser(actor);
    const action = String(input.action);
    return {
      action,
      url: absoluteAppUrl(actor.env, `/app/account/security?action=${encodeURIComponent(action)}`),
      requiresBrowser: true,
    };
  }

  if (name === "rename_passkey") {
    const userId = requireDirectUser(actor);
    return renamePasskey(actor.env, userId, input as { credentialId: string; name: string });
  }

  if (name === "revoke_session") {
    const userId = requireDirectUser(actor);
    const sessionId = ACCOUNT_TOOL_INPUT_SCHEMAS.revoke_session.parse(input).sessionId;
    const result = await revokeOwnedSession(actor.env.DB, userId, sessionId);
    await audit(actor.env.DB, {
      actorUserId: userId,
      action: "account.session.revoked",
      targetType: "session",
      targetId: sessionId,
      metadata: auditSource(actor),
    });
    return result;
  }

  if (name === "revoke_all_access") {
    const userId = requireDirectUser(actor);
    const result = await revokeAllUserAccess(actor.env, userId);
    await audit(actor.env.DB, {
      actorUserId: userId,
      action: "account.access.revoked_all",
      targetType: "user",
      targetId: userId,
      metadata: { ...auditSource(actor), sessionCount: result.count },
    });
    return result;
  }

  if (name === "revoke_all_sessions") {
    const userId = requireDirectUser(actor);
    const result = await actor.env.DB.prepare(
      "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
    ).bind(now(), userId).run();
    await audit(actor.env.DB, {
      actorUserId: userId,
      action: "account.sessions.revoked_all",
      targetType: "user",
      targetId: userId,
      metadata: { ...auditSource(actor), count: result.meta.changes },
    });
    return { revoked: true, count: result.meta.changes };
  }

  if (name === "get_account_deletion_impact") {
    const userId = requireDirectUser(actor);
    const blockers = await accountDeletionBlockers(actor.env.DB, userId);
    return { blockers };
  }

  if (name === "list_account_integrations") {
    const userId = requireDirectUser(actor);
    const page = await listIntegrationGrants(actor.env, userId, input.cursor === undefined ? null : String(input.cursor));
    return { integrations: page.grants, nextCursor: page.nextCursor };
  }

  if (name === "revoke_account_integration") {
    const userId = requireDirectUser(actor);
    const grantId = String(input.grantId);
    await revokeIntegrationGrant(actor.env, userId, input.source as IntegrationGrantSource, grantId);
    await audit(actor.env.DB, {
      actorUserId: userId,
      action: "integration.revoked",
      targetType: input.source === "remote_mcp" ? "oauth_grant" : "circle_integration_grant",
      targetId: grantId,
      metadata: auditSource(actor),
    });
    return { revoked: true };
  }

  if (name === "create_circle") {
    const userId = requireDirectUser(actor);
    const circleId = await createCircle(actor.env.DB, userId, {
      name: String(input.name),
      allowedEmailDomains: input.allowedEmailDomains as string[],
    });
    await audit(actor.env.DB, {
      actorUserId: userId,
      circleId,
      action: "circle.created",
      targetType: "circle",
      targetId: circleId,
      metadata: auditSource(actor),
    });
    return { id: circleId, name: input.name };
  }

  if (name === "list_circles") {
    const allowed = actor.allowedCircleIds;
    if (allowed !== null && allowed.length === 0) return [];
    const whereAllowed = allowed === null ? "" : " AND c.id IN (SELECT value FROM json_each(?))";
    const entitlementJoin = (actor.kind === "integration" || actor.requireExternalIntegrationsEnabled)
      ? " JOIN circle_entitlements ce ON ce.circle_id = c.id AND ce.external_integrations_enabled = 1"
      : "";
    const allowedValues = allowed === null ? [] : [JSON.stringify(allowed)];
    const rows = actor.kind === "integration"
      ? await actor.env.DB.prepare(
        `SELECT c.id, c.name, c.created_at, NULL AS role, NULL AS joined_at
         FROM circles c${entitlementJoin} WHERE c.status = 'active'${whereAllowed}
         ORDER BY c.name COLLATE NOCASE`,
      ).bind(...allowedValues).all<{
        id: string; name: string; created_at: number;
        role: CircleRole | null; joined_at: number | null;
      }>()
      : await actor.env.DB.prepare(
        `SELECT c.id, c.name, c.created_at, m.role, m.joined_at
         FROM circles c JOIN circle_members m ON m.circle_id = c.id${entitlementJoin}
         WHERE m.user_id = ? AND c.status = 'active'${whereAllowed}
         ORDER BY c.name COLLATE NOCASE`,
      ).bind(actor.userId, ...allowedValues).all<{
        id: string; name: string; created_at: number;
        role: CircleRole | null; joined_at: number | null;
      }>();
    return rows.results.map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role,
      joinedAt: row.joined_at,
      createdAt: row.created_at,
    }));
  }

  const circleId = String(input.circleId);
  await requireExternalIntegrationEntitlement(actor, circleId);

  if (name === "get_circle") {
    requireAllowedCircle(actor, circleId);
    const authorization = actor.kind === "integration"
      ? await authorizeCircle(actor, circleId, "circle.view")
      : await permissionsForUser(actor.env.DB, actor.userId, circleId);
    const [circle, domains] = await Promise.all([
      actor.env.DB.prepare(
        `SELECT id, name, icon_key, created_at, updated_at
         FROM circles WHERE id = ? AND status = 'active'`,
      ).bind(circleId).first<{
        id: string; name: string; icon_key: string | null; created_at: number; updated_at: number;
      }>(),
      actor.env.DB.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ? ORDER BY domain")
        .bind(circleId).all<{ domain: string }>(),
    ]);
    if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
    let currentMembership: {
      userId: string; role: CircleRole; permissions: Permission[]; permissionGroupIds: string[];
    } | null = null;
    if (actor.userId !== null) {
      const membership = await actor.env.DB.prepare(
        "SELECT 1 AS present FROM circle_members WHERE circle_id = ? AND user_id = ?",
      ).bind(circleId, actor.userId).first<{ present: number }>();
      if (membership) {
        const [ownAuthorization, groups] = await Promise.all([
          permissionsForUser(actor.env.DB, actor.userId, circleId),
          actor.env.DB.prepare(
            "SELECT group_id FROM member_permission_groups WHERE circle_id = ? AND user_id = ? ORDER BY group_id",
          ).bind(circleId, actor.userId).all<{ group_id: string }>(),
        ]);
        currentMembership = {
          userId: actor.userId, role: ownAuthorization.role, permissions: [...ownAuthorization.permissions],
          permissionGroupIds: groups.results.map((group) => group.group_id),
        };
      }
    }
    return {
      id: circle.id,
      name: circle.name,
      iconUrl: circle.icon_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl(`/api/v1/circles/${circle.id}/icon`, circle.updated_at))
        : null,
      role: authorization.role,
      permissions: [...authorization.permissions],
      currentMembership,
      allowedEmailDomains: domains.results.map((row) => row.domain),
      createdAt: circle.created_at,
      updatedAt: circle.updated_at,
    };
  }

  if (name === "list_circle_members") {
    const authorization = await authorizeCircle(actor, circleId, "member.view");
    requireCircleWideScope(actor);
    const members = await listCircleMembers(actor.env, { ...circleOperationContext(actor, circleId), authorization });
    return members.map(member => ({ ...member, avatarUrl: member.avatarUrl ? absoluteAppUrl(actor.env, member.avatarUrl) : null }));
  }

  if (name === "list_circle_permission_groups") {
    await authorizeCircle(actor, circleId, "member.view");
    requireCircleWideScope(actor);
    const rows = await actor.env.DB.prepare(
      `SELECT g.id, g.name, g.description, g.is_default, g.is_system, g.created_at, g.updated_at, p.permission
       FROM permission_groups g
       LEFT JOIN permission_group_permissions p ON p.group_id = g.id
       WHERE g.circle_id = ? ORDER BY g.is_system DESC, g.name COLLATE NOCASE`,
    ).bind(circleId).all<{
      id: string; name: string; description: string; is_default: number; is_system: number;
      created_at: number; updated_at: number; permission: Permission | null;
    }>();
    const groups = new Map<string, {
      id: string; name: string; description: string; default: boolean; system: boolean;
      createdAt: number; updatedAt: number; permissions: Permission[];
    }>();
    for (const row of rows.results) {
      const group = groups.get(row.id) ?? {
        id: row.id,
        name: row.name,
        description: row.description,
        default: Boolean(row.is_default),
        system: Boolean(row.is_system),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        permissions: [],
      };
      if (row.permission) group.permissions.push(row.permission);
      groups.set(row.id, group);
    }
    return [...groups.values()];
  }

  if (name === "list_circle_invitations") {
    await authorizeCircle(actor, circleId, "member.invite");
    requireCircleWideScope(actor);
    const rows = await actor.env.DB.prepare(
      `SELECT i.id, i.target_email, i.role, i.permission_group_id, i.max_uses, i.use_count,
              i.expires_at, i.revoked_at, i.created_at, i.email_delivery_status,
              u.display_name AS inviter_name
       FROM invitations i JOIN users u ON u.id = i.created_by
       WHERE i.circle_id = ? ORDER BY i.created_at DESC`,
    ).bind(circleId).all<{
      id: string; target_email: string | null; role: "admin" | "member"; permission_group_id: string | null;
      max_uses: number | null; use_count: number; expires_at: number | null; revoked_at: number | null;
      created_at: number; email_delivery_status: "queued" | "sending" | "retrying" | "sent" | "failed" | null;
      inviter_name: string;
    }>();
    return rows.results.map((row) => ({
      id: row.id,
      targetEmail: row.target_email,
      role: row.role,
      permissionGroupId: row.permission_group_id,
      maxUses: row.max_uses,
      useCount: row.use_count,
      expiresAt: row.expires_at,
      revoked: row.revoked_at !== null,
      createdAt: row.created_at,
      inviterName: row.inviter_name,
      emailDeliveryStatus: row.email_delivery_status,
    }));
  }

  if (name === "list_circle_works") {
    await authorizeCircle(actor, circleId, "work.view");
    const allowedWorks = actor.allowedWorkIds;
    if (allowedWorks !== null && allowedWorks.length === 0) return [];
    const whereAllowed = allowedWorks === null ? "" : " AND id IN (SELECT value FROM json_each(?))";
    const rows = await actor.env.DB.prepare(
      `SELECT id, name, icon_key, primary_locale, enabled_locales_json, created_at, updated_at FROM works
       WHERE circle_id = ? AND status = 'active'${whereAllowed} ORDER BY name COLLATE NOCASE`,
    ).bind(circleId, ...(allowedWorks === null ? [] : [JSON.stringify(allowedWorks)])).all<{
      id: string; name: string; icon_key: string | null;
      primary_locale: string | null; enabled_locales_json: string | null;
      created_at: number; updated_at: number;
    }>();
    return rows.results.map((row) => ({
      id: row.id,
      name: row.name,
      iconUrl: row.icon_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl(`/api/v1/circles/${circleId}/works/${row.id}/icon`, row.updated_at))
        : null,
      languageSettings: workLanguagesFromRow(row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  if (name === "get_work") {
    await authorizeCircle(actor, circleId, "work.view");
    const workId = String(input.workId);
    requireAllowedWork(actor, workId);
    const work = await actor.env.DB.prepare(
      `SELECT id, name, icon_key, primary_locale, enabled_locales_json, created_at, updated_at
       FROM works WHERE id = ? AND circle_id = ? AND status = 'active'`,
    ).bind(workId, circleId).first<{
      id: string; name: string; icon_key: string | null;
      primary_locale: string | null; enabled_locales_json: string | null;
      created_at: number; updated_at: number;
    }>();
    if (!work) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
    return {
      id: work.id,
      name: work.name,
      iconUrl: work.icon_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl(`/api/v1/circles/${circleId}/works/${work.id}/icon`, work.updated_at))
        : null,
      languageSettings: workLanguagesFromRow(work),
      createdAt: work.created_at,
      updatedAt: work.updated_at,
    };
  }

  if (name === "update_circle") {
    await authorizeCircle(actor, circleId, "circle.manage");
    requireCircleWideScope(actor);
    return updateCircle(actor.env, circleOperationContext(actor, circleId), input as { name?: string; allowedEmailDomains?: string[] });
  }

  if (name === "set_circle_icon") {
    await authorizeCircle(actor, circleId, "circle.manage");
    requireCircleWideScope(actor);
    const result = await setCircleIcon(actor.env, circleOperationContext(actor, circleId), () => decodeImage(input));
    return { iconUrl: absoluteAppUrl(actor.env, result.iconUrl) };
  }

  if (name === "leave_circle") {
    const userId = requireDirectUser(actor);
    requireAllowedCircle(actor, circleId);
    const context = circleOperationContext(actor, circleId);
    return leaveCircle(actor.env, { ...context, actor: { ...context.actor, userId } });
  }

  if (name === "update_circle_member") {
    const authorization = await authorizeCircle(actor, circleId, "member.manage");
    requireCircleWideScope(actor);
    return updateCircleMember(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as MemberUpdateInput);
  }

  if (name === "remove_circle_member") {
    const authorization = await authorizeCircle(actor, circleId, "member.manage");
    requireCircleWideScope(actor);
    if (input.userId === actor.userId) throw new ApiError(409, "USE_LEAVE_TOOL", "自分が退出する場合はleave_circleを使用してください。");
    return removeCircleMember(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as { userId: string });
  }

  if (name === "create_circle_permission_group" || name === "update_circle_permission_group") {
    const authorization = await authorizeCircle(actor, circleId, "permission.manage");
    requireCircleWideScope(actor);
    const context = { ...circleOperationContext(actor, circleId), authorization };
    return name === "create_circle_permission_group"
      ? createPermissionGroup(actor.env, context, input as PermissionGroupInput)
      : updatePermissionGroup(actor.env, context, input as PermissionGroupInput & { groupId: string });
  }

  if (name === "delete_circle_permission_group") {
    await authorizeCircle(actor, circleId, "permission.manage");
    requireCircleWideScope(actor);
    return deletePermissionGroup(actor.env, circleOperationContext(actor, circleId), input as { groupId: string });
  }

  if (name === "create_circle_invitation" || name === "create_circle_invitations") {
    const authorization = await authorizeCircle(actor, circleId, "member.invite");
    requireCircleWideScope(actor);
    const role = input.role as "admin" | "member";
    assertAssignableRole(authorization, role);
    const permissionGroupId = input.permissionGroupId ? String(input.permissionGroupId) : null;
    assertAssignablePermissions(
      authorization,
      await invitationPermissionGroupPermissions(actor.env.DB, circleId, permissionGroupId),
    );
    const creatorUserId = await accountableUserId(actor);
    const inviter = await actor.env.DB.prepare("SELECT display_name FROM users WHERE id = ?")
      .bind(creatorUserId).first<{ display_name: string }>();
    const targetEmails = name === "create_circle_invitation"
      ? [input.targetEmail ? String(input.targetEmail) : null]
      : input.targetEmails as string[];
    const { invitations, skipped } = await createCircleInvitations(actor.env, {
      circleId,
      targetEmails,
      role,
      permissionGroupId,
      expiresInHours: input.expiresInHours as number | null,
      maxUses: input.maxUses as number | null,
      createdBy: creatorUserId,
      inviterName: inviter?.display_name ?? "メンバー",
      auditActorUserId: actor.userId ?? creatorUserId,
      auditMetadata: auditSource(actor),
    });
    if (name === "create_circle_invitations") return { invitations, count: invitations.length, skipped };
    const invitation = invitations[0];
    if (!invitation) throw new ApiError(500, "INVITATION_CREATION_FAILED", "招待を作成できませんでした。");
    return invitation;
  }

  if (name === "revoke_circle_invitation") {
    await authorizeCircle(actor, circleId, "member.invite");
    requireCircleWideScope(actor);
    return revokeCircleInvitation(actor.env, circleOperationContext(actor, circleId), input as { invitationId: string });
  }

  if (name === "create_work") {
    await authorizeCircle(actor, circleId, "work.create");
    if (actor.allowedWorkIds !== null) {
      throw new ApiError(403, "WORK_SCOPE_RESTRICTED", "対象作品が制限された連携では作品を作成できません。");
    }
    const created = await createWork(actor.env, circleOperationContext(actor, circleId), input as { name: string });
    await syncCreatedWorkLanguages(actor.env, { circleId, workId: created.id });
    return created;
  }

  if (name === "update_work") {
    await authorizeCircle(actor, circleId, "work.update");
    requireAllowedWork(actor, String(input.workId));
    return updateWork(actor.env, circleOperationContext(actor, circleId), input as { workId: string; name: string });
  }

  if (name === "set_work_languages") {
    await authorizeCircle(actor, circleId, "work.update");
    const workId = String(input.workId);
    requireAllowedWork(actor, workId);
    const settings = workLanguageSettingsSchema.parse({
      primaryLocale: input.primaryLocale,
      locales: input.locales,
    });
    return setWorkLanguageSettings(actor.env, { circleId, workId, ...settings }, {
      actorUserId: actor.userId,
      metadata: auditSource(actor),
      authorize: () => authorizeCircle(actor, circleId, "work.update"),
    });
  }

  if (name === "set_work_icon") {
    await authorizeCircle(actor, circleId, "work.update");
    const workId = String(input.workId);
    requireAllowedWork(actor, workId);
    const result = await setWorkIcon(actor.env, circleOperationContext(actor, circleId), workId, () => decodeImage(input));
    return { iconUrl: absoluteAppUrl(actor.env, result.iconUrl) };
  }

  if (name === "delete_work") {
    await authorizeCircle(actor, circleId, "work.delete");
    requireAllowedWork(actor, String(input.workId));
    return deleteWork(actor.env, circleOperationContext(actor, circleId), input as { workId: string });
  }

  if (name === "get_circle_api_mcp_usage") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return circleApiMcpUsage(actor.env.DB, circleId, undefined, {
      canViewMembers: authorization.permissions.has("member.view"),
      allowedWorkIds: actor.allowedWorkIds,
      allowedPermissions: authorization.permissions,
    });
  }

  if (name === "list_circle_integrations") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return listManagedIntegrations(actor.env, { ...circleOperationContext(actor, circleId), authorization });
  }

  if (name === "create_circle_integration") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    const userId = await accountableUserId(actor);
    return createManagedIntegration(actor.env, { ...circleOperationContext(actor, circleId, userId), authorization }, input as ManagedIntegrationInput);
  }

  if (name === "update_circle_integration") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return updateManagedIntegration(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as ManagedIntegrationUpdateInput & { integrationId: string });
  }

  if (name === "set_circle_integration_status") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return setManagedIntegrationStatus(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as { integrationId: string; status: "active" | "disabled" });
  }

  if (name === "delete_circle_integration") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return deleteManagedIntegration(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as { integrationId: string });
  }

  if (name === "rotate_circle_integration_secret") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return rotateManagedIntegrationSecret(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as { integrationId: string });
  }

  if (name === "get_circle_integration_guide") {
    const authorization = await authorizeCircle(actor, circleId, "integration.manage");
    return (await integrationGuideBase(actor.env, { ...circleOperationContext(actor, circleId), authorization }, String(input.integrationId))).base;
  }

  if (name !== "delete_circle") {
    throw new ApiError(404, "TOOL_NOT_FOUND", "操作が見つかりません。", { name });
  }
  await authorizeCircle(actor, circleId, "circle.delete");
  requireCircleWideScope(actor);
  return requestCircleDeletion(actor.env, circleOperationContext(actor, circleId));
}
