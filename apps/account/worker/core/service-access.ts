import type { CircleRole } from "../types";
import { now } from "./crypto";
import { ApiError } from "./http";
import { permissionsForRole, type Permission } from "./permissions";
import type { WorkLanguageRow } from "./work-languages";

export type CirclePermissionRow = { id: string; name: string; icon_key: string | null; updated_at: number; role: CircleRole; permission: Permission | null };
export type WorkAuthorizationRow = WorkLanguageRow & { id: string; circle_id: string; name: string; icon_key: string | null; updated_at: number };
export type AccountRow = {
  id: string; email: string; display_name: string; avatar_key: string | null;
  updated_at: number; theme: "system" | "light" | "dark"; developer_mode: number;
};

type WorkSelection = "all" | "none" | { workId: string };

export function authorizationStatements(
  db: D1Database,
  identity: { userId: string } | { tokenHash: string; current: number },
  circleIds: readonly string[] | null = null,
  workSelection: WorkSelection = "all",
  requireExternalIntegrations = false,
) {
  const ids = circleIds === null ? null : JSON.stringify([...new Set(circleIds)]);
  const restrictProject = ids === null && typeof workSelection === "object";
  const circleFilter = restrictProject
    ? " AND circle.id = (SELECT circle_id FROM works WHERE id = ? AND status = 'active')"
    : ids === null ? "" : " AND circle.id IN (SELECT value FROM json_each(?))";
  const workFilter = ids === null ? "" : " AND work.circle_id IN (SELECT value FROM json_each(?))";
  const workSelectionFilter = workSelection === "all" ? "" : workSelection === "none" ? " AND 0" : " AND work.id = ?";
  const values = ids === null ? [] : [ids];
  const member = "userId" in identity ? "?" : `(
    SELECT user_id FROM sessions WHERE token_hash = ? AND revoked_at IS NULL
      AND expires_at > ? AND absolute_expires_at > ?
  )`;
  const bindings = "userId" in identity ? [identity.userId] : [identity.tokenHash, identity.current, identity.current];
  const entitlement = requireExternalIntegrations
    ? "JOIN circle_entitlements ce ON ce.circle_id = circle.id AND ce.external_integrations_enabled = 1"
    : "";
  return [
    db.prepare(
      `SELECT circle.id, circle.name, circle.icon_key, circle.updated_at, membership.role, permission.permission
       FROM circle_members membership
       JOIN circles circle ON circle.id = membership.circle_id AND circle.status = 'active'
       ${entitlement}
       LEFT JOIN member_permission_groups assigned
         ON assigned.circle_id = membership.circle_id AND assigned.user_id = membership.user_id
       LEFT JOIN permission_group_permissions permission ON permission.group_id = assigned.group_id
       WHERE membership.user_id = ${member}${circleFilter}
       ORDER BY circle.name COLLATE NOCASE, permission.permission`,
    ).bind(...bindings, ...(restrictProject ? [workSelection.workId] : values)),
    db.prepare(
      `SELECT work.id, work.circle_id, work.name, work.icon_key, work.updated_at, work.primary_locale, work.enabled_locales_json
       FROM works work JOIN circles circle ON circle.id = work.circle_id AND circle.status = 'active'
       JOIN circle_members membership ON membership.circle_id = work.circle_id AND membership.user_id = ${member}
       ${entitlement}
       WHERE work.status = 'active'${workFilter}${workSelectionFilter}
       ORDER BY circle.name COLLATE NOCASE, work.name COLLATE NOCASE`,
    ).bind(...bindings, ...values, ...(typeof workSelection === "object" ? [workSelection.workId] : [])),
  ];
}

export async function loadAuthorizationRows(
  db: D1Database,
  userId: string,
  sessionId: string | null,
  circleIds: readonly string[] | null = null,
  workSelection: WorkSelection = "all",
  requireExternalIntegrations = false,
) {
  const accountQuery = sessionId === null
    ? db.prepare("SELECT id, email, display_name, avatar_key, updated_at, theme, developer_mode FROM users WHERE id = ? AND status = 'active'").bind(userId)
    : db.prepare(
      `SELECT user.id, user.email, user.display_name, user.avatar_key, user.updated_at, user.theme, user.developer_mode
       FROM users user JOIN sessions session ON session.user_id = user.id
       WHERE user.id = ? AND user.status = 'active' AND session.id = ?
         AND session.revoked_at IS NULL AND session.expires_at > ? AND session.absolute_expires_at > ?`,
    ).bind(userId, sessionId, now(), now());
  const [accounts, permissions, works] = await db.batch([
    accountQuery,
    ...authorizationStatements(db, { userId }, circleIds, workSelection, requireExternalIntegrations),
  ]);
  const account = (accounts!.results as AccountRow[])[0];
  if (!account) throw new ApiError(401, "AUTHENTICATION_REQUIRED", sessionId === null ? "アカウントを利用できません。" : "ログインしてください。");
  return { account, permissionRows: permissions!.results as CirclePermissionRow[], workRows: works!.results as WorkAuthorizationRow[] };
}

export function circleAuthorizations(rows: readonly CirclePermissionRow[]) {
  const groups = new Map<string, { id: string; name: string; iconKey: string | null; updatedAt: number; role: CircleRole; permissions: Permission[] }>();
  for (const row of rows) {
    const circle = groups.get(row.id) ?? { id: row.id, name: row.name, iconKey: row.icon_key, updatedAt: row.updated_at, role: row.role, permissions: [] };
    if (row.permission && !circle.permissions.includes(row.permission)) circle.permissions.push(row.permission);
    groups.set(row.id, circle);
  }
  return new Map([...groups.values()].map(circle => [circle.id, {
    ...circle, permissions: permissionsForRole(circle.role, circle.permissions),
  }]));
}

export function circleServiceAccess<P extends Permission>(rows: readonly CirclePermissionRow[], vocabulary: readonly P[]) {
  return new Map([...circleAuthorizations(rows).values()].map(circle => {
    const permissions = circle.permissions;
    const ordered = circle.role === "member" ? [...permissions] : vocabulary;
    return [circle.id, { id: circle.id, name: circle.name, iconKey: circle.iconKey, updatedAt: circle.updatedAt, role: circle.role,
      permissions: ordered.filter((permission): permission is P => vocabulary.includes(permission as P) && permissions.has(permission)),
      canViewWorks: permissions.has("work.view") }];
  }));
}

export function integrationServicePermissions<P extends Permission>(permissions: readonly P[], allowedWorkIds: readonly string[] | null): P[] {
  return permissions.filter(permission => allowedWorkIds === null || permission !== "clip.circle.settings.manage");
}
