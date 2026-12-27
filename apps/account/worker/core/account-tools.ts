import { DEFAULT_HOME_SERVICES, type DefaultHomeService } from "../../shared/account-types";
import { renamePasskey, setAccountAvatar, updateAccountProfile } from "./account-operations";
import { requestCircleDeletion, setCircleIcon, updateCircle } from "./circle-management";
import { decodeImage, imageSchema } from "./media";
import { createWork, deleteWork, setWorkIcon, updateWork } from "./works";
import { leaveCircle, readCircleMembers, removeCircleMember, revokeCircleInvitation, updateCircleMember, type MemberUpdateInput } from "./circle-members";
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
import type { Bindings } from "../types";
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
  optionalMembershipBatch,
  permissionBatch,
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
  verifiedActiveUser?: boolean;
  verifiedExternalEntitlementCircleId?: string;
});

const noInput = z.strictObject({});
const circleIdField = z.uuid().describe("対象サークルのID");
const integrationKey = z.strictObject({ circleId: z.uuid(), integrationId: z.uuid() });
const invitationOptions = {
  role: z.enum(["admin", "member"]).default("member").describe("参加後の役割"),
  permissionGroupId: z.uuid().optional().describe("追加で割り当てる権限グループID"),
  expiresInHours: z.number().int().min(1).max(24 * 30).nullable().default(24 * 7).describe("有効時間。nullは無期限"),
};
const circleIdSchema = z.strictObject({ circleId: circleIdField });
const domainSchema = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u);

function validateFields(schema: z.ZodType, fields: unknown, context: z.RefinementCtx) {
  const result = schema.safeParse(fields);
  if (result.success) return;
  for (const issue of result.error.issues) {
    context.addIssue({ code: "custom", path: issue.path, message: issue.message });
  }
}

