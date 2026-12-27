import { isAllowedWebOAuthRedirectUri } from "./oauth-redirect";
import { z } from "zod";
import type { Bindings } from "../types";
import type { AuthorizedCircleOperationContext, CircleOperationContext } from "./circle-operations";
import { now, randomToken, sha256 } from "./crypto";
import { audit, auditStatements } from "./db";
import { ApiError } from "./http";
import {
  CIRCLE_INTEGRATION_PERMISSIONS,
  parseRedirectUris,
  type CircleIntegrationMode,
} from "./integration-access";
import { integrationSetupMarkdown } from "./integration-guide";
import { assertAssignablePermissions, permissionsImpliedBy, type Permission } from "./permissions";

const redirectUriSchema = z.string().max(2_000).refine(isAllowedWebOAuthRedirectUri, "HTTPS URLまたはlocalhostのURLを指定してください。");
const optionalLegalUrlSchema = z.string().trim().max(2_000).refine((value) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}, "HTTPS URLを指定してください。").nullable().default(null);
export const integrationConfigurationFields = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(""),
  memberOnly: z.boolean().default(false),
  permissions: z.array(z.enum(CIRCLE_INTEGRATION_PERMISSIONS)).min(1).max(CIRCLE_INTEGRATION_PERMISSIONS.length),
  workIds: z.array(z.uuid()).max(100).default([]),
  redirectUris: z.array(redirectUriSchema).max(5).default([]),
  privacyPolicyUrl: optionalLegalUrlSchema,
  termsOfServiceUrl: optionalLegalUrlSchema,
} as const;
export const managedIntegrationSchema = z.object({
  ...integrationConfigurationFields,
  mode: z.enum(["user_authorized", "service_account"]),
}).strict().superRefine((value, context) => {
  if (value.mode === "user_authorized" && value.redirectUris.length === 0) {
    context.addIssue({ code: "custom", path: ["redirectUris"], message: "リダイレクトURLを1件以上指定してください。" });
  }
  if (value.mode === "service_account" && value.redirectUris.length > 0) {
    context.addIssue({ code: "custom", path: ["redirectUris"], message: "サーバー間連携ではリダイレクトURLを指定できません。" });
  }
  if (value.mode === "service_account" && value.memberOnly) {
    context.addIssue({ code: "custom", path: ["memberOnly"], message: "メンバー限定はユーザー許可型で設定してください。" });
  }
  if (value.mode === "service_account" && value.privacyPolicyUrl !== null) {
    context.addIssue({ code: "custom", path: ["privacyPolicyUrl"], message: "ユーザー許可型で指定してください。" });
  }
  if (value.mode === "service_account" && value.termsOfServiceUrl !== null) {
    context.addIssue({ code: "custom", path: ["termsOfServiceUrl"], message: "ユーザー許可型で指定してください。" });
  }
});

export const managedIntegrationUpdateSchema = z.object(integrationConfigurationFields).strict();
export type ManagedIntegrationInput = z.infer<typeof managedIntegrationSchema>;
export type ManagedIntegrationUpdateInput = z.infer<typeof managedIntegrationUpdateSchema>;

function expandedIntegrationPermissions(input: readonly Permission[]): Permission[] {
  const permissions = new Set<Permission>(["circle.view"]);
  for (const permission of input) for (const implied of permissionsImpliedBy(permission)) permissions.add(implied);
  return [...permissions];
}

