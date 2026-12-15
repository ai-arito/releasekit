import { calculatePKCECodeChallenge, generateRandomCodeVerifier, generateRandomState } from "oauth4webapi";
import { z } from "zod";
import type { Bindings, OAuthProvider } from "../types";
import { ApiError } from "./http";
import { readBoundedJson } from "./bounded-json";

const OAUTH_PROVIDER_TIMEOUT_MS = 5_000;

type OAuthClient = { clientId: string; clientSecret: string };

export type OAuthProfile = {
  provider: OAuthProvider;
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  avatarUrl: string | null;
};

const providerMetadata: Record<OAuthProvider, {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  scopes: string[];
  usesPkce: boolean;
}> = {
  google: {
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    scopes: ["openid", "email", "profile"],
    usesPkce: true,
  },
  discord: {
    authorizationEndpoint: "https://discord.com/oauth2/authorize",
    tokenEndpoint: "https://discord.com/api/v10/oauth2/token",
    scopes: ["identify", "email"],
    usesPkce: false,
  },
  github: {
    authorizationEndpoint: "https://github.com/login/oauth/authorize",
    tokenEndpoint: "https://github.com/login/oauth/access_token",
    scopes: ["read:user", "user:email"],
    usesPkce: true,
  },
};

function clientFor(env: Bindings, provider: OAuthProvider): OAuthClient {
  const values: Record<OAuthProvider, OAuthClient> = {
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    discord: { clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET },
    github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
  };
  const client = values[provider];
  if (!client.clientId || !client.clientSecret) {
    throw new ApiError(503, "OAUTH_NOT_CONFIGURED", `${provider}ログインはまだ設定されていません。`);
  }
  return client;
}

export async function createOAuthAuthorization(
  env: Bindings,
  provider: OAuthProvider,
): Promise<{ url: URL; state: string; codeVerifier: string }> {
  const metadata = providerMetadata[provider];
  const client = clientFor(env, provider);
  const state = generateRandomState();
  const codeVerifier = generateRandomCodeVerifier();
  const redirectUri = `${env.APP_ORIGIN}/api/v1/auth/oauth/${provider}/callback`;
  const url = new URL(metadata.authorizationEndpoint);
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", metadata.scopes.join(" "));
  url.searchParams.set("state", state);
  if (metadata.usesPkce) {
    url.searchParams.set("code_challenge", await calculatePKCECodeChallenge(codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
  }
  if (provider === "google") url.searchParams.set("prompt", "select_account");
  return { url, state, codeVerifier };
}

async function readOAuthJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new ApiError(503, "OAUTH_PROVIDER_ERROR", "外部サービスから空の応答が返されました。");
  try {
    return await readBoundedJson(response, 128 * 1024, signal);
  } catch (error) {
    throw new ApiError(503, "OAUTH_PROVIDER_ERROR", error instanceof ApiError && error.status === 413
      ? "外部サービスの応答が大きすぎます。" : "外部サービスの応答を確認できませんでした。");
  }
}

async function fetchOAuthJson(url: string, init: RequestInit): Promise<{ response: Response; payload: unknown }> {
  const signal = AbortSignal.timeout(OAUTH_PROVIDER_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal });
    return { response, payload: await readOAuthJson(response, signal) };
  } catch (error) {
    if (signal.aborted) throw new ApiError(503, "OAUTH_PROVIDER_ERROR", "外部サービスの応答を確認できませんでした。");
    throw error;
  }
}

const tokenSchema = z.object({ access_token: z.string().min(1) });

export async function exchangeOAuthCode(
  env: Bindings,
  provider: OAuthProvider,
  code: string,
  codeVerifier: string,
): Promise<string> {
  const metadata = providerMetadata[provider];
  const client = clientFor(env, provider);
  const redirectUri = `${env.APP_ORIGIN}/api/v1/auth/oauth/${provider}/callback`;
  const body = new URLSearchParams({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  if (metadata.usesPkce) body.set("code_verifier", codeVerifier);
  const { response, payload } = await fetchOAuthJson(metadata.tokenEndpoint, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "account.arito OAuth client",
    },
    body,
  });
  if (!response.ok) {
    throw new ApiError(503, "OAUTH_PROVIDER_ERROR", "外部サービスとの認証を完了できませんでした。", {
      provider,
      status: response.status,
    });
  }
  const parsed = tokenSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError(503, "OAUTH_PROVIDER_ERROR", "外部サービスからアクセストークンを取得できませんでした。");
  return parsed.data.access_token;
}

