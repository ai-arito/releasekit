import { authorizationStatements, type loadAuthorizationRows } from "./service-access";
import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv, AuthenticationMethod, Bindings, SessionRow, UserRow } from "../types";
import { now, randomToken, sha256 } from "./crypto";
import { browserName } from "./email";
import {
  ApiError,
  readCookie,
  SESSION_COOKIE,
  clearThemeCookie,
  writeLastAuthenticationMethodCookie,
  writeSessionCookie,
  writeThemeCookie,
} from "./http";

type AuthJoinRow = UserRow & {
  session_id: string;
  session_user_id: string;
  session_token_hash: string;
  session_device_name: string;
  session_user_agent: string;
  session_country: string | null;
  session_created_at: number;
  session_last_used_at: number;
  session_expires_at: number;
  session_absolute_expires_at: number;
  session_revoked_at: number | null;
  session_authentication_method: AuthenticationMethod | null;
};

const DAY_MS = 24 * 60 * 60_000;
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60_000;

type SessionLifetimeEnv = Pick<Bindings, "DB" | "SESSION_TTL_DAYS">;

function sessionIdleTtlMs(env: Pick<Bindings, "SESSION_TTL_DAYS">): number {
  return Number.parseInt(env.SESSION_TTL_DAYS, 10) * DAY_MS;
}

export async function touchSession(
  env: SessionLifetimeEnv,
  input: { userId: string; sessionId: string },
): Promise<void> {
  const current = now();
  await env.DB.prepare(
    `UPDATE sessions
     SET last_used_at = ?, expires_at = MIN(?, absolute_expires_at)
     WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ? AND last_used_at <= ?`,
  ).bind(
    current,
    current + sessionIdleTtlMs(env),
    input.sessionId,
    input.userId,
    current,
    current - SESSION_TOUCH_INTERVAL_MS,
  ).run();
}

function toSession(row: AuthJoinRow): SessionRow {
  return {
    id: row.session_id,
    user_id: row.session_user_id,
    token_hash: row.session_token_hash,
    device_name: row.session_device_name,
    user_agent: row.session_user_agent,
    country: row.session_country,
    created_at: row.session_created_at,
    last_used_at: row.session_last_used_at,
    expires_at: row.session_expires_at,
    absolute_expires_at: row.session_absolute_expires_at,
    revoked_at: row.session_revoked_at,
    authentication_method: row.session_authentication_method,
  };
}

type ServiceRows = Awaited<ReturnType<typeof loadAuthorizationRows>>;

export async function resolveSession(c: Context<AppEnv>, withAccess = false): Promise<{ user: UserRow; session: SessionRow } | null> {
  const rawToken = readCookie(c, SESSION_COOKIE);
  if (!rawToken) return null;
  const tokenHash = await sha256(rawToken);
  const current = now();
  const statement = c.env.DB.prepare(
    `SELECT
      u.*,
      s.id AS session_id,
      s.user_id AS session_user_id,
      s.token_hash AS session_token_hash,
      s.device_name AS session_device_name,
      s.user_agent AS session_user_agent,
      s.country AS session_country,
      s.created_at AS session_created_at,
      s.last_used_at AS session_last_used_at,
      s.expires_at AS session_expires_at,
      s.absolute_expires_at AS session_absolute_expires_at,
      s.revoked_at AS session_revoked_at,
      s.authentication_method AS session_authentication_method
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?
       AND s.revoked_at IS NULL
       AND s.expires_at > ?
       AND s.absolute_expires_at > ?
       AND u.status = 'active'`,
  ).bind(tokenHash, current, current);
  let row: AuthJoinRow | null;
  if (withAccess) {
    const workId = /^\/api\/v1\/(?:clip\/projects|banner\/works)\/([a-f0-9-]+)(?:\/|$)/iu.exec(c.req.path)?.[1];
    const circleId = /^\/api\/v1\/banner\/circles\/([a-f0-9-]+)\/note$/iu.exec(c.req.path)?.[1];
    const [sessions, permissions, works] = await c.env.DB.batch([
      statement,
      ...authorizationStatements(
        c.env.DB, { tokenHash, current }, circleId ? [circleId] : null,
        workId ? { workId } : circleId ? "none" : "all",
      ),
    ]);
    row = (sessions!.results as AuthJoinRow[])[0] ?? null;
    if (row) c.set("serviceRows", {
      account: row,
      permissionRows: permissions!.results as ServiceRows["permissionRows"],
      workRows: works!.results as ServiceRows["workRows"],
    });
  } else {
    row = await statement.first<AuthJoinRow>();
  }
  if (!row) return null;
  const session = toSession(row);
  if (current - session.last_used_at >= SESSION_TOUCH_INTERVAL_MS) {
    c.executionCtx.waitUntil(touchSession(c.env, { userId: session.user_id, sessionId: session.id }));
  }
  return { user: row, session };
}