const tools = {
  get_account: ["account.read", noInput],
  update_account: ["account.write", z.strictObject({
    displayName: z.string().trim().min(1).max(80).optional(),
    theme: z.enum(["system", "light", "dark"]).optional(),
    developerMode: z.boolean().optional(),
    defaultHomeService: z.enum(DEFAULT_HOME_SERVICES).optional(),
  }).refine((value) => value.displayName !== undefined || value.theme !== undefined || value.developerMode !== undefined || value.defaultHomeService !== undefined)],
  set_account_avatar: ["account.write", imageSchema],
  get_account_security: ["security.read", noInput],
  get_account_profile_action_url: ["account.write", z.strictObject({ action: z.enum(["email_change", "account_delete"]) })],
  get_account_security_action_url: ["security.write", z.strictObject({
    action: z.enum([
      "add_passkey", "manage_passkeys", "manage_identities",
      "link_google", "link_discord", "link_github",
    ]),
  })],
  rename_passkey: ["security.write", z.strictObject({
    credentialId: z.string().min(1).max(1_024),
    name: z.string().trim().min(1).max(80),
  })],
  revoke_session: ["security.write", z.strictObject({ sessionId: z.uuid() })],
  revoke_all_sessions: ["security.write", noInput],
  revoke_all_access: ["security.write", noInput],
  get_account_deletion_impact: ["account.read", noInput],
  list_account_integrations: ["account.read", z.strictObject({
    cursor: z.string().min(1).max(2_000).optional(),
  })],
  revoke_account_integration: ["account.write", z.strictObject({
    source: z.enum(["remote_mcp", "circle_integration"]),
    grantId: z.string().min(1).max(500),
  })],
  list_circles: ["circles.read", noInput],
  create_circle: ["account.write", z.strictObject({
    name: z.string().trim().min(1).max(100),
    allowedEmailDomains: z.array(domainSchema).max(20).default([]),
  })],
  get_circle: ["circles.read", circleIdSchema],
  list_circle_members: ["circles.read", circleIdSchema],
  list_circle_permission_groups: ["circles.read", circleIdSchema],
  list_circle_invitations: ["circles.read", circleIdSchema],
  list_circle_works: ["circles.read", circleIdSchema],
  get_work: ["circles.read", z.strictObject({ circleId: z.uuid(), workId: z.uuid() })],
  update_circle: ["circles.write", z.strictObject({
    circleId: circleIdField,
    name: z.string().trim().min(1).max(100).optional().describe("新しいサークル名"),
    allowedEmailDomains: z.array(domainSchema).max(20).optional().describe("参加を許可するメールドメイン。空配列は制限なし"),
  }).refine((value) => value.name !== undefined || value.allowedEmailDomains !== undefined)],
  set_circle_icon: ["circles.write", z.strictObject({ circleId: z.uuid(), ...imageSchema.shape })],
  leave_circle: ["circles.write", circleIdSchema],
  update_circle_member: ["circles.write", z.strictObject({
    circleId: z.uuid(),
    userId: z.uuid(),
    role: z.enum(["owner", "admin", "member"]).optional(),
    permissionGroupIds: z.array(z.uuid()).max(30).optional(),
  }).refine((value) => value.role !== undefined || value.permissionGroupIds !== undefined)],
  remove_circle_member: ["circles.write", z.strictObject({ circleId: z.uuid(), userId: z.uuid() })],
  create_circle_permission_group: ["circles.write", z.strictObject({ circleId: z.uuid(), ...permissionGroupFieldsSchema.shape })],
  update_circle_permission_group: ["circles.write", z.strictObject({
    circleId: z.uuid(),
    groupId: z.uuid(),
    ...permissionGroupFieldsSchema.shape,
  })],
  delete_circle_permission_group: ["circles.write", z.strictObject({ circleId: z.uuid(), groupId: z.uuid() })],
  create_circle_invitation: ["circles.write", z.strictObject({
    circleId: circleIdField,
    targetEmail: z.email().max(254).optional().describe("招待先メールアドレス"),
    ...invitationOptions,
    maxUses: z.number().int().min(1).max(100).nullable().default(1).describe("利用可能回数。nullは無制限"),
  })],
  create_circle_invitations: ["circles.write", z.strictObject({
    circleId: circleIdField,
    targetEmails: z.array(z.email().max(254)).min(1).max(100).describe("招待メールの送信先。重複するアドレスは1件にまとめます。"),
    ...invitationOptions,
    maxUses: z.number().int().min(1).max(100).nullable().default(1).describe("招待ごとの利用可能回数。nullは無制限"),
  })],
  revoke_circle_invitation: ["circles.write", z.strictObject({ circleId: circleIdField, invitationId: z.uuid().describe("無効化する招待ID") })],
  create_work: ["circles.write", z.strictObject({ circleId: circleIdField, name: z.string().trim().min(1).max(100).describe("作品名") })],
  update_work: ["circles.write", z.strictObject({
    circleId: circleIdField,
    workId: z.uuid().describe("対象作品のID"),
    name: z.string().trim().min(1).max(100).describe("新しい作品名"),
  })],
  set_work_languages: ["circles.write", z.strictObject({
    circleId: circleIdField,
    workId: z.uuid().describe("対象作品のID"),
    primaryLocale: workLanguageSettingsSchema.shape.primaryLocale.describe("基準にするBCP 47形式の言語コード"),
    locales: workLanguageSettingsSchema.shape.locales.describe("作品で使用する言語コード。配列の順序を表示順として使用します"),
  }).superRefine(({ primaryLocale, locales }, context) => {
    validateFields(workLanguageSettingsSchema, { primaryLocale, locales }, context);
  })],
  set_work_icon: ["circles.write", z.strictObject({ circleId: z.uuid(), workId: z.uuid(), ...imageSchema.shape })],
  delete_work: ["circles.write", z.strictObject({ circleId: circleIdField, workId: z.uuid().describe("削除する作品のID") })],
  delete_circle: ["circles.write", circleIdSchema],
  get_circle_api_mcp_usage: ["integrations.read", circleIdSchema],
  list_circle_integrations: ["integrations.read", circleIdSchema],
  create_circle_integration: ["integrations.write", z.strictObject({ circleId: z.uuid(), ...managedIntegrationSchema.shape })
    .superRefine((value, context) => {
      const { circleId: _circleId, ...configuration } = value;
      validateFields(managedIntegrationSchema, configuration, context);
    })],
  update_circle_integration: ["integrations.write", integrationKey.extend(integrationConfigurationFields)],
  set_circle_integration_status: ["integrations.write", integrationKey.extend({
    status: z.enum(["active", "disabled"]),
  })],
  delete_circle_integration: ["integrations.write", integrationKey],
  rotate_circle_integration_secret: ["integrations.write", integrationKey],
  get_circle_integration_guide: ["integrations.read", integrationKey],
} satisfies Record<AccountToolName, [AccountMcpScope, z.ZodType]>;