async function validateIntegrationWorks(
  env: Bindings,
  context: CircleOperationContext,
  workIds: readonly string[],
): Promise<string[]> {
  const { circleId, actor } = context;
  const unique = [...new Set(workIds)];
  if (actor.allowedWorkIds !== null && unique.length === 0) {
    throw new ApiError(403, "WORK_SCOPE_RESTRICTED", "対象作品が制限された連携では全作品を許可できません。");
  }
  if (actor.allowedWorkIds !== null && unique.some((workId) => !actor.allowedWorkIds?.includes(workId))) {
    throw new ApiError(403, "WORK_NOT_GRANTED", "この連携には対象作品が許可されていません。");
  }
  if (unique.length === 0) return unique;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM works
     WHERE circle_id = ? AND status = 'active' AND id IN (SELECT value FROM json_each(?))`,
  ).bind(circleId, JSON.stringify(unique)).first<{ count: number }>();
  if ((row?.count ?? 0) !== unique.length) {
    throw new ApiError(422, "INVALID_WORK_SELECTION", "許可する作品を確認してください。");
  }
  return unique;
}

type ManagedIntegrationRow = {
  id: string;
  name: string;
  description: string;
  mode: CircleIntegrationMode;
  member_only: number;
  client_id: string;
  redirect_uris_json: string;
  privacy_policy_url: string | null;
  terms_of_service_url: string | null;
  status: "active" | "disabled";
  secret_hint: string;
  created_by: string | null;
  creator_name: string | null;
  creator_status: string | null;
  creator_is_member: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
  disabled_at: number | null;
};

function isManageableIntegrationForCaller(
  context: Partial<Pick<AuthorizedCircleOperationContext, "actor" | "authorization">>,
  permissions: readonly Permission[],
  workIds: readonly string[],
): boolean {
  if (context.authorization) {
    for (const permission of permissions) {
      if (!context.authorization.permissions.has(permission)) return false;
    }
  }
  const allowedWorkIds = context.actor?.allowedWorkIds ?? null;
  if (allowedWorkIds !== null) {
    if (workIds.length === 0) return false;
    if (!workIds.every((workId) => allowedWorkIds.includes(workId))) return false;
  }
  return true;
}

function grantsByIntegration<Row extends { integration_id: string }, Value>(rows: Row[], value: (row: Row) => Value) {
  const grants = new Map<string, Value[]>();
  for (const row of rows) {
    const group = grants.get(row.integration_id);
    if (group) group.push(value(row));
    else grants.set(row.integration_id, [value(row)]);
  }
  return grants;
}

function integrationCreator(row: ManagedIntegrationRow) {
  if (row.created_by === null) return null;
  const name = row.creator_name?.trim();
  const deleted = !row.creator_status || row.creator_status === "deleted";
  return {
    id: row.created_by,
    displayName: deleted ? "削除済みユーザー" : name && !name.includes("@") ? name : "ユーザー",
    isFormerMember: !row.creator_is_member || row.creator_status !== "active",
  };
}

export async function listManagedIntegrations(
  env: Bindings,
  context: Pick<CircleOperationContext, "circleId"> & Partial<Pick<AuthorizedCircleOperationContext, "actor" | "authorization">>,
) {
  const { circleId } = context;
  const canViewMembers = (context.authorization?.permissions.has("member.view") ?? false)
    && (context.actor?.allowedWorkIds ?? null) === null;
  const [rows, permissionRows, workRows] = await env.DB.batch([
    env.DB.prepare(
      `SELECT integration.id, integration.name, integration.description,
              integration.mode, integration.member_only, integration.client_id,
              integration.redirect_uris_json, integration.privacy_policy_url,
              integration.terms_of_service_url, integration.status, credential.secret_hint,
              integration.created_at, integration.updated_at, integration.disabled_at,
              integration.created_by, integration.last_used_at,
              creator.display_name AS creator_name, creator.status AS creator_status,
              EXISTS (SELECT 1 FROM circle_members cm WHERE cm.circle_id = integration.circle_id
                      AND cm.user_id = integration.created_by) AS creator_is_member
       FROM circle_integrations integration
       LEFT JOIN users creator ON creator.id = integration.created_by
       JOIN circle_integration_credentials credential ON credential.integration_id = integration.id
       WHERE integration.circle_id = ?
       ORDER BY integration.created_at DESC`,
    ).bind(circleId),
    env.DB.prepare(
      `SELECT permission.integration_id, permission.permission
       FROM circle_integration_permissions permission
       JOIN circle_integrations integration ON integration.id = permission.integration_id
       WHERE integration.circle_id = ? ORDER BY permission.permission`,
    ).bind(circleId),
    env.DB.prepare(
      `SELECT scope.integration_id, scope.work_id
       FROM circle_integration_works scope
       JOIN circle_integrations integration ON integration.id = scope.integration_id
       WHERE integration.circle_id = ? ORDER BY scope.work_id`,
    ).bind(circleId),
  ]);
  const permissions = grantsByIntegration(permissionRows!.results as { integration_id: string; permission: Permission }[], row => row.permission);
  const workIds = grantsByIntegration(workRows!.results as { integration_id: string; work_id: string }[], row => row.work_id);
  return (rows!.results as ManagedIntegrationRow[]).map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    mode: row.mode,
    memberOnly: Boolean(row.member_only),
    clientId: row.client_id,
    credentialHint: row.secret_hint,
    redirectUris: parseRedirectUris(row.redirect_uris_json),
    privacyPolicyUrl: row.privacy_policy_url,
    termsOfServiceUrl: row.terms_of_service_url,
    status: row.status,
    permissions: permissions.get(row.id) ?? [],
    workIds: workIds.get(row.id) ?? [],
    createdBy: canViewMembers ? integrationCreator(row) : null,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    disabledAt: row.disabled_at,
  })).filter((item) => isManageableIntegrationForCaller(context, item.permissions, item.workIds));
}

const capacityErrors = {
  create: { unavailable: "このサークルでは外部連携を作成できません。", limit: "外部連携の作成上限に達しています。" },
  enable: { unavailable: "このサークルでは外部連携を再有効化できません。", limit: "有効な外部連携の上限に達しています。" },
};

async function requireCapacity(env: Bindings, circleId: string, messages: typeof capacityErrors.create) {
  const entitlement = await env.DB.prepare(
    `SELECT external_integrations_enabled, external_integration_limit
     FROM circle_entitlements WHERE circle_id = ?`,
  ).bind(circleId).first<{ external_integrations_enabled: number; external_integration_limit: number | null }>();
  if (!entitlement?.external_integrations_enabled) {
    throw new ApiError(403, "INTEGRATION_PLAN_UNAVAILABLE", messages.unavailable);
  }
  if (entitlement.external_integration_limit !== null) {
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM circle_integrations WHERE circle_id = ? AND status = 'active'",
    ).bind(circleId).first<{ count: number }>();
    if ((count?.count ?? 0) >= entitlement.external_integration_limit) {
      throw new ApiError(409, "INTEGRATION_LIMIT_REACHED", messages.limit, {
        limit: entitlement.external_integration_limit,
      });
    }
  }
}

function capacityFailure(error: unknown, messages: typeof capacityErrors.create): never {
  if (error instanceof Error) {
    if (error.message.includes("INTEGRATION_PLAN_UNAVAILABLE")) throw new ApiError(403, "INTEGRATION_PLAN_UNAVAILABLE", messages.unavailable);
    if (error.message.includes("INTEGRATION_LIMIT_REACHED")) throw new ApiError(409, "INTEGRATION_LIMIT_REACHED", messages.limit);
  }
  throw error;
}

function integrationAudit({ actor, circleId }: AuthorizedCircleOperationContext,
  targetId: string, action: string, metadata = actor.auditMetadata) {
  return { actorUserId: actor.userId, circleId, action, targetType: "circle_integration", targetId, metadata };
}

function integrationGrants(db: D1Database, integrationId: string, circleId: string, permissions: Permission[], workIds: string[]) {
  return [
    ...permissions.map(permission => db.prepare(
      "INSERT INTO circle_integration_permissions (integration_id, permission) VALUES (?, ?)",
    ).bind(integrationId, permission)),
    ...workIds.map(workId => db.prepare(
      "INSERT INTO circle_integration_works (integration_id, circle_id, work_id) VALUES (?, ?, ?)",
    ).bind(integrationId, circleId, workId)),
  ];
}

export async function createManagedIntegration(env: Bindings, context: AuthorizedCircleOperationContext, input: ManagedIntegrationInput) {
  const { circleId, authorization } = context;
  const workIds = await validateIntegrationWorks(env, context, input.workIds);
  const permissions = expandedIntegrationPermissions(input.permissions);
  assertAssignablePermissions(authorization, permissions);
  await requireCapacity(env, circleId, capacityErrors.create);
  const integrationId = crypto.randomUUID();
  const clientId = `ari_${randomToken(18)}`;
  const clientSecret = randomToken(32);
  const current = now();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO circle_integrations
        (id, circle_id, name, description, mode, member_only, client_id, redirect_uris_json,
         privacy_policy_url, terms_of_service_url, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    ).bind(
      integrationId,
      circleId,
      input.name,
      input.description,
      input.mode,
      input.memberOnly ? 1 : 0,
      clientId,
      JSON.stringify(input.redirectUris),
      input.privacyPolicyUrl,
      input.termsOfServiceUrl,
      context.actor.userId,
      current,
      current,
    ),
    env.DB.prepare(
      `INSERT INTO circle_integration_credentials (integration_id, secret_hash, secret_hint, rotated_at)
       VALUES (?, ?, ?, ?)`,
    ).bind(integrationId, await sha256(clientSecret), clientSecret.slice(-4), current),
    ...integrationGrants(env.DB, integrationId, circleId, permissions, workIds),
    ...auditStatements(env.DB, [integrationAudit(context, integrationId, "integration.created")]),
  ];
  try {
    await env.DB.batch(statements);
  } catch (error) {
    capacityFailure(error, capacityErrors.create);
  }
  return { id: integrationId, clientId, clientSecret };
}

type ManageableIntegrationRow = {
  id: string;
  name: string;
  mode: CircleIntegrationMode;
  status: "active" | "disabled";
};

async function assertManageableIntegration(
  env: Bindings,
  context: AuthorizedCircleOperationContext,
  integrationId: string,
): Promise<ManageableIntegrationRow> {
  const { circleId, actor, authorization } = context;
  const [integrations, permissions, works] = await env.DB.batch([
    env.DB.prepare("SELECT id, name, mode, status FROM circle_integrations WHERE id = ? AND circle_id = ?")
      .bind(integrationId, circleId),
    env.DB.prepare("SELECT permission FROM circle_integration_permissions WHERE integration_id = ? ORDER BY permission")
      .bind(integrationId),
    env.DB.prepare("SELECT work_id FROM circle_integration_works WHERE integration_id = ? ORDER BY work_id")
      .bind(integrationId),
  ]);
  const integration = (integrations!.results as ManageableIntegrationRow[])[0];
  if (!integration) {
    throw new ApiError(404, "INTEGRATION_NOT_FOUND", "外部連携が見つかりません。");
  }
  const existingPermissions = (permissions!.results as { permission: Permission }[]).map(row => row.permission);
  const existingWorkIds = (works!.results as { work_id: string }[]).map(row => row.work_id);
  assertAssignablePermissions(authorization, existingPermissions);
  if (actor.allowedWorkIds !== null) {
    if (!existingWorkIds.length) {
      throw new ApiError(403, "WORK_SCOPE_RESTRICTED", "対象作品が制限された連携では全作品対象の外部連携を操作できません。");
    }
    if (!existingWorkIds.every((workId) => actor.allowedWorkIds!.includes(workId))) {
      throw new ApiError(403, "WORK_NOT_GRANTED", "この連携には対象作品が許可されていません。");
    }
  }
  return integration;
}

export async function updateManagedIntegration(env: Bindings, context: AuthorizedCircleOperationContext, input: ManagedIntegrationUpdateInput & { integrationId: string }) {
  const { circleId, authorization } = context;
  const integrationId = input.integrationId;
  const integration = await assertManageableIntegration(env, context, integrationId);
  if (integration.status !== "active") {
    throw new ApiError(409, "INTEGRATION_DISABLED", "無効化済みの外部連携は編集できません。");
  }
  const complete = managedIntegrationSchema.safeParse({
    name: input.name,
    description: input.description,
    mode: integration.mode,
    memberOnly: input.memberOnly,
    permissions: input.permissions,
    workIds: input.workIds,
    redirectUris: input.redirectUris,
    privacyPolicyUrl: input.privacyPolicyUrl,
    termsOfServiceUrl: input.termsOfServiceUrl,
  });
  if (!complete.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。", {
      fields: complete.error.flatten().fieldErrors,
    });
  }
  const workIds = await validateIntegrationWorks(env, context, complete.data.workIds);
  const permissions = expandedIntegrationPermissions(complete.data.permissions);
  assertAssignablePermissions(authorization, permissions);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE circle_integrations
       SET name = ?, description = ?, member_only = ?, redirect_uris_json = ?,
           privacy_policy_url = ?, terms_of_service_url = ?, updated_at = ?
       WHERE id = ? AND circle_id = ? AND status = 'active'`,
    ).bind(
      complete.data.name,
      complete.data.description,
      complete.data.memberOnly ? 1 : 0,
      JSON.stringify(complete.data.redirectUris),
      complete.data.privacyPolicyUrl,
      complete.data.termsOfServiceUrl,
      now(),
      integrationId,
      circleId,
    ),
    env.DB.prepare("DELETE FROM circle_integration_permissions WHERE integration_id = ?").bind(integrationId),
    env.DB.prepare("DELETE FROM circle_integration_works WHERE integration_id = ?").bind(integrationId),
    ...integrationGrants(env.DB, integrationId, circleId, permissions, workIds),
    ...auditStatements(env.DB, [integrationAudit(context, integrationId, "integration.updated")]),
  ];
  await env.DB.batch(statements);
  return { updated: true };
}