export const requireAuth: MiddlewareHandler<AppEnv> = (c, next) => authenticate(c, next, false);
export const requireServiceAuth: MiddlewareHandler<AppEnv> = (c, next) => authenticate(c, next, true);

async function authenticate(c: Context<AppEnv>, next: () => Promise<void>, withAccess: boolean) {
  const auth = await resolveSession(c, withAccess);
  if (!auth) {
    clearThemeCookie(c);
    throw new ApiError(401, "AUTHENTICATION_REQUIRED", "ログインしてください。");
  }
  c.set("user", auth.user);
  c.set("session", auth.session);
  await next();
}

export function deviceName(userAgent: string): string {
  if (/iPhone/u.test(userAgent)) return "iPhone";
  if (/iPad/u.test(userAgent)) return "iPad";
  if (/Android/u.test(userAgent)) return "Android";
  if (/Macintosh/u.test(userAgent)) return "Mac";
  if (/Windows/u.test(userAgent)) return "Windows PC";
  if (/Linux/u.test(userAgent)) return "Linux";
  return "不明な端末";
}

export function deviceAndBrowserName(userAgent: string): string {
  const browser = browserName(userAgent);
  const device = deviceName(userAgent);
  return browser === null ? device : `${device} の ${browser}`;
}

export async function createSession(
  c: Context<AppEnv>,
  userId: string,
  authenticationMethod: AuthenticationMethod,
  options: {
    theme: UserRow["theme"];
    pendingInvitationId?: string | null;
    passkeyCredentialId?: string;
    passkeyUse?: D1PreparedStatement;
  },
): Promise<SessionRow & { theme: UserRow["theme"] }> {
  const rawToken = randomToken(32);
  const tokenHash = await sha256(rawToken);
  const current = now();
  const absoluteTtlDays = Number.parseInt(c.env.SESSION_ABSOLUTE_TTL_DAYS, 10);
  const absoluteExpiresAt = current + absoluteTtlDays * DAY_MS;
  const expiresAt = Math.min(current + sessionIdleTtlMs(c.env), absoluteExpiresAt);
  const userAgent = c.req.header("User-Agent")?.slice(0, 500) ?? "Unknown";
  const session: SessionRow = {
    id: crypto.randomUUID(),
    user_id: userId,
    token_hash: tokenHash,
    device_name: deviceName(userAgent),
    user_agent: userAgent,
    country: c.req.header("CF-IPCountry") ?? null,
    created_at: current,
    last_used_at: current,
    expires_at: expiresAt,
    absolute_expires_at: absoluteExpiresAt,
    revoked_at: null,
    authentication_method: authenticationMethod,
  };
  const insert = c.env.DB.prepare(
    `INSERT INTO sessions
      (id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at,
       absolute_expires_at, revoked_at, pending_invitation_id, authentication_method, passkey_credential_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
  ).bind(
    session.id,
    session.user_id,
    session.token_hash,
    session.device_name,
    session.user_agent,
    session.country,
    session.created_at,
    session.last_used_at,
    session.expires_at,
    session.absolute_expires_at,
    options.pendingInvitationId ?? null,
    authenticationMethod,
    options.passkeyCredentialId ?? null,
  );
  if (options.passkeyUse) await c.env.DB.batch([options.passkeyUse, insert]);
  else await insert.run();
  writeSessionCookie(c, rawToken, absoluteTtlDays * 24 * 60 * 60);
  writeThemeCookie(c, options.theme, absoluteTtlDays * 24 * 60 * 60);
  writeLastAuthenticationMethodCookie(c, authenticationMethod);
  return { ...session, theme: options.theme };
}

export async function requireActiveUser(db: D1Database, userId: string): Promise<void> {
  const user = await db.prepare("SELECT id FROM users WHERE id = ? AND status = 'active'")
    .bind(userId).first<{ id: string }>();
  if (!user) throw new ApiError(401, "ACCOUNT_INACTIVE", "このアカウントは利用できません。");
}

export function sessionIdentity(c: Context<AppEnv>) {
  const rows = c.get("serviceRows");
  if (!rows) throw new Error("Missing service authorization");
  return { userId: c.get("user").id, accountSessionId: c.get("session").id, rows };
}
