import { PAGE_SIZE } from "../../shared/list-page";
import type { Bindings, CircleRole } from "../types";
import { versionedMediaUrl } from "../../shared/media";
import type { AuthorizedCircleOperationContext, CircleOperationContext } from "./circle-operations";
import { now } from "./crypto";
import { audit, auditStatements } from "./db";
import { ApiError } from "./http";
import { assertAssignablePermissions, assertAssignableRole, assertManageableRole, memberGroupPermissionsSql, permissionGroupPermissions, permissionsForRole, type Permission } from "./permissions";

export type MemberUpdateInput = { userId: string; role?: CircleRole; permissionGroupIds?: readonly string[] };
type UserCircleOperationContext = CircleOperationContext & { actor: CircleOperationContext["actor"] & { userId: string } };

export async function readCircleMembers(env: Bindings, context: AuthorizedCircleOperationContext, offset?: number) {
  const { circleId, actor, authorization } = context;
  const canSeeEmails = authorization.permissions.has("member.manage");
  const members = env.DB.prepare(
    `SELECT u.id, u.display_name, u.email, u.avatar_key, u.updated_at, m.role, m.joined_at,
            GROUP_CONCAT(mpg.group_id) AS group_ids
     FROM circle_members m
     JOIN users u ON u.id = m.user_id AND u.status = 'active'
     LEFT JOIN member_permission_groups mpg ON mpg.circle_id = m.circle_id AND mpg.user_id = m.user_id
     WHERE m.circle_id = ?
     GROUP BY u.id, u.display_name, u.email, u.avatar_key, u.updated_at, m.role, m.joined_at
     ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.display_name COLLATE NOCASE, u.id
     ${offset === undefined ? "" : "LIMIT ? OFFSET ?"}`,
  ).bind(circleId, ...(offset === undefined ? [] : [PAGE_SIZE, offset]));
  const [rows, count] = await env.DB.batch(offset === undefined ? [members] : [
    members,
    env.DB.prepare("SELECT COUNT(*) AS total FROM circle_members m JOIN users u ON u.id = m.user_id AND u.status = 'active' WHERE m.circle_id = ?")
      .bind(circleId),
  ]);
  const records = rows!.results as {
    id: string; display_name: string; email: string; avatar_key: string | null; updated_at: number;
    role: CircleRole; joined_at: number; group_ids: string | null;
  }[];
  const items = records.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    email: canSeeEmails || row.id === actor.userId ? row.email : null,
    avatarUrl: row.avatar_key
      ? versionedMediaUrl(`/api/v1/circles/${circleId}/members/${row.id}/avatar`, row.updated_at)
      : null,
    role: row.role,
    joinedAt: row.joined_at,
    permissionGroupIds: row.group_ids ? row.group_ids.split(",") : [],
  }));
  return { items, total: (count?.results[0] as { total: number } | undefined)?.total };
}

function revokeMemberCircleIntegrationsStatements(
  db: D1Database,
  circleId: string,
  userId: string,
  timestamp: number,
): D1PreparedStatement[] {
  const circleIntegrationsSql = "SELECT id FROM circle_integrations WHERE circle_id = ?";
  return [
    db.prepare(
      `UPDATE circle_integration_authorization_codes SET used_at = ?
       WHERE user_id = ? AND used_at IS NULL AND integration_id IN (${circleIntegrationsSql})`,
    ).bind(timestamp, userId, circleId),
    db.prepare(
      `UPDATE circle_integration_tokens SET revoked_at = ?
       WHERE user_id = ? AND revoked_at IS NULL AND integration_id IN (${circleIntegrationsSql})`,
    ).bind(timestamp, userId, circleId),
    db.prepare(
      `UPDATE circle_integration_refresh_families SET revoked_at = ?
       WHERE user_id = ? AND revoked_at IS NULL AND integration_id IN (${circleIntegrationsSql})`,
    ).bind(timestamp, userId, circleId),
    db.prepare(
      `UPDATE circle_integration_user_grants SET revoked_at = ?
       WHERE user_id = ? AND revoked_at IS NULL AND integration_id IN (${circleIntegrationsSql})`,
    ).bind(timestamp, userId, circleId),
  ];
}

export async function leaveCircle(env: Bindings, context: UserCircleOperationContext) {
  const { circleId, actor } = context;
  const userId = actor.userId;
  const membership = await env.DB.prepare(
    `SELECT membership.role FROM circle_members membership
     JOIN circles circle ON circle.id = membership.circle_id
     WHERE membership.circle_id = ? AND membership.user_id = ? AND circle.status = 'active'`,
  ).bind(circleId, userId).first<{ role: CircleRole }>();
  if (!membership) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (membership.role === "owner" || membership.role === "admin") {
    await requireOtherAdministrator(env.DB, circleId, "最後の管理者は退出できません。");
  }
  const current = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM circle_members WHERE circle_id = ? AND user_id = ?").bind(circleId, userId),
    ...revokeMemberCircleIntegrationsStatements(env.DB, circleId, userId, current),
    ...auditStatements(env.DB, [{
      actorUserId: userId,
      circleId,
      action: "member.left",
      targetType: "user",
      targetId: userId,
      metadata: actor.auditMetadata,
    }]),
  ]);
  return { left: true };
}

