import type { Context } from "hono";
import type { AppEnv, CircleMembershipRow, CircleRole } from "../types";
import { ADMIN_DEFAULT_PERMISSIONS, PERMISSIONS, PERMISSION_IMPLICATIONS, type Permission } from "../../shared/permissions";
import { ApiError } from "./http";
export { PERMISSIONS, CLIP_PERMISSIONS, CLIP_SERVICE_PERMISSIONS, DEFAULT_MEMBER_PERMISSIONS, type Permission } from "../../shared/permissions";

export type CircleAuthorization = {
  role: CircleRole | null;
  permissions: ReadonlySet<Permission>;
};

export function assertAssignableRole(
  authorization: CircleAuthorization,
  role: CircleRole,
): void {
  if (role === "owner" && authorization.role !== "owner") {
    throw new ApiError(403, "OWNER_ROLE_REQUIRED", "オーナーだけが新しいオーナーを指定できます。");
  }
  if (role === "admin" && authorization.role !== "owner" && authorization.role !== "admin") {
    throw new ApiError(403, "ADMIN_ROLE_REQUIRED", "管理者だけが管理者を指定できます。");
  }
}

export function assertManageableRole(
  authorization: CircleAuthorization,
  role: CircleRole,
): void {
  if (role === "owner" && authorization.role !== "owner") {
    throw new ApiError(403, "OWNER_ROLE_REQUIRED", "オーナーはオーナーだけが変更できます。");
  }
  if (role === "admin" && authorization.role !== "owner" && authorization.role !== "admin") {
    throw new ApiError(403, "ADMIN_ROLE_REQUIRED", "管理者は管理者だけが変更できます。");
  }
}

export function assertAssignablePermissions(
  authorization: CircleAuthorization,
  permissions: Iterable<Permission>,
): void {
  for (const permission of permissions) {
    if (!authorization.permissions.has(permission)) {
      throw new ApiError(
        403,
        "PERMISSION_ESCALATION",
        "自分が持っていない権限は付与できません。",
        { permission },
      );
    }
  }
}

export async function permissionGroupPermissions(
  db: D1Database,
  circleId: string,
  groupIds: readonly string[],
): Promise<Set<Permission>> {
  const unique = [...new Set(groupIds)];
  if (unique.length === 0) return new Set();
  const placeholders = unique.map(() => "?").join(",");
  const groups = await db.prepare(
    `SELECT group_row.id, permission.permission
     FROM permission_groups group_row
     LEFT JOIN permission_group_permissions permission ON permission.group_id = group_row.id
     WHERE group_row.circle_id = ? AND group_row.id IN (${placeholders})`,
  ).bind(circleId, ...unique).all<{ id: string; permission: Permission | null }>();
  if (new Set(groups.results.map((row) => row.id)).size !== unique.length) {
    throw new ApiError(422, "INVALID_PERMISSION_GROUP", "権限グループを確認してください。");
  }
  return new Set(groups.results.flatMap((row) => row.permission ? [row.permission] : []));
}

export async function invitationPermissionGroupIds(
  db: D1Database,
  circleId: string,
  permissionGroupId: string | null,
): Promise<string[]> {
  const defaults = await db.prepare(
    "SELECT id FROM permission_groups WHERE circle_id = ? AND is_default = 1",
  ).bind(circleId).all<{ id: string }>();
  return [...new Set([...defaults.results.map((row) => row.id), ...(permissionGroupId ? [permissionGroupId] : [])])];
}

export async function invitationPermissionGroupPermissions(
  db: D1Database,
  circleId: string,
  permissionGroupId: string | null,
): Promise<Set<Permission>> {
  return permissionGroupPermissions(db, circleId, await invitationPermissionGroupIds(db, circleId, permissionGroupId));
}

function membershipStatement(db: D1Database, userId: string, circleId: string): D1PreparedStatement {
  return db.prepare(
    `SELECT m.circle_id, m.user_id, m.role, m.joined_at
     FROM circle_members m
     JOIN circles c ON c.id = m.circle_id
     JOIN users u ON u.id = m.user_id AND u.status = 'active'
     WHERE m.circle_id = ? AND m.user_id = ? AND c.status = 'active'`,
  ).bind(circleId, userId);
}

export async function permissionsForUser(
  db: D1Database,
  userId: string,
  circleId: string,
): Promise<{ role: CircleRole; permissions: Set<Permission> }> {
  return (await permissionBatch(db, userId, circleId, [])).authorization;
}

export async function permissionBatch(
  db: D1Database, userId: string, circleId: string, reads: D1PreparedStatement[], permission?: Permission,
) {
  const { authorization, results } = await optionalMembershipBatch(db, userId, circleId, reads);
  if (!authorization) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (permission && !authorization.permissions.has(permission)) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return { authorization, results };
}

export async function optionalMembershipBatch(
  db: D1Database, userId: string, circleId: string, reads: D1PreparedStatement[],
) {
  const [memberships, groups, ...results] = await db.batch([
    membershipStatement(db, userId, circleId),
    db.prepare(memberGroupPermissionsSql).bind(circleId, userId),
    ...reads,
  ]);
  const membership = (memberships!.results as CircleMembershipRow[])[0];
  if (!membership) return { authorization: null, results };
  const groupPermissions = (groups!.results as { permission: Permission }[]).map(row => row.permission);
  const permissions = permissionsForRole(membership.role, groupPermissions);
  return { authorization: { role: membership.role, permissions }, results };
}

export function permissionsForRole(role: CircleRole, groupPermissions: readonly Permission[]): Set<Permission> {
  if (role === "owner") return new Set(PERMISSIONS);
  const permissions = new Set(groupPermissions);
  if (role === "admin") {
    for (const permission of ADMIN_DEFAULT_PERMISSIONS) permissions.add(permission);
  }
  return permissions;
}

export const memberGroupPermissionsSql = `SELECT DISTINCT pgp.permission
     FROM member_permission_groups mpg
     JOIN permission_group_permissions pgp ON pgp.group_id = mpg.group_id
     WHERE mpg.circle_id = ? AND mpg.user_id = ?`;

export async function permissionsFor(
  c: Context<AppEnv>,
  circleId: string,
): Promise<{ role: CircleRole; permissions: Set<Permission> }> {
  return permissionsForUser(c.env.DB, c.get("user").id, circleId);
}

export async function requirePermissionForUser(
  db: D1Database,
  userId: string,
  circleId: string,
  permission: Permission,
): Promise<{ role: CircleRole; permissions: Set<Permission> }> {
  const authorization = await permissionsForUser(db, userId, circleId);
  if (!authorization.permissions.has(permission)) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return authorization;
}

export async function requirePermission(
  c: Context<AppEnv>,
  circleId: string,
  permission: Permission,
): Promise<{ role: CircleRole; permissions: Set<Permission> }> {
  const authorization = await permissionsFor(c, circleId);
  if (!authorization.permissions.has(permission)) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return authorization;
}

export function permissionsImpliedBy(permission: Permission): Permission[] {
  return [permission, ...PERMISSION_IMPLICATIONS[permission]];
}
