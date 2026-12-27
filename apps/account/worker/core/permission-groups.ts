import { z } from "zod";
import type { Bindings } from "../types";
import type { AuthorizedCircleOperationContext } from "./circle-operations";
import { now } from "./crypto";
import { audit } from "./db";
import { ApiError } from "./http";
import { PERMISSIONS, assertAssignablePermissions, invitationPermissionGroupPermissions, permissionGroupPermissions, permissionsImpliedBy, type CircleAuthorization, type Permission } from "./permissions";

export const permissionGroupFieldsSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).default(""),
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
  default: z.boolean().default(false),
});
export type PermissionGroupInput = z.infer<typeof permissionGroupFieldsSchema>;

function expandedPermissions(input: readonly Permission[]): Permission[] {
  const result = new Set<Permission>();
  for (const permission of input) {
    for (const expanded of permissionsImpliedBy(permission)) result.add(expanded);
  }
  return [...result];
}

export function assertPermissionGroupAssignable(authorization: CircleAuthorization, input: PermissionGroupInput): Permission[] {
  const permissions = expandedPermissions(input.permissions);
  assertAssignablePermissions(authorization, permissions);
  return permissions;
}

export function createPermissionGroup(env: Bindings, context: AuthorizedCircleOperationContext, input: PermissionGroupInput) {
  return savePermissionGroup(env, context, null, input);
}

export function updatePermissionGroup(env: Bindings, context: AuthorizedCircleOperationContext, input: PermissionGroupInput & { groupId: string }) {
  return savePermissionGroup(env, context, input.groupId, input);
}

async function savePermissionGroup(env: Bindings, context: AuthorizedCircleOperationContext, existingGroupId: string | null, input: PermissionGroupInput) {
  const { circleId, actor, authorization } = context;
  const creating = existingGroupId === null;
  const groupId = existingGroupId ?? crypto.randomUUID();
  if (!creating) await requireEditableGroup(env, context, groupId, "update");
  const current = now();
  const makeDefault = Boolean(input.default);
  const statements: D1PreparedStatement[] = [];
  if (makeDefault) {
    assertAssignablePermissions(authorization, await invitationPermissionGroupPermissions(env.DB, circleId, null));
    statements.push(env.DB.prepare("UPDATE permission_groups SET is_default = 0 WHERE circle_id = ?")
      .bind(circleId));
  }
  if (creating) {
    statements.push(env.DB.prepare(
      `INSERT INTO permission_groups
        (id, circle_id, name, description, is_default, is_system, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    ).bind(groupId, circleId, input.name, input.description, makeDefault ? 1 : 0, current, current));
  } else {
    statements.push(
      env.DB.prepare(
        `UPDATE permission_groups SET name = ?, description = ?, is_default = ?, updated_at = ?
         WHERE id = ? AND circle_id = ?`,
      ).bind(input.name, input.description, makeDefault ? 1 : 0, current, groupId, circleId),
      env.DB.prepare("DELETE FROM permission_group_permissions WHERE group_id = ?").bind(groupId),
    );
  }
  const permissions = assertPermissionGroupAssignable(authorization, input);
  for (const permission of permissions) {
    statements.push(env.DB.prepare(
      "INSERT INTO permission_group_permissions (group_id, permission) VALUES (?, ?)",
    ).bind(groupId, permission));
  }
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE")) {
      throw new ApiError(409, "GROUP_NAME_TAKEN", "同じ名前の権限グループがあります。");
    }
    throw error;
  }
  await audit(env.DB, {
    actorUserId: actor.userId,
    circleId,
    action: creating ? "permission_group.created" : "permission_group.updated",
    targetType: "permission_group",
    targetId: groupId,
    metadata: actor.auditMetadata,
  });
  return creating ? { id: groupId } : { updated: true };
}

async function requireEditableGroup(env: Bindings, { circleId, authorization }: AuthorizedCircleOperationContext, groupId: string, action: "update" | "delete") {
  const group = await env.DB.prepare(
    "SELECT is_system, is_default FROM permission_groups WHERE id = ? AND circle_id = ?",
  ).bind(groupId, circleId).first<{ is_system: number; is_default: number }>();
  if (!group) throw new ApiError(404, "GROUP_NOT_FOUND", "権限グループが見つかりません。");
  if (group.is_system) {
    throw new ApiError(409, "SYSTEM_GROUP_REQUIRED", "システム権限グループは変更・削除できません。");
  }
  if (action === "delete" && group.is_default) {
    throw new ApiError(409, "DEFAULT_GROUP_REQUIRED", "標準グループを変更してから削除してください。");
  }
  assertAssignablePermissions(authorization, await permissionGroupPermissions(env.DB, circleId, [groupId]));
}

export async function deletePermissionGroup(env: Bindings, context: AuthorizedCircleOperationContext, input: { groupId: string }) {
  const { circleId, actor } = context;
  const groupId = input.groupId;
  await requireEditableGroup(env, context, groupId, "delete");
  await env.DB.prepare("DELETE FROM permission_groups WHERE id = ? AND circle_id = ?")
    .bind(groupId, circleId).run();
  await audit(env.DB, {
    actorUserId: actor.userId,
    circleId,
    action: "permission_group.deleted",
    targetType: "permission_group",
    targetId: groupId,
    metadata: actor.auditMetadata,
  });
  return { deleted: true };
}