export async function updateCircleMember(env: Bindings, context: AuthorizedCircleOperationContext, input: MemberUpdateInput) {
  const { circleId, actor, authorization } = context;
  const targetUserId = input.userId;
  const target = await manageableMember(env.DB, context, targetUserId);
  const wasAdmin = target.role === "owner" || target.role === "admin";
  const requestedRole = input.role as CircleRole | undefined;
  if (requestedRole) assertAssignableRole(authorization, requestedRole);
  const willBeAdmin = requestedRole ? requestedRole === "owner" || requestedRole === "admin" : wasAdmin;
  if (wasAdmin && !willBeAdmin) {
    await requireOtherAdministrator(env.DB, circleId, "最後の管理者の役割は変更できません。");
  }
  const permissionGroupIds = input.permissionGroupIds;
  if (permissionGroupIds) {
    assertAssignablePermissions(
      authorization,
      await permissionGroupPermissions(env.DB, circleId, permissionGroupIds),
    );
  }
  const statements: D1PreparedStatement[] = [];
  if (requestedRole) {
    statements.push(env.DB.prepare(
      "UPDATE circle_members SET role = ? WHERE circle_id = ? AND user_id = ?",
    ).bind(requestedRole, circleId, targetUserId));
  }
  if (permissionGroupIds) {
    statements.push(env.DB.prepare(
      "DELETE FROM member_permission_groups WHERE circle_id = ? AND user_id = ?",
    ).bind(circleId, targetUserId));
    for (const groupId of new Set(permissionGroupIds)) {
      statements.push(env.DB.prepare(
        `INSERT INTO member_permission_groups (circle_id, user_id, group_id, assigned_at)
         VALUES (?, ?, ?, ?)`,
      ).bind(circleId, targetUserId, groupId, now()));
    }
  }
  try {
    statements.push(...auditStatements(env.DB, [{
      actorUserId: actor.userId,
      circleId,
      action: "member.updated",
      targetType: "user",
      targetId: targetUserId,
      metadata: actor.auditMetadata,
    }]));
    await env.DB.batch(statements);
  } catch (error) {
    if (String(error).includes("LAST_ADMIN_REQUIRED")) {
      throw new ApiError(409, "LAST_ADMIN_REQUIRED", "最後の管理者の役割は変更できません。");
    }
    throw error;
  }
  return { updated: true };
}

export async function removeCircleMember(env: Bindings, context: AuthorizedCircleOperationContext, input: { userId: string }) {
  const { circleId, actor } = context;
  const targetUserId = input.userId;
  const target = await manageableMember(env.DB, context, targetUserId);
  if (target.role === "owner" || target.role === "admin") {
    await requireOtherAdministrator(env.DB, circleId, "最後の管理者は削除できません。");
  }
  try {
    const current = now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM circle_members WHERE circle_id = ? AND user_id = ?").bind(circleId, targetUserId),
      ...revokeMemberCircleIntegrationsStatements(env.DB, circleId, targetUserId, current),
      ...auditStatements(env.DB, [{
        actorUserId: actor.userId,
        circleId,
        action: "member.removed",
        targetType: "user",
        targetId: targetUserId,
        metadata: actor.auditMetadata,
      }]),
    ]);
  } catch (error) {
    if (String(error).includes("LAST_ADMIN_REQUIRED")) {
      throw new ApiError(409, "LAST_ADMIN_REQUIRED", "最後の管理者は削除できません。");
    }
    throw error;
  }
  return { removed: true };
}

export async function revokeCircleInvitation(env: Bindings, context: CircleOperationContext, input: { invitationId: string }) {
  const { circleId, actor } = context;
  const result = await env.DB.prepare(
    "UPDATE invitations SET revoked_at = ? WHERE id = ? AND circle_id = ? AND revoked_at IS NULL",
  ).bind(now(), input.invitationId, circleId).run();
  if (result.meta.changes === 0) throw new ApiError(404, "INVITATION_NOT_FOUND", "招待が見つかりません。");
  await audit(env.DB, { actorUserId: actor.userId, circleId, action: "invitation.revoked", targetType: "invitation", targetId: String(input.invitationId), metadata: actor.auditMetadata });
  return { revoked: true };
}

async function manageableMember(db: D1Database, context: AuthorizedCircleOperationContext, userId: string) {
  const [members, groups] = await db.batch([
    db.prepare("SELECT role FROM circle_members WHERE circle_id = ? AND user_id = ?").bind(context.circleId, userId),
    db.prepare(memberGroupPermissionsSql).bind(context.circleId, userId),
  ]);
  const target = (members!.results as { role: CircleRole }[])[0];
  if (!target) throw new ApiError(404, "MEMBER_NOT_FOUND", "メンバーが見つかりません。");
  assertManageableRole(context.authorization, target.role);
  const targetGroupPermissions = (groups!.results as { permission: Permission }[]).map(row => row.permission);
  assertAssignablePermissions(context.authorization, permissionsForRole(target.role, targetGroupPermissions));
  return target;
}

async function requireOtherAdministrator(db: D1Database, circleId: string, message: string): Promise<void> {
  const administrators = await db.prepare(
    `SELECT COUNT(*) AS count FROM circle_members m JOIN users u ON u.id = m.user_id
     WHERE m.circle_id = ? AND m.role IN ('owner', 'admin') AND u.status = 'active'`,
  ).bind(circleId).first<{ count: number }>();
  if ((administrators?.count ?? 0) <= 1) throw new ApiError(409, "LAST_ADMIN_REQUIRED", message);
}