async function fetchProfileJson(url: string, accessToken: string): Promise<unknown> {
  const { response, payload } = await fetchOAuthJson(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "User-Agent": "account.arito OAuth client",
    },
  });
  if (!response.ok) {
    throw new ApiError(503, "OAUTH_PROVIDER_ERROR", "外部サービスからプロフィールを取得できませんでした。", {
      status: response.status,
    });
  }
  return payload;
}

const googleProfileSchema = z.object({
  sub: z.string(),
  email: z.email(),
  email_verified: z.boolean(),
  name: z.string().min(1).max(200),
  picture: z.url().optional(),
});

const discordProfileSchema = z.object({
  id: z.string(),
  email: z.email().nullable(),
  verified: z.boolean().optional().default(false),
  global_name: z.string().nullable().optional(),
  username: z.string().min(1).max(200),
  avatar: z.string().nullable().optional(),
});

const githubProfileSchema = z.object({
  id: z.number().int(),
  login: z.string().min(1).max(200),
  name: z.string().nullable(),
  avatar_url: z.url().nullable(),
});

const githubEmailsSchema = z.array(z.object({
  email: z.email(),
  primary: z.boolean(),
  verified: z.boolean(),
}));

export async function fetchOAuthProfile(provider: OAuthProvider, accessToken: string): Promise<OAuthProfile> {
  if (provider === "google") {
    const parsed = googleProfileSchema.safeParse(await fetchProfileJson("https://openidconnect.googleapis.com/v1/userinfo", accessToken));
    if (!parsed.success || !parsed.data.email_verified) {
      throw new ApiError(422, "VERIFIED_EMAIL_REQUIRED", "Googleで確認済みのメールアドレスが必要です。");
    }
    return {
      provider,
      providerUserId: parsed.data.sub,
      email: parsed.data.email.toLowerCase(),
      emailVerified: true,
      displayName: parsed.data.name,
      avatarUrl: parsed.data.picture ?? null,
    };
  }

  if (provider === "discord") {
    const parsed = discordProfileSchema.safeParse(await fetchProfileJson("https://discord.com/api/v10/users/@me", accessToken));
    if (!parsed.success || !parsed.data.email || !parsed.data.verified) {
      throw new ApiError(422, "VERIFIED_EMAIL_REQUIRED", "Discordで確認済みのメールアドレスが必要です。");
    }
    const avatarUrl = parsed.data.avatar
      ? `https://cdn.discordapp.com/avatars/${parsed.data.id}/${parsed.data.avatar}.png?size=256`
      : null;
    return {
      provider,
      providerUserId: parsed.data.id,
      email: parsed.data.email.toLowerCase(),
      emailVerified: true,
      displayName: parsed.data.global_name ?? parsed.data.username,
      avatarUrl,
    };
  }

  const [profilePayload, emailsPayload] = await Promise.all([
    fetchProfileJson("https://api.github.com/user", accessToken),
    fetchProfileJson("https://api.github.com/user/emails", accessToken),
  ]);
  const profile = githubProfileSchema.safeParse(profilePayload);
  const emails = githubEmailsSchema.safeParse(emailsPayload);
  const email = emails.success
    ? emails.data.find((candidate) => candidate.primary && candidate.verified)
      ?? emails.data.find((candidate) => candidate.verified)
    : undefined;
  if (!profile.success || !email) {
    throw new ApiError(422, "VERIFIED_EMAIL_REQUIRED", "GitHubで確認済みのメールアドレスが必要です。");
  }
  return {
    provider,
    providerUserId: String(profile.data.id),
    email: email.email.toLowerCase(),
    emailVerified: true,
    displayName: profile.data.name ?? profile.data.login,
    avatarUrl: profile.data.avatar_url,
  };
}
