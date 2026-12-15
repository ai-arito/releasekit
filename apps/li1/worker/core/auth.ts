import type { Context, MiddlewareHandler } from "hono";
import { accountAuthorization } from "./account";
import { now, randomToken, sha256 } from "./crypto";
import {
  ApiError,
  clearSessionCookie,
  readCookie,
  SESSION_COOKIE,
  writeSessionCookie,
} from "./http";
import type { AccountAuthorization, AppEnv, Bindings, SessionRow } from "../types";

export async function resolveSession(c: Context<AppEnv>): Promise<SessionRow | null> {
  const rawToken = readCookie(c, SESSION_COOKIE);
  if (!rawToken) return null;
  return c.env.DB.prepare(
    `SELECT id, user_id, account_session_id, token_hash, created_at, expires_at, revoked_at
     FROM sessions
     WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
  ).bind(await sha256(rawToken), now()).first<SessionRow>();
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await resolveSession(c);
  if (!session) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "ログインしてください。");
  c.set("session", session);
  await next();
};

const DAY = 24 * 60 * 60_000;

function sessionPolicy(env: Bindings): { ttl: number; maxLifetime: number } {
  return {
    ttl: Number.parseInt(env.SESSION_TTL_DAYS, 10) * DAY,
    maxLifetime: Number.parseInt(env.SESSION_MAX_LIFETIME_DAYS, 10) * DAY,
  };
}

async function renewSession(c: Context<AppEnv>, session: SessionRow): Promise<void> {
  const token = readCookie(c, SESSION_COOKIE);
  const { ttl, maxLifetime } = sessionPolicy(c.env);
  const current = now();
  const expiresAt = Math.min(current + ttl, session.created_at + maxLifetime);
  if (!token || expiresAt - session.expires_at < DAY) return;
  const renewed = await c.env.DB.prepare(
    "UPDATE sessions SET expires_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at < ?",
  ).bind(expiresAt, session.id, expiresAt).run();
  if (renewed.meta.changes !== 1) return;
  session.expires_at = expiresAt;
  writeSessionCookie(c, token, Math.floor((expiresAt - current) / 1000));
}

export async function createSession(
  c: Context<AppEnv>,
  input: { userId: string; accountSessionId: string },
): Promise<SessionRow> {
  const token = randomToken(32);
  const current = now();
  const { ttl, maxLifetime } = sessionPolicy(c.env);
  const session: SessionRow = {
    id: crypto.randomUUID(),
    user_id: input.userId,
    account_session_id: input.accountSessionId,
    token_hash: await sha256(token),
    created_at: current,
    expires_at: current + Math.min(ttl, maxLifetime),
    revoked_at: null,
  };
  await c.env.DB.prepare(
    `INSERT INTO sessions
      (id, user_id, account_session_id, token_hash, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  ).bind(
    session.id,
    session.user_id,
    session.account_session_id,
    session.token_hash,
    session.created_at,
    session.expires_at,
  ).run();
  writeSessionCookie(c, token, Math.floor((session.expires_at - current) / 1000));
  return session;
}

export async function authorizationForSession(c: Context<AppEnv>): Promise<AccountAuthorization> {
  const session = c.get("session");
  let authorization: AccountAuthorization;
  try {
    authorization = await accountAuthorization(c.env, {
      userId: session.user_id,
      accountSessionId: session.account_session_id,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await c.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
        .bind(now(), session.id)
        .run();
      clearSessionCookie(c);
    }
    throw error;
  }
  await renewSession(c, session);
  return authorization;
}
