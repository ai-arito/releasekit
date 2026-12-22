import { SENSITIVE_ACTIONS, type SensitiveAction } from "../../shared/account-types";
export type { SensitiveAction } from "../../shared/account-types";
import { z } from "zod";
import type { SessionRow } from "../types";
import { now, randomToken, sha256 } from "./crypto";
import { EMAIL_CHANGE_REVERT_DAYS } from "./email";
import { ApiError } from "./http";

export const sensitiveActionSchema = z.enum(SENSITIVE_ACTIONS);

export type ReauthenticationMethod = "passkey" | "email_code";

const AUTHORIZATION_TTL_MINUTES = 2;

const EMAIL_CODE_REAUTHENTICATION_WINDOW_MS = 30 * 60_000;

export function emailCodeWindow(db: D1Database, session: SessionRow, current = now()) {
  if (session.authentication_method === null || session.authentication_method === "passkey") return null;
  const until = session.created_at + EMAIL_CODE_REAUTHENTICATION_WINDOW_MS;
  if (until <= current) return null;
  const reverted = db.prepare(
    `SELECT 1 AS present FROM email_change_requests
     WHERE user_id = ? AND reverted_at > ? AND restored_at IS NULL LIMIT 1`,
  ).bind(session.user_id, current - EMAIL_CHANGE_REVERT_DAYS * 24 * 60 * 60_000);
  return { reverted, until };
}

export async function passkeyAddByEmailCodeUntil(db: D1Database, session: SessionRow, current = now()): Promise<number | null> {
  const window = emailCodeWindow(db, session, current);
  return window && !await window.reverted.first() ? window.until : null;
}

export async function issueSensitiveActionAuthorization(
  db: D1Database,
  input: { userId: string; sessionId: string; action: SensitiveAction; method: ReauthenticationMethod },
): Promise<{ authorization: string; expiresInSeconds: number }> {
  const authorization = randomToken(32);
  const current = now();
  const expiresInSeconds = AUTHORIZATION_TTL_MINUTES * 60;
  await db.prepare(
    `INSERT INTO sensitive_action_authorizations
      (token_hash, user_id, session_id, action, method, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    await sha256(authorization),
    input.userId,
    input.sessionId,
    input.action,
    input.method,
    current,
    current + expiresInSeconds * 1000,
  ).run();
  return { authorization, expiresInSeconds };
}

export async function consumeSensitiveActionAuthorization(
  db: D1Database,
  input: {
    authorization: string;
    userId: string;
    sessionId: string;
    action: SensitiveAction;
  },
): Promise<ReauthenticationMethod> {
  const current = now();
  const consumed = await db.prepare(
    `UPDATE sensitive_action_authorizations
     SET consumed_at = ?
     WHERE token_hash = ? AND user_id = ? AND session_id = ? AND action = ?
       AND consumed_at IS NULL AND expires_at > ?
     RETURNING method`,
  ).bind(
    current,
    await sha256(input.authorization),
    input.userId,
    input.sessionId,
    input.action,
    current,
  ).first<{ method: ReauthenticationMethod }>();
  if (!consumed) {
    throw new ApiError(401, "REAUTHENTICATION_REQUIRED", "もう一度本人確認を行ってください。");
  }
  return consumed.method;
}
