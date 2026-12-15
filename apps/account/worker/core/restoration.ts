import type { Context } from "hono";
import type { AppEnv, AuthenticationMethod } from "../types";
import { now, randomToken, sha256 } from "./crypto";
import { ACCOUNT_DELETION_RETENTION_DAYS } from "./deletion";
import { writeAccountRestorationCookie } from "./http";

const RETENTION_MS = ACCOUNT_DELETION_RETENTION_DAYS * 24 * 60 * 60_000;
const TICKET_LIFETIME_SECONDS = 10 * 60;

export const ACCOUNT_RESTORATION_PATH = "/account/restore";

export function deletesAt(deletionRequestedAt: number): number {
  return deletionRequestedAt + RETENTION_MS;
}

export async function startAccountRestoration(
  c: Context<AppEnv>,
  input: {
    userId: string;
    authenticationMethod: AuthenticationMethod;
    returnTo: string | null;
    invitationId: string | null;
  },
): Promise<string> {
  const token = randomToken(32);
  const current = now();
  await c.env.DB.prepare(
    `INSERT INTO account_restoration_tickets
      (token_hash, user_id, authentication_method, return_to, invitation_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    await sha256(token),
    input.userId,
    input.authenticationMethod,
    input.returnTo,
    input.invitationId,
    current,
    current + TICKET_LIFETIME_SECONDS * 1_000,
  ).run();
  writeAccountRestorationCookie(c, token, TICKET_LIFETIME_SECONDS);
  return ACCOUNT_RESTORATION_PATH;
}

export type RestorableCircleRow = {
  id: string;
  name: string;
  deletion_requested_at: number;
};

export function restorableCirclesStatement(db: D1Database, userId: string, circleId?: string): D1PreparedStatement {
  return db.prepare(
    `SELECT circle.id, circle.name, circle.deletion_requested_at
     FROM circles circle
     JOIN circle_members membership ON membership.circle_id = circle.id
     WHERE membership.user_id = ?
       AND circle.status = 'deletion_requested'
       AND circle.deletion_requested_at IS NOT NULL
       AND (
         membership.role = 'owner'
         OR EXISTS (
           SELECT 1
           FROM member_permission_groups assignment
           JOIN permission_group_permissions grant_row ON grant_row.group_id = assignment.group_id
           WHERE assignment.circle_id = circle.id
             AND assignment.user_id = membership.user_id
             AND grant_row.permission = 'circle.delete'
         )
       )
       ${circleId === undefined ? "" : "AND circle.id = ?"}
     ORDER BY circle.deletion_requested_at DESC, circle.name COLLATE NOCASE`,
  ).bind(...(circleId === undefined ? [userId] : [userId, circleId]));
}

export function circlesDeletedWithAccountStatement(db: D1Database, userId: string): D1PreparedStatement {
  return db.prepare(
    `SELECT circle.id, circle.name
     FROM circles circle
     JOIN circle_members membership ON membership.circle_id = circle.id AND membership.user_id = ?
     JOIN users account ON account.id = membership.user_id
     WHERE circle.status = 'deletion_requested'
       AND account.deletion_requested_at IS NOT NULL
       AND circle.deletion_requested_at = account.deletion_requested_at
     ORDER BY circle.name COLLATE NOCASE`,
  ).bind(userId);
}