export async function setManagedIntegrationStatus(env: Bindings, context: AuthorizedCircleOperationContext, input: { integrationId: string; status: "active" | "disabled" }) {
  const { circleId } = context;
  const integrationId = input.integrationId;
  const integration = await assertManageableIntegration(env, context, integrationId);
  const requestedStatus = input.status;
  if (integration.status === requestedStatus) {
    throw new ApiError(409, requestedStatus === "active" ? "INTEGRATION_ALREADY_ACTIVE" : "INTEGRATION_STATUS_UNCHANGED", requestedStatus === "active" ? "この外部連携はすでに有効です。" : "外部連携はすでに指定した状態です。");
  }
  const current = now();
  if (requestedStatus === "disabled") {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE circle_integrations SET status = 'disabled', disabled_at = ?, updated_at = ?
         WHERE id = ? AND circle_id = ? AND status = 'active'`,
      ).bind(current, current, integrationId, circleId),
      env.DB.prepare(
        "UPDATE circle_integration_tokens SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL",
      ).bind(current, integrationId),
      env.DB.prepare(
        "UPDATE circle_integration_user_grants SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL",
      ).bind(current, integrationId),
      env.DB.prepare(
        "UPDATE circle_integration_refresh_families SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL",
      ).bind(current, integrationId),
      ...auditStatements(env.DB, [integrationAudit(context, integrationId, "integration.disabled")]),
    ]);
    return { disabled: true };
  }
  await requireCapacity(env, circleId, capacityErrors.enable);
  let result: D1Result;
  try {
    result = await env.DB.prepare(
      `UPDATE circle_integrations SET status = 'active', disabled_at = NULL, updated_at = ?
       WHERE id = ? AND circle_id = ? AND status = 'disabled'`,
    ).bind(current, integrationId, circleId).run();
  } catch (error) {
    capacityFailure(error, capacityErrors.enable);
  }
  if (result.meta.changes !== 1) {
    throw new ApiError(409, "INTEGRATION_STATUS_CHANGED", "外部連携の状態が変更されています。");
  }
  await audit(env.DB, integrationAudit(context, integrationId, "integration.enabled"));
  return { enabled: true };
}

export async function deleteManagedIntegration(env: Bindings, context: AuthorizedCircleOperationContext, input: { integrationId: string }) {
  const { circleId } = context;
  const integrationId = input.integrationId;
  const integration = await assertManageableIntegration(env, context, integrationId);
  if (integration.status !== "disabled") {
    throw new ApiError(409, "INTEGRATION_MUST_BE_DISABLED", "削除する前に外部連携を無効化してください。");
  }
  const result = await env.DB.prepare(
    "DELETE FROM circle_integrations WHERE id = ? AND circle_id = ? AND status = 'disabled'",
  ).bind(integrationId, circleId).run();
  if (result.meta.changes < 1) {
    throw new ApiError(409, "INTEGRATION_STATUS_CHANGED", "外部連携の状態が変更されています。");
  }
  await audit(env.DB, integrationAudit(context, integrationId, "integration.deleted", { ...context.actor.auditMetadata, name: integration.name }));
  return { deleted: true };
}

export async function rotateManagedIntegrationSecret(env: Bindings, context: AuthorizedCircleOperationContext, input: { integrationId: string }) {
  const integrationId = input.integrationId;
  const integration = await assertManageableIntegration(env, context, integrationId);
  if (integration.status !== "active") {
    throw new ApiError(404, "INTEGRATION_NOT_FOUND", "有効な外部連携が見つかりません。");
  }
  const clientSecret = randomToken(32);
  const current = now();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE circle_integration_credentials SET secret_hash = ?, secret_hint = ?, rotated_at = ?
       WHERE integration_id = ?`,
    ).bind(await sha256(clientSecret), clientSecret.slice(-4), current, integrationId),
    env.DB.prepare(
      "UPDATE circle_integration_tokens SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL",
    ).bind(current, integrationId),
    env.DB.prepare(
      "UPDATE circle_integration_refresh_families SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL",
    ).bind(current, integrationId),
    ...auditStatements(env.DB, [integrationAudit(context, integrationId, "integration.credential_rotated")]),
  ]);
  return { clientSecret };
}

