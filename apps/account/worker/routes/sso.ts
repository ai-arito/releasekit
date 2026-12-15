import { Hono, type Context } from "hono";
import { z } from "zod";
import { resolveSession } from "../core/auth";
import { enforceBindingRateLimit, requestNetworkKey } from "../core/db";
import {
  authenticateInternalSsoClientSecret,
  consumeInternalSsoCode,
  internalSsoUserInfo,
  issueInternalSsoAccessToken,
  issueInternalSsoCode,
} from "../core/internal-sso";
import { ApiError, redirectToErrorPage } from "../core/http";
import type { AppEnv } from "../types";

const sso = new Hono<AppEnv>();

const authorizeSchema = z.object({
  client_id: z.string().min(1).max(100),
  redirect_uri: z.url().max(2_048),
  state: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  code_challenge: z.string().length(43).regex(/^[A-Za-z0-9_-]+$/u),
  code_challenge_method: z.literal("S256"),
}).strict();

sso.get("/authorize", async (c) => {
  try {
    const parsed = authorizeSchema.safeParse(c.req.query());
    if (!parsed.success) {
      throw new ApiError(422, "INVALID_SSO_REQUEST", "ログインリクエストを確認できませんでした。");
    }

    const active = await resolveSession(c);
    if (!active) {
      const requestUrl = new URL(c.req.url);
      const next = `${requestUrl.pathname}${requestUrl.search}`;
      return c.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
    }

    const code = await issueInternalSsoCode(c.env.DB, {
      clientId: parsed.data.client_id,
      redirectUri: parsed.data.redirect_uri,
      codeChallenge: parsed.data.code_challenge,
      userId: active.user.id,
      accountSessionId: active.session.id,
    });
    const redirect = new URL(parsed.data.redirect_uri);
    redirect.searchParams.set("code", code);
    redirect.searchParams.set("state", parsed.data.state);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(redirect.toString(), 302);
  } catch (error) {
    return redirectToErrorPage(c, error);
  }
});

type TokenErrorCode = "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type";

/** RFC 6749 5.2 のエラー応答。invalid_client だけ 401、ほかは 400。error_description は RFC で ASCII に限られるので英語で書く。 */
function tokenError(c: Context<AppEnv>, error: TokenErrorCode, description: string): Response {
  c.header("Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json({ error, error_description: description }, error === "invalid_client" ? 401 : 400);
}

const tokenRequestSchema = z.object({
  code: z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  redirect_uri: z.url().max(2_048),
  client_id: z.string().min(1).max(100),
  client_secret: z.string().min(1).max(500),
  code_verifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/u),
});

const TOKEN_REQUEST_PARAMETERS = ["grant_type", ...Object.keys(tokenRequestSchema.shape)] as const;

/**
 * 公開HTTPの OAuth 2.0 の token エンドポイント（認可コード＋PKCE S256＋client_secret_post）。
 * ブラウザではなく外部サービスのサーバーから呼ぶので、same-origin の確認の対象外（worker/index.ts）。
 * RFC 6749 3.2 に従い、知らないパラメータは無視する。
 */
sso.post("/token", async (c) => {
  await enforceBindingRateLimit(
    c.env.SSO_TOKEN_IP_LIMITER,
    `sso-token:ip:${requestNetworkKey(c.req.raw)}`,
  );
  const contentType = c.req.header("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/x-www-form-urlencoded") {
    return tokenError(c, "invalid_request", "Content-Type must be application/x-www-form-urlencoded.");
  }
  const form = new URLSearchParams(await c.req.text());
  for (const name of TOKEN_REQUEST_PARAMETERS) {
    if (form.getAll(name).length > 1) return tokenError(c, "invalid_request", `Parameter ${name} must not be repeated.`);
  }
  const grantType = form.get("grant_type");
  if (grantType === null) return tokenError(c, "invalid_request", "grant_type is required.");
  if (grantType !== "authorization_code") {
    return tokenError(c, "unsupported_grant_type", "Only authorization_code is supported.");
  }
  const parsed = tokenRequestSchema.safeParse({
    code: form.get("code"),
    redirect_uri: form.get("redirect_uri"),
    client_id: form.get("client_id"),
    client_secret: form.get("client_secret"),
    code_verifier: form.get("code_verifier"),
  });
  if (!parsed.success) {
    return tokenError(c, "invalid_request", "code, redirect_uri, client_id, client_secret and code_verifier are required.");
  }
  const input = parsed.data;
  const clientAuthenticated = await authenticateInternalSsoClientSecret(c.env.DB, {
    clientId: input.client_id,
    clientSecret: input.client_secret,
  });
  if (!clientAuthenticated) return tokenError(c, "invalid_client", "Client authentication failed.");

  let identity;
  try {
    identity = await consumeInternalSsoCode(c.env.DB, {
      clientId: input.client_id,
      redirectUri: input.redirect_uri,
      code: input.code,
      codeVerifier: input.code_verifier,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.code === "INVALID_SSO_CLIENT" || error.code === "INVALID_SSO_CODE")) {
      return tokenError(c, "invalid_grant", "The authorization code is invalid, expired, already used, or does not match.");
    }
    throw error;
  }
  const token = await issueInternalSsoAccessToken(c.env.DB, {
    clientId: input.client_id,
    userId: identity.account.id,
    accountSessionId: identity.accountSessionId,
  });
  c.header("Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  return c.json({ access_token: token.accessToken, token_type: "Bearer", expires_in: token.expiresIn });
});

const bearerPattern = /^Bearer ([A-Za-z0-9_-]{20,200})$/iu;

sso.get("/userinfo", async (c) => {
  await enforceBindingRateLimit(
    c.env.SSO_TOKEN_IP_LIMITER,
    `sso-userinfo:ip:${requestNetworkKey(c.req.raw)}`,
  );
  c.header("Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  const accessToken = bearerPattern.exec(c.req.header("Authorization") ?? "")?.[1];
  const userInfo = accessToken === undefined ? null : await internalSsoUserInfo(c.env.DB, accessToken);
  if (!userInfo) {
    c.header("WWW-Authenticate", 'Bearer error="invalid_token"');
    return c.json({ error: "invalid_token" }, 401);
  }
  return c.json(userInfo);
});

export default sso;
