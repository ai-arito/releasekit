import { auditStatements, type AuditInput } from "./db";
import { now } from "./crypto";
import { DEFAULT_MEMBER_PERMISSIONS } from "./permissions";
import { consumeCircleCreationQuota } from "./sending-limits";

export function newCircleStatements(
  db: D1Database,
  { circleId, groupId, ownerId, name, current }: { circleId: string; groupId: string; ownerId: string; name: string; current: number },
): D1PreparedStatement[] {
  return [
    db.prepare(
      `INSERT INTO circles (id, name, status, created_at, updated_at)
       VALUES (?, ?, 'active', ?, ?)`,
    ).bind(circleId, name, current, current),
    db.prepare(
      `INSERT INTO circle_entitlements (circle_id, updated_at)
       VALUES (?, ?)`,
    ).bind(circleId, current),
    db.prepare(
      "INSERT INTO circle_members (circle_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
    ).bind(circleId, ownerId, current),
    db.prepare(
      `INSERT INTO permission_groups
        (id, circle_id, name, description, is_default, is_system, created_at, updated_at)
       VALUES (?, ?, '基本', '新規参加者に自動で割り当てる標準グループ', 1, 1, ?, ?)`,
    ).bind(groupId, circleId, current, current),
    ...DEFAULT_MEMBER_PERMISSIONS.map((permission) => db.prepare(
      "INSERT INTO permission_group_permissions (group_id, permission) VALUES (?, ?)",
    ).bind(groupId, permission)),
  ];
}

export async function createCircle(
  db: D1Database,
  userId: string,
  input: { name: string; allowedEmailDomains: readonly string[] },
  metadata?: AuditInput["metadata"],
): Promise<string> {
  await consumeCircleCreationQuota(db, userId);
  const current = now();
  const circleId = crypto.randomUUID();
  const groupId = crypto.randomUUID();
  const statements = newCircleStatements(db, { circleId, groupId, ownerId: userId, name: input.name, current });
  for (const allowedDomain of new Set(input.allowedEmailDomains)) {
    statements.push(
      db.prepare("INSERT INTO circle_email_domains (circle_id, domain) VALUES (?, ?)")
        .bind(circleId, allowedDomain),
    );
  }
  statements.push(...auditStatements(db, [{
    actorUserId: userId, circleId, action: "circle.created", targetType: "circle", targetId: circleId, metadata,
  }]));
  await db.batch(statements);
  return circleId;
}
