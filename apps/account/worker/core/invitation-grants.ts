import { ADMIN_ROLE_SUMMARY, permissionSummaryLines } from "../../shared/permission-summary";

export type InvitationGrantGroup = {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  summary: string[];
};

export async function invitationGrantGroups(
  db: D1Database,
  circleId: string,
  permissionGroupId: string | null,
): Promise<InvitationGrantGroup[]> {
  const rows = await db.prepare(
    `SELECT g.id, g.name, g.description, g.is_default, p.permission
     FROM permission_groups g
     LEFT JOIN permission_group_permissions p ON p.group_id = g.id
     WHERE g.circle_id = ? AND (g.is_default = 1 OR g.id = ?)
     ORDER BY g.is_default DESC, g.name COLLATE NOCASE`,
  ).bind(circleId, permissionGroupId).all<{
    id: string; name: string; description: string; is_default: number; permission: string | null;
  }>();
  const groups = new Map<string, { id: string; name: string; description: string; isDefault: boolean; permissions: string[] }>();
  for (const row of rows.results) {
    const group = groups.get(row.id) ?? {
      id: row.id, name: row.name, description: row.description, isDefault: Boolean(row.is_default), permissions: [],
    };
    if (row.permission) group.permissions.push(row.permission);
    groups.set(row.id, group);
  }
  return [...groups.values()].map(({ permissions, ...group }) => ({ ...group, summary: permissionSummaryLines(permissions) }));
}

export function invitationGrantLines(role: "admin" | "member", groups: readonly InvitationGrantGroup[]): string[] {
  if (role === "admin") return [`管理者：${ADMIN_ROLE_SUMMARY}`];
  if (groups.length === 0) return ["権限グループが割り当てられるまで、できる操作はありません。"];
  return groups.map((group) => `${group.name}（${group.summary.length > 0 ? group.summary.join("、") : "できる操作はありません"}）`);
}