export async function integrationGuideBase(env: Bindings, context: AuthorizedCircleOperationContext, integrationId: string) {
  const { circleId } = context;
  await assertManageableIntegration(env, context, integrationId);
  const integration = (await listManagedIntegrations(env, context))
    .find((item) => item.id === integrationId);
  if (!integration) throw new ApiError(404, "INTEGRATION_NOT_FOUND", "外部連携が見つかりません。");
  const base = {
    clientId: integration.clientId,
    mode: integration.mode,
    endpoints: {
      authorization: integration.mode === "user_authorized"
        ? new URL("/integration/authorize", env.APP_ORIGIN).toString()
        : null,
      token: new URL("/integration/v1/token", env.APP_ORIGIN).toString(),
      call: new URL("/integration/v1/tools/call", env.APP_ORIGIN).toString(),
      tools: new URL("/integration/v1/tools/list", env.APP_ORIGIN).toString(),
    },
    permissions: integration.permissions,
    workIds: integration.workIds,
    setupMarkdown: integrationSetupMarkdown({
      appOrigin: env.APP_ORIGIN,
      circleId,
      mode: integration.mode,
      memberOnly: integration.memberOnly,
      clientId: integration.clientId,
      redirectUris: integration.redirectUris,
      permissions: integration.permissions,
      workIds: integration.workIds,
    }),
  };
  return { integration, base };
}