function toolColumn<Index extends 0 | 1>(index: Index) {
  return Object.fromEntries(Object.entries(tools).map(([name, definition]) => [name, definition[index]])) as {
    [Name in AccountToolName]: (typeof tools)[Name][Index];
  };
}

export const ACCOUNT_TOOL_SCOPES = toolColumn(0);
export const ACCOUNT_TOOL_INPUT_SCHEMAS = toolColumn(1);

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

export function requireAllowedWork(actor: AccountToolActor, workId: string): void {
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
  if (actor.kind === "integration" && actor.verifiedExternalEntitlementCircleId === circleId) return;
  const row = await actor.env.DB.prepare(
    "SELECT external_integrations_enabled FROM circle_entitlements WHERE circle_id = ?",
  ).bind(circleId).first<{ external_integrations_enabled: number }>();
  if (!row) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (!row.external_integrations_enabled) {
    throw new ApiError(403, "INTEGRATION_PLAN_UNAVAILABLE", "このサークルでは外部連携を利用できません。");
  }
}

function requireCircleAccess(actor: AccountToolActor, circleId: string, permission: Permission) {
  requireAllowedCircle(actor, circleId);
  if (actor.kind === "integration" && !actor.allowedPermissions.has(permission)) {
    throw new ApiError(403, "INTEGRATION_PERMISSION_REQUIRED", "この連携には必要な操作が許可されていません。", {
      permission,
    });
  }
}

function integrationAuthorization(
  actor: Extract<AccountToolActor, { kind: "integration" }>,
  permissions?: ReadonlySet<Permission>,
) {
  return {
    role: null,
    permissions: new Set(permissions
      ? [...actor.allowedPermissions].filter(allowed => permissions.has(allowed))
      : actor.allowedPermissions),
  };
}

export async function authorizeCircle(actor: AccountToolActor, circleId: string, permission: Permission) {
  requireCircleAccess(actor, circleId, permission);
  if (actor.kind === "user") return requirePermissionForUser(actor.env.DB, actor.userId, circleId, permission);
  const own = actor.requireUserPermissions && actor.userId
    ? await requirePermissionForUser(actor.env.DB, actor.userId, circleId, permission)
    : null;
  return integrationAuthorization(actor, own?.permissions);
}

function circleOperationContext(actor: AccountToolActor, circleId: string, userId = actor.userId): CircleOperationContext {
  return { circleId, actor: { userId, auditMetadata: auditSource(actor), allowedWorkIds: actor.allowedWorkIds } };
}

function auditSource(actor: AccountToolActor): Record<string, unknown> {
  return actor.kind === "integration"
    ? { source: "circle_integration", integrationId: actor.integrationId }
    : { source: "mcp" };
}

export async function authorizedIntegrationUserId(actor: Extract<AccountToolActor, { kind: "integration" }>): Promise<string> {
  const circleId = actor.allowedCircleIds?.[0];
  if (!actor.userId || !actor.grantClientId || !circleId) {
    throw new ApiError(403, "ACCOUNT_SCOPE_UNAVAILABLE", "この連携ではアカウント情報を利用できません。");
  }
  await authorizeCircle(actor, circleId, "circle.view");
  return actor.userId;
}

