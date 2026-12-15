import { limitSsoStart } from "../core/rate-limit";
import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { consumeSsoCode } from "../core/account";
import { createSession, resolveSession } from "../core/auth";
import { now, randomToken, sha256, timingSafeEqual } from "../core/crypto";
import {
  ApiError,
  clearSessionCookie,
  clearSsoCookie,
  jsonData,
  readSsoCookie,
  writeSsoCookie,
} from "../core/http";
import type { AppEnv } from "../types";
import {
  logoutRequestSchema,
  revokeResponseSchema,
} from "../../shared/unified-contracts";
import { contractRequest } from "../core/contract-request";
import { parseJson } from "../core/http";

const auth = new Hono<AppEnv>();

export function safeReturnTo(
  value: string | undefined,
  origin: string,
): string {
  if (value === undefined) return "/app";
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.length > 2_048 ||
    /[\\\x00-\x20\x7f]/u.test(value)
  ) {
    throw new ApiError(
      422,
      "INVALID_RETURN_TO",
      "ログイン後の移動先を確認してください。",
    );
  }
  const url = new URL(value, origin);
  if (url.origin !== new URL(origin).origin || url.pathname.startsWith("//")) {
    throw new ApiError(
      422,
      "INVALID_RETURN_TO",
      "ログイン後の移動先を確認してください。",
    );
  }
  return url.pathname + url.search + url.hash;
}

function authErrorRedirect(c: Context<AppEnv>, error: unknown): Response {
  let code = "SSO_FAILED";
  if (error instanceof ApiError) {
    code = error.code;
  } else {
    console.error(
      JSON.stringify({
        message: "sso flow failed",
        error: error instanceof Error ? error.message : String(error),
        requestId: c.get("requestId"),
        path: c.req.path,
      }),
    );
  }
  c.header("Cache-Control", "no-store");
  return c.redirect(`/app?${new URLSearchParams({ authError: code })}`, 302);
}

auth.get("/start", async (c) => {
  try {
    const returnTo = safeReturnTo(c.req.query("next"), c.env.APP_ORIGIN);
    await limitSsoStart(c.env, c.req.raw);
    const state = randomToken(32);
    const verifier = randomToken(32);
    const current = now();
    await c.env.DB.prepare(
      `INSERT INTO sso_flows (state_hash, code_verifier, return_to, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        await sha256(state),
        verifier,
        returnTo,
        current,
        current + 10 * 60_000,
      )
      .run();
    await writeSsoCookie(c, state);

    const authorize = new URL("/api/v1/sso/authorize", c.env.ACCOUNT_ORIGIN);
    authorize.searchParams.set("client_id", c.env.SSO_CLIENT_ID);
    authorize.searchParams.set(
      "redirect_uri",
      `${c.env.APP_ORIGIN}/api/v1/auth/callback`,
    );
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("code_challenge", await sha256(verifier));
    authorize.searchParams.set("code_challenge_method", "S256");
    c.header("Cache-Control", "no-store");
    return c.redirect(authorize.toString(), 302);
  } catch (error) {
    return authErrorRedirect(c, error);
  }
});

const callbackSchema = z
  .object({
    code: z
      .string()
      .min(20)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+$/u),
    state: z
      .string()
      .min(20)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+$/u),
  })
  .strict();

auth.get("/callback", async (c) => {
  try {
    const parsed = callbackSchema.safeParse(c.req.query());
    if (!parsed.success) {
      throw new ApiError(
        401,
        "INVALID_SSO_STATE",
        "ログインを完了できませんでした。",
      );
    }
    const cookieState = await readSsoCookie(c, parsed.data.state);
    await clearSsoCookie(c, parsed.data.state);
    if (
      !cookieState ||
      !(await timingSafeEqual(cookieState, parsed.data.state))
    ) {
      throw new ApiError(
        401,
        "INVALID_SSO_STATE",
        "ログインを完了できませんでした。",
      );
    }
    const stateHash = await sha256(parsed.data.state);
    const flow = await c.env.DB.prepare(
      "SELECT code_verifier, return_to, expires_at FROM sso_flows WHERE state_hash = ?",
    )
      .bind(stateHash)
      .first<{
        code_verifier: string;
        return_to: string;
        expires_at: number;
      }>();
    if (!flow || flow.expires_at <= now()) {
      throw new ApiError(
        401,
        "SSO_FLOW_EXPIRED",
        "ログインの有効時間が切れました。",
      );
    }
    const consumed = await c.env.DB.prepare(
      "DELETE FROM sso_flows WHERE state_hash = ?",
    )
      .bind(stateHash)
      .run();
    if (consumed.meta.changes !== 1) {
      throw new ApiError(
        401,
        "INVALID_SSO_STATE",
        "ログインを完了できませんでした。",
      );
    }
    const returnTo = safeReturnTo(flow.return_to, c.env.APP_ORIGIN);
    const identity = await consumeSsoCode(c.env, {
      code: parsed.data.code,
      codeVerifier: flow.code_verifier,
    });
    await createSession(c, {
      userId: identity.account.id,
      accountSessionId: identity.accountSessionId,
    });
    setCookie(c, "banner_theme", identity.account.theme, {
      path: "/",
      secure: true,
      sameSite: "Lax",
      maxAge: 365 * 86400,
    });
    return c.redirect(returnTo, 302);
  } catch (error) {
    return authErrorRedirect(c, error);
  }
});

auth.post("/logout", async (c) => {
  const { scope } = await parseJson(c, logoutRequestSchema);
  const session = await resolveSession(c);
  if (session) {
    if (scope === "all") {
      await contractRequest(
        c.env,
        "/sessions/revoke",
        { userId: session.user_id, accountSessionId: session.account_session_id },
        revokeResponseSchema,
      );
    }
    await c.env.DB.prepare(
      "UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    )
      .bind(now(), session.id)
      .run();
  }
  clearSessionCookie(c);
  deleteCookie(c, "banner_theme", { path: "/", secure: true, sameSite: "Lax" });
  return jsonData(c, { loggedOut: true, scope });
});

export default auth;
