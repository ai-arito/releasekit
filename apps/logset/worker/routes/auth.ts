import { limitSsoStart } from "../core/rate-limit";
import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../types";
import { consumeSsoCode, revokeAccountSession } from "../core/account";
import { createSession, resolveSession } from "../core/auth";
import { now, randomToken, sha256, timingSafeEqual } from "../core/crypto";
import {
  ApiError,
  clearSessionCookie,
  clearSsoCookie,
  jsonData,
  parseJson,
  readCookie,
  ssoCookieName,
  writeSsoCookie,
} from "../core/http";

const auth = new Hono<AppEnv>();

export function safeReturnTo(value: string | undefined, origin: string): string {
  if (value === undefined) return "/app";
  if (!value.startsWith("/") || value.startsWith("//") || value.length > 2_048 || /[\\\x00-\x20\x7f]/u.test(value)) {
    throw new ApiError(422, "INVALID_RETURN_TO", "ログイン後の移動先を確認してください。");
  }
  const url = new URL(value, origin);
  if (url.origin !== new URL(origin).origin || url.pathname.startsWith("//")) {
    throw new ApiError(422, "INVALID_RETURN_TO", "ログイン後の移動先を確認してください。");
  }
  return url.pathname + url.search + url.hash;
}

const callbackSchema = z.object({
  code: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  state: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
}).strict();

function ssoFailure(c: Context<AppEnv>, code: string, returnTo = "/app", options: { retryAfterSeconds?: number } = {}) {
  const target = new URL("/auth/error", c.env.APP_ORIGIN);
  target.searchParams.set("code", code);
  target.searchParams.set("next", returnTo);
  if (options.retryAfterSeconds !== undefined) target.searchParams.set("retryAfter", String(options.retryAfterSeconds));
  c.header("Cache-Control", "no-store");
  return c.redirect(target.pathname + target.search, 302);
}

auth.get("/start", async (c) => {
  let returnTo: string;
  try {
    returnTo = safeReturnTo(c.req.query("next"), c.env.APP_ORIGIN);
  } catch (error) {
    if (error instanceof ApiError) return ssoFailure(c, error.code);
    throw error;
  }
  try {
    await limitSsoStart(c.env, c.req.raw);
  } catch (error) {
    if (error instanceof ApiError) {
      return ssoFailure(c, error.code, returnTo, error.code === "RATE_LIMITED" ? { retryAfterSeconds: 60 } : {});
    }
    throw error;
  }
  const state = randomToken(32);
  const verifier = randomToken(32);
  const current = now();
  const stateHash = await sha256(state);
  await c.env.DB.prepare(
    `INSERT INTO sso_flows (state_hash, code_verifier, return_to, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(
    stateHash,
    verifier,
    returnTo,
    current,
    current + 10 * 60_000,
  ).run();
  writeSsoCookie(c, stateHash, state);

  const authorize = new URL("/api/v1/sso/authorize", c.env.ACCOUNT_ORIGIN);
  authorize.searchParams.set("client_id", c.env.SSO_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${c.env.APP_ORIGIN}/api/v1/auth/callback`);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", await sha256(verifier));
  authorize.searchParams.set("code_challenge_method", "S256");
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(authorize.toString(), 302);
});

auth.get("/callback", async (c) => {
  const parsed = callbackSchema.safeParse(c.req.query());
  if (!parsed.success) return ssoFailure(c, "INVALID_SSO_STATE");
  const stateHash = await sha256(parsed.data.state);
  const cookieState = readCookie(c, ssoCookieName(stateHash));
  clearSsoCookie(c, stateHash);
  if (!cookieState || !await timingSafeEqual(cookieState, parsed.data.state)) {
    return ssoFailure(c, "INVALID_SSO_STATE");
  }
  const flow = await c.env.DB.prepare(
    "SELECT code_verifier, return_to, expires_at FROM sso_flows WHERE state_hash = ?",
  ).bind(stateHash).first<{ code_verifier: string; return_to: string; expires_at: number }>();
  if (!flow) return ssoFailure(c, "INVALID_SSO_STATE");
  const returnTo = safeReturnTo(flow.return_to, c.env.APP_ORIGIN);
  if (flow.expires_at <= now()) return ssoFailure(c, "SSO_FLOW_EXPIRED", returnTo);
  const consumed = await c.env.DB.prepare("DELETE FROM sso_flows WHERE state_hash = ?").bind(stateHash).run();
  if (consumed.meta.changes !== 1) return ssoFailure(c, "INVALID_SSO_STATE", returnTo);
  try {
    const identity = await consumeSsoCode(c.env, { code: parsed.data.code, codeVerifier: flow.code_verifier });
    await createSession(c, { userId: identity.account.id, accountSessionId: identity.accountSessionId });
    setCookie(c, "__Host-logset_theme", identity.account.theme, { path: "/", secure: true, sameSite: "Lax", maxAge: 365 * 86400 });
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) {
      console.error(JSON.stringify({
        message: "sso callback failed",
        error: error instanceof Error ? error.message : String(error),
        requestId: c.get("requestId"),
      }));
    }
    if (!(error instanceof ApiError)) return ssoFailure(c, "INTERNAL_ERROR", returnTo);
    return ssoFailure(c, error.code, returnTo, error.status === 429 ? { retryAfterSeconds: 60 } : {});
  }
  return c.redirect(returnTo, 302);
});

auth.post("/logout", async (c) => {
  const { scope } = await parseJson(c, z.object({ scope: z.enum(["local", "all"]) }).strict());
  const session = await resolveSession(c);
  if (session) {
    if (scope === "all") await revokeAccountSession(c.env, { userId: session.user_id, accountSessionId: session.account_session_id });
    await c.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(now(), session.id)
      .run();
  }
  clearSessionCookie(c);
  deleteCookie(c, "__Host-logset_theme", { path: "/", secure: true, sameSite: "Lax" });
  return jsonData(c, { loggedOut: true, scope });
});

export default auth;