function requireDirectUser(actor: AccountToolActor): string {
  if (actor.kind !== "user") {
    throw new ApiError(403, "USER_ACCOUNT_REQUIRED", "この操作は本人が許可したReleaseKit MCPから実行してください。");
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
  if (actor.userId !== null && !(actor.kind === "integration" && actor.verifiedActiveUser === true)) {
    await requireActiveUser(actor.env.DB, actor.userId);
  }
  if (name === "get_account" && actor.kind === "integration") {
    const id = await authorizedIntegrationUserId(actor);
    parseToolInput(name, rawInput);
    return { id };
  }
  requireScope(actor, name);
  const input = parseToolInput(name, rawInput);

  if (name === "get_account") {
    const userId = requireDirectUser(actor);
    const user = await actor.env.DB.prepare(
      "SELECT id, email, display_name, theme, developer_mode, default_home_service, avatar_key, created_at, updated_at FROM users WHERE id = ? AND status = 'active'",
    ).bind(userId).first<{
      id: string; email: string; display_name: string; theme: string; developer_mode: number; default_home_service: DefaultHomeService; avatar_key: string | null;
      created_at: number; updated_at: number;
    }>();
    if (!user) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
    return {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      theme: user.theme,
      developerMode: Boolean(user.developer_mode),
      defaultHomeService: user.default_home_service,
      avatarUrl: user.avatar_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl("/api/v1/account/me/avatar", user.updated_at))
        : null,
      createdAt: user.created_at,
    };
  }

  if (name === "update_account") {
    const userId = requireDirectUser(actor);
    return updateAccountProfile(actor.env, { userId, auditMetadata: auditSource(actor) }, input as { displayName?: string; theme?: "system" | "light" | "dark"; developerMode?: boolean; defaultHomeService?: DefaultHomeService });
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
    const { DB } = actor.env;
    const [identities, passkeys, sessions] = await Promise.all([
      DB.prepare(
        `SELECT id, provider, provider_email AS email, created_at AS createdAt, last_used_at AS lastUsedAt
         FROM external_identities WHERE user_id = ? ORDER BY provider`,
      ).bind(userId).all(),
      DB.prepare(
        `SELECT credential_id AS id, name, device_type AS deviceType, backed_up AS backedUp,
                created_at AS createdAt, last_used_at AS lastUsedAt
         FROM passkeys WHERE user_id = ? ORDER BY created_at`,
      ).bind(userId).all(),
      DB.prepare(
        `SELECT id, device_name AS deviceName, user_agent AS userAgent, country,
                created_at AS createdAt, last_used_at AS lastUsedAt, expires_at AS expiresAt
         FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY last_used_at DESC`,
      ).bind(userId, now()).all(),
    ]);
    return {
      identities: identities.results,
      passkeys: passkeys.results.map(key => ({ ...key, backedUp: Boolean(key.backedUp) })),
      sessions: sessions.results,
    };
  }

  if (name === "get_account_profile_action_url" || name === "get_account_security_action_url") {
    requireDirectUser(actor);
    const page = name === "get_account_profile_action_url" ? "profile" : "security";
    const action = String(input.action);
    return {
      action,
      url: absoluteAppUrl(actor.env, `/app/account/${page}?action=${encodeURIComponent(action)}`),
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
    }, auditSource(actor));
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
    const user = actor.kind === "user" || actor.userId !== null;
    const rows = await actor.env.DB.prepare(
      `SELECT c.id, c.name, ${user ? "m.role, m.joined_at AS joinedAt" : "NULL AS role, NULL AS joinedAt"},
              c.created_at AS createdAt
       FROM circles c${user ? " JOIN circle_members m ON m.circle_id = c.id" : ""}${entitlementJoin}
       WHERE ${user ? "m.user_id = ? AND " : ""}c.status = 'active'${whereAllowed}
       ORDER BY c.name COLLATE NOCASE`,
    ).bind(...(user ? [actor.userId] : []), ...allowedValues).all();
    return rows.results;
  }

  const circleId = String(input.circleId);
  await requireExternalIntegrationEntitlement(actor, circleId);
  async function authorizeCircleWide(permission: Permission) {
    const authorization = await authorizeCircle(actor, circleId, permission);
    requireCircleWideScope(actor);
    return authorization;
  }

  if (name === "get_circle") {
    requireCircleAccess(actor, circleId, "circle.view");
    const db = actor.env.DB;
    const reads = [
      db.prepare(
        `SELECT id, name, icon_key, created_at, updated_at
         FROM circles WHERE id = ? AND status = 'active'`,
      ).bind(circleId),
      db.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ? ORDER BY domain").bind(circleId),
    ];
    if (actor.userId !== null) {
      reads.push(db.prepare(
        "SELECT group_id FROM member_permission_groups WHERE circle_id = ? AND user_id = ? ORDER BY group_id",
      ).bind(circleId, actor.userId));
    }
    const { authorization: own, results } = actor.userId === null
      ? { authorization: null, results: await db.batch(reads) }
      : actor.kind === "integration" && !actor.requireUserPermissions
        ? await optionalMembershipBatch(db, actor.userId, circleId, reads)
        : await permissionBatch(db, actor.userId, circleId, reads, actor.kind === "integration" ? "circle.view" : undefined);
    const circle = results[0]!.results[0] as {
      id: string; name: string; icon_key: string | null; created_at: number; updated_at: number;
    } | undefined;
    if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
    const authorization = actor.kind === "integration"
      ? integrationAuthorization(actor, actor.requireUserPermissions ? own?.permissions : undefined)
      : own!;
    const currentMembership = own ? {
      userId: actor.userId, role: own.role, permissions: [...own.permissions],
      permissionGroupIds: (results[2]!.results as { group_id: string }[]).map(group => group.group_id),
    } : null;
    return {
      id: circle.id,
      name: circle.name,
      iconUrl: circle.icon_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl(`/api/v1/circles/${circle.id}/icon`, circle.updated_at))
        : null,
      role: authorization.role,
      permissions: [...authorization.permissions],
      currentMembership,
      allowedEmailDomains: (results[1]!.results as { domain: string }[]).map(row => row.domain),
      createdAt: circle.created_at,
      updatedAt: circle.updated_at,
    };
  }

  if (name === "list_circle_members") {
    const authorization = await authorizeCircleWide("member.view");
    const { items: members } = await readCircleMembers(actor.env, { ...circleOperationContext(actor, circleId), authorization });
    return members.map(member => ({ ...member, avatarUrl: member.avatarUrl ? absoluteAppUrl(actor.env, member.avatarUrl) : null }));
  }

  if (name === "list_circle_permission_groups") {
    await authorizeCircleWide("member.view");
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
    await authorizeCircleWide("member.invite");
    const rows = await actor.env.DB.prepare(
      `SELECT i.id, i.target_email AS targetEmail, i.role, i.permission_group_id AS permissionGroupId,
              i.max_uses AS maxUses, i.use_count AS useCount, i.expires_at AS expiresAt,
              i.revoked_at IS NOT NULL AS revoked, i.created_at AS createdAt,
              u.display_name AS inviterName, i.email_delivery_status AS emailDeliveryStatus
       FROM invitations i JOIN users u ON u.id = i.created_by
       WHERE i.circle_id = ? ORDER BY i.created_at DESC`,
    ).bind(circleId).all();
    return rows.results.map(row => ({ ...row, revoked: Boolean(row.revoked) }));
  }

  if (name === "list_circle_works" || name === "get_work") {
    await authorizeCircle(actor, circleId, "work.view");
    const workId = name === "get_work" ? String(input.workId) : null;
    if (workId !== null) requireAllowedWork(actor, workId);
    const ids = workId === null ? actor.allowedWorkIds : [workId];
    if (ids?.length === 0) return [];
    const rows = await actor.env.DB.prepare(
      `SELECT id, name, icon_key, primary_locale, enabled_locales_json, created_at, updated_at FROM works
       WHERE circle_id = ? AND status = 'active'${ids === null ? "" : " AND id IN (SELECT value FROM json_each(?))"}
       ORDER BY name COLLATE NOCASE`,
    ).bind(circleId, ...(ids === null ? [] : [JSON.stringify(ids)])).all<{
      id: string; name: string; icon_key: string | null;
      primary_locale: string | null; enabled_locales_json: string | null;
      created_at: number; updated_at: number;
    }>();
    const works = rows.results.map(row => ({
      id: row.id,
      name: row.name,
      iconUrl: row.icon_key
        ? absoluteAppUrl(actor.env, versionedMediaUrl(`/api/v1/circles/${circleId}/works/${row.id}/icon`, row.updated_at))
        : null,
      languageSettings: workLanguagesFromRow(row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    if (workId === null) return works;
    if (!works[0]) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
    return works[0];
  }

  if (name === "update_circle") {
    await authorizeCircleWide("circle.manage");
    return updateCircle(actor.env, circleOperationContext(actor, circleId), input as { name?: string; allowedEmailDomains?: string[] });
  }

  if (name === "set_circle_icon") {
    await authorizeCircleWide("circle.manage");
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
    const authorization = await authorizeCircleWide("member.manage");
    return updateCircleMember(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as MemberUpdateInput);
  }

  if (name === "remove_circle_member") {
    const authorization = await authorizeCircleWide("member.manage");
    if (input.userId === actor.userId) throw new ApiError(409, "USE_LEAVE_TOOL", "自分が退出する場合はleave_circleを使用してください。");
    return removeCircleMember(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as { userId: string });
  }

  if (name === "create_circle_permission_group" || name === "update_circle_permission_group") {
    const authorization = await authorizeCircleWide("permission.manage");
    const context = { ...circleOperationContext(actor, circleId), authorization };
    return name === "create_circle_permission_group"
      ? createPermissionGroup(actor.env, context, input as PermissionGroupInput)
      : updatePermissionGroup(actor.env, context, input as PermissionGroupInput & { groupId: string });
  }

  if (name === "delete_circle_permission_group") {
    const authorization = await authorizeCircleWide("permission.manage");
    return deletePermissionGroup(actor.env, { ...circleOperationContext(actor, circleId), authorization }, input as { groupId: string });
  }

  if (name === "create_circle_invitation" || name === "create_circle_invitations") {
    const authorization = await authorizeCircleWide("member.invite");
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
    await authorizeCircleWide("member.invite");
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

  async function authorizeWork(permission: "work.update" | "work.delete") {
    await authorizeCircle(actor, circleId, permission);
    const workId = String(input.workId);
    requireAllowedWork(actor, workId);
    return workId;
  }

  if (name === "update_work") {
    await authorizeWork("work.update");
    return updateWork(actor.env, circleOperationContext(actor, circleId), input as { workId: string; name: string });
  }

  if (name === "set_work_languages") {
    const workId = await authorizeWork("work.update");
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
    const workId = await authorizeWork("work.update");
    const result = await setWorkIcon(actor.env, circleOperationContext(actor, circleId), workId, () => decodeImage(input));
    return { iconUrl: absoluteAppUrl(actor.env, result.iconUrl) };
  }

  if (name === "delete_work") {
    await authorizeWork("work.delete");
    return deleteWork(actor.env, circleOperationContext(actor, circleId), input as { workId: string });
  }

  if (name === "delete_circle") {
    await authorizeCircleWide("circle.delete");
    return requestCircleDeletion(actor.env, circleOperationContext(actor, circleId));
  }

  const authorization = await authorizeCircle(actor, circleId, "integration.manage");
  const context = { ...circleOperationContext(actor, circleId), authorization };
  if (name === "get_circle_api_mcp_usage") {
    return circleApiMcpUsage(actor.env.DB, circleId, undefined, {
      canViewMembers: authorization.permissions.has("member.view"),
      allowedWorkIds: actor.allowedWorkIds,
      allowedPermissions: authorization.permissions,
    });
  }

  if (name === "list_circle_integrations") {
    return listManagedIntegrations(actor.env, context);
  }

  if (name === "create_circle_integration") {
    const userId = await accountableUserId(actor);
    return createManagedIntegration(actor.env, { ...circleOperationContext(actor, circleId, userId), authorization }, input as ManagedIntegrationInput);
  }

  if (name === "update_circle_integration") {
    return updateManagedIntegration(actor.env, context, input as ManagedIntegrationUpdateInput & { integrationId: string });
  }

  if (name === "set_circle_integration_status") {
    return setManagedIntegrationStatus(actor.env, context, input as { integrationId: string; status: "active" | "disabled" });
  }

  if (name === "delete_circle_integration") {
    return deleteManagedIntegration(actor.env, context, input as { integrationId: string });
  }

  if (name === "rotate_circle_integration_secret") {
    return rotateManagedIntegrationSecret(actor.env, context, input as { integrationId: string });
  }

  if (name === "get_circle_integration_guide") {
    return (await integrationGuideBase(actor.env, context, String(input.integrationId))).base;
  }

  throw new ApiError(404, "TOOL_NOT_FOUND", "操作が見つかりません。", { name });
}
