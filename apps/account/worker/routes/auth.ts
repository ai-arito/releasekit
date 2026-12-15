import type { EmailChangeState } from "../../shared/account-types";
import { revokeOwnedSession } from "../core/session-revocation";
import { consumePasskeyChallenge } from "../core/challenges";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv, AuthenticationMethod, OAuthProvider, UserRow } from "../types";
import { createSession, deviceAndBrowserName, resolveSession } from "../core/auth";
import { recognizeBrowser } from "../core/remembered-browser";
import { audit, enforceBindingRateLimit, enforceRateLimit, requestNetworkKey } from "../core/db";
import { displayNameFromEmail, expiresIn, normalizeEmail, now, randomToken, sha256 } from "../core/crypto";
import {
  EMAIL_CHANGE_REVERT_DAYS,
  maskEmail,
  sendAccountRestoredEmail,
  sendEmailChangedEmail,
  sendEmailChangeRestoredEmail,
  sendEmailChangeRevertedEmail,
  sendEmailLoginEmail,
  sendLoginNotificationEmail,
  sendSecurityChangeNotificationEmail,
} from "../core/email";
import { revokeAllUserAccess, revokeUserGrants } from "../core/deletion";
import { consumeSensitiveActionAuthorization } from "../core/sensitive-action";
import {
  EmailVerificationError,
  verifyEmailVerificationToken,
} from "../core/email-verification";
import {
  ACCOUNT_RESTORATION_COOKIE,
  ApiError,
  appAuthConfig,
  CHALLENGE_COOKIE,
  EMAIL_VERIFICATION_COOKIE,
  OAUTH_COOKIE,
  clearAccountRestorationCookie,
  clearChallengeCookie,
  clearEmailVerificationCookie,
  clearOAuthCookie,
  clearSessionCookie,
  clearSignupCookie,
  jsonData,
  parseJson,
  readCookie,
  readLastAuthenticationMethodCookie,
  redirectToErrorPage,
  SIGNUP_COOKIE,
  writeChallengeCookie,
  writeEmailVerificationCookie,
  writeOAuthCookie,
  writeSignupCookie,
} from "../core/http";
import { parseAuthReturnPath } from "../../shared/auth-return-path";
import { internalSsoClientForReturnPath } from "../core/internal-sso";
import { invitationIdForToken, invitationTokenSchema } from "../core/invitations";
import { createOAuthAuthorization, exchangeOAuthCode, fetchOAuthProfile } from "../core/oauth";
import { provisionUserStatements } from "../core/provision";
import { syncCreatedWorkLanguages } from "../core/work-language-sync";
import { enqueueRegistrationEmail, type RegistrationEmailDeliveryStatus } from "../core/registration-email-queue";
import {
  circlesDeletedWithAccountStatement,
  deletesAt,
  startAccountRestoration,
} from "../core/restoration";
import { passkeyInsertStatement, passkeyRegistrationSupportedAlgorithmIDs, verifyPasskeyRegistration, parseAuthenticationResponse, parseRegistrationResponse, recordPasskeyUse, verifyPasskeyAssertion } from "../core/webauthn";

const auth = new Hono<AppEnv>();

const registrationRequestSchema = z.object({
  email: z.email().max(254),
  invitationToken: invitationTokenSchema.optional(),
  next: z.string().max(8_000).optional(),
  emailVerificationToken: z.string().min(1).max(64 * 1024).optional(),
}).strict();

const emailVerificationChallengeLifetimeSeconds = 5 * 60;

export async function registrationEmailVerificationChallengeHandler(c: Context<AppEnv>): Promise<Response> {
  const network = requestNetworkKey(c.req.raw);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `registration-email-verification:ip:${network}`);
  const existingToken = readCookie(c, EMAIL_VERIFICATION_COOKIE);
  if (existingToken) {
    await c.env.DB.prepare(
      `UPDATE email_verification_challenges
       SET consumed_at = ?
       WHERE id_hash = ? AND consumed_at IS NULL`,
    ).bind(now(), await sha256(existingToken)).run();
  }

  const current = now();
  const challengeToken = randomToken(32);
  const nonce = randomToken(32);
  await c.env.DB.prepare(
    `INSERT INTO email_verification_challenges
      (id_hash, nonce, created_at, expires_at)
     VALUES (?, ?, ?, ?)`,
  ).bind(
    await sha256(challengeToken),
    nonce,
    current,
    current + emailVerificationChallengeLifetimeSeconds * 1_000,
  ).run();
  writeEmailVerificationCookie(c, challengeToken, emailVerificationChallengeLifetimeSeconds);
  c.header("Cache-Control", "no-store");
  return jsonData(c, { nonce });
}

async function consumeEmailVerificationChallenge(c: Context<AppEnv>): Promise<string | null> {
  const challengeToken = readCookie(c, EMAIL_VERIFICATION_COOKIE);
  clearEmailVerificationCookie(c);
  if (!challengeToken) return null;
  const current = now();
  const idHash = await sha256(challengeToken);
  const challenge = await c.env.DB.prepare(
    `SELECT nonce
     FROM email_verification_challenges
     WHERE id_hash = ? AND expires_at > ? AND consumed_at IS NULL`,
  ).bind(idHash, current).first<{ nonce: string }>();
  if (!challenge) return null;
  const consumed = await c.env.DB.prepare(
    `UPDATE email_verification_challenges
     SET consumed_at = ?
     WHERE id_hash = ? AND expires_at > ? AND consumed_at IS NULL`,
  ).bind(current, idHash, current).run();
  return consumed.meta.changes === 1 ? challenge.nonce : null;
}

function loginReturnPath(value: string | undefined): string | null {
  if (value === undefined) return null;
  const path = parseAuthReturnPath(value);
  if (path === null) throw new ApiError(422, "INVALID_RETURN_PATH", "戻り先のアドレスが正しくありません。");
  return path;
}

async function pathAfterLogin(db: D1Database, userId: string, destination: string): Promise<string> {
  if (await internalSsoClientForReturnPath(db, destination)) return destination;
  const passkey = await db.prepare("SELECT 1 AS present FROM passkeys WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ present: number }>();
  return passkey ? destination : `/register/passkey?next=${encodeURIComponent(destination)}`;
}

const PENDING_INVITATION_PATH = "/invite/pending";

async function assertEmailNotRegistered(db: D1Database, email: string): Promise<void> {
  const existing = await db.prepare("SELECT status FROM users WHERE email = ?")
    .bind(email)
    .first<{ status: UserRow["status"] }>();
  if (!existing) return;
  if (existing.status === "deletion_requested") {
    throw new ApiError(409, "ACCOUNT_DELETION_REQUESTED", "このメールアドレスのアカウントは削除申請中です。ログインすると、削除を取り消せます。");
  }
  throw new ApiError(409, "EMAIL_ALREADY_REGISTERED", "このメールアドレスはすでに登録されています。ログインしてください。");
}

auth.get("/providers", (c) => {
  const providers = {
    passkey: true,
    google: Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
    discord: Boolean(c.env.DISCORD_CLIENT_ID && c.env.DISCORD_CLIENT_SECRET),
    github: Boolean(c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET),
    email: true,
  };
  const savedMethod = readLastAuthenticationMethodCookie(c);
  c.header("Cache-Control", "private, no-store");
  return jsonData(c, {
    ...providers,
    previousMethod: savedMethod && providers[savedMethod] ? savedMethod : null,
  });
});

const entryQuerySchema = z.object({
  next: z.string().max(8_000).optional(),
}).strict();

auth.get("/entry", async (c) => {
  const query = entryQuerySchema.safeParse(c.req.query());
  if (!query.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  const client = await internalSsoClientForReturnPath(c.env.DB, loginReturnPath(query.data.next));
  c.header("Cache-Control", "private, no-store");
  return jsonData(c, { client: client ? { displayName: client.displayName } : null });
});

async function queueRegistrationConfirmationEmail(
  c: Context<AppEnv>,
  input: { requestId: string; email: string; displayName: string; invitationId: string | null; returnTo: string | null },
): Promise<void> {
  const { requestId, email, displayName, invitationId, returnTo } = input;
  const current = now();
  const verificationToken = randomToken(32);
  await c.env.DB.prepare(
    `INSERT INTO signup_requests
      (id, email, display_name, verification_token_hash, webauthn_user_id, invitation_id, return_to,
       verification_method, email_delivery_status, email_delivery_updated_at, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'email_link', 'queued', ?, ?, ?)`,
  ).bind(
    requestId,
    email,
    displayName,
    await sha256(verificationToken),
    randomToken(32),
    invitationId,
    returnTo,
    current,
    current,
    expiresIn(30),
  ).run();

  const verifyUrl = `${c.env.APP_ORIGIN}/register/verify?token=${encodeURIComponent(verificationToken)}`;
  try {
    await enqueueRegistrationEmail(c.env, {
      type: "registration",
      requestId,
      email,
      displayName,
      verifyUrl,
    });
  } catch (error) {
    await c.env.DB.prepare(
      `UPDATE signup_requests
       SET email_delivery_status = 'failed', email_delivery_updated_at = ?
       WHERE id = ?`,
    ).bind(now(), requestId).run();
    console.error(JSON.stringify({
      event: "registration_email_enqueue_failed",
      requestId,
      error: error instanceof Error ? error.message : String(error),
    }));
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "EMAIL_QUEUE_UNAVAILABLE", "確認メールを受け付けられませんでした。しばらくしてから、もう一度お試しください。");
  }
}

export async function registrationRequestHandler(
  c: Context<AppEnv>,
): Promise<Response> {
  const input = await parseJson(c, registrationRequestSchema);
  const email = normalizeEmail(input.email);
  const displayName = displayNameFromEmail(email);
  const network = requestNetworkKey(c.req.raw);
  await Promise.all([
    enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `registration:ip:${network}`),
    enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `registration:email:${email}`),
  ]);
  await Promise.all([
    enforceRateLimit(c.env.DB, `registration:ip:${network}`, 5, 15 * 60),
    enforceRateLimit(c.env.DB, `registration:email:${email}`, 3, 15 * 60),
  ]);

  const returnTo = loginReturnPath(input.next);
  const invitationId = input.invitationToken
    ? await invitationIdForToken(c.env.DB, input.invitationToken)
    : null;
  const current = now();
  const requestId = crypto.randomUUID();
  const emailVerificationNonce = await consumeEmailVerificationChallenge(c);
  if (input.emailVerificationToken && emailVerificationNonce) {
    let protocolVerified = false;
    try {
      await verifyEmailVerificationToken({
        token: input.emailVerificationToken,
        submittedEmail: email,
        expectedNonce: emailVerificationNonce,
        expectedAudience: c.env.APP_ORIGIN,
      });
      protocolVerified = true;
    } catch (error) {
      console.warn(JSON.stringify({
        event: "email_verification_protocol_fallback",
        requestId,
        code: error instanceof EmailVerificationError ? error.code : "VERIFICATION_FAILED",
      }));
    }
    if (protocolVerified) {
      await assertEmailNotRegistered(c.env.DB, email);
      const signupSession = randomToken(32);
      await c.env.DB.prepare(
        `INSERT INTO signup_requests
          (id, email, display_name, verification_token_hash, signup_session_hash,
           webauthn_user_id, invitation_id, return_to, email_verified_at, verification_method,
           email_delivery_status, email_delivery_updated_at, created_at, expires_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'evp', 'not_required', ?, ?, ?)`,
      ).bind(
        requestId,
        email,
        displayName,
        await sha256(signupSession),
        randomToken(32),
        invitationId,
        returnTo,
        current,
        current,
        current,
        expiresIn(30),
      ).run();
      writeSignupCookie(c, signupSession, 30 * 60);
      return jsonData(c, {
        requestId,
        status: "verified" as const,
      }, 201);
    }
  }

  await queueRegistrationConfirmationEmail(c, { requestId, email, displayName, invitationId, returnTo });
  return jsonData(c, { requestId, status: "queued" as const }, 202);
}

auth.post("/registration/email-verification/challenge", registrationEmailVerificationChallengeHandler);
auth.post("/registration/request", (c) => registrationRequestHandler(c));

const invitationRegistrationRequestSchema = z.object({
  invitationToken: invitationTokenSchema,
  next: z.string().max(8_000).optional(),
}).strict();

async function invitationRecipient(db: D1Database, token: string): Promise<{ id: string; email: string }> {
  const current = now();
  const invitation = await db.prepare(
    `SELECT invitation.id, invitation.target_email, invitation.revoked_at, invitation.expires_at,
            invitation.max_uses, invitation.use_count
     FROM invitations invitation
     JOIN circles circle ON circle.id = invitation.circle_id AND circle.status = 'active'
     WHERE invitation.token_hash = ?`,
  ).bind(await sha256(token)).first<{
    id: string; target_email: string | null; revoked_at: number | null; expires_at: number | null;
    max_uses: number | null; use_count: number;
  }>();
  if (!invitation) throw new ApiError(404, "INVITATION_NOT_FOUND", "招待が見つかりません。");
  if (invitation.revoked_at !== null
    || (invitation.expires_at !== null && invitation.expires_at <= current)
    || (invitation.max_uses !== null && invitation.use_count >= invitation.max_uses)) {
    throw new ApiError(409, "INVITATION_UNAVAILABLE", "この招待は使えなくなっています。招待した人に、新しい招待を送ってもらってください。");
  }
  if (invitation.target_email === null) {
    throw new ApiError(409, "INVITATION_HAS_NO_EMAIL", "この招待には、招待先のメールアドレスがありません。ご自分のメールアドレスで登録してください。");
  }
  return { id: invitation.id, email: invitation.target_email };
}

auth.post("/registration/invitation-request", async (c) => {
  const input = await parseJson(c, invitationRegistrationRequestSchema);
  const network = requestNetworkKey(c.req.raw);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `registration:ip:${network}`);
  await enforceRateLimit(c.env.DB, `registration:ip:${network}`, 5, 15 * 60);
  const returnTo = loginReturnPath(input.next);
  const recipient = await invitationRecipient(c.env.DB, input.invitationToken);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `registration:email:${recipient.email}`);
  await enforceRateLimit(c.env.DB, `registration:email:${recipient.email}`, 3, 15 * 60);
  const requestId = crypto.randomUUID();
  await queueRegistrationConfirmationEmail(c, {
    requestId,
    email: recipient.email,
    displayName: displayNameFromEmail(recipient.email),
    invitationId: recipient.id,
    returnTo,
  });
  return jsonData(c, { requestId, status: "queued" as const }, 202);
});

auth.get("/registration/request/:requestId/status", async (c) => {
  c.header("Cache-Control", "no-store");
  const requestId = c.req.param("requestId");
  if (!z.uuid().safeParse(requestId).success) {
    throw new ApiError(404, "REGISTRATION_REQUEST_NOT_FOUND", "送信状況を確認できませんでした。");
  }
  const delivery = await c.env.DB.prepare(
    `SELECT email_delivery_status, expires_at
     FROM signup_requests
     WHERE id = ?`,
  ).bind(requestId).first<{
    email_delivery_status: RegistrationEmailDeliveryStatus;
    expires_at: number;
  }>();
  if (!delivery) throw new ApiError(404, "REGISTRATION_REQUEST_NOT_FOUND", "送信状況を確認できませんでした。");
  const status = delivery.expires_at <= now() && delivery.email_delivery_status !== "sent"
    ? "failed"
    : delivery.email_delivery_status;
  return jsonData(c, { status });
});

const registrationVerifySchema = z.object({
  token: z.string().min(20).max(200),
}).strict();

auth.post("/registration/verify", async (c) => {
  const input = await parseJson(c, registrationVerifySchema);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `registration-verify:${requestNetworkKey(c.req.raw)}`);
  const current = now();
  const tokenHash = await sha256(input.token);
  const signup = await c.env.DB.prepare(
    `SELECT id FROM signup_requests
     WHERE verification_token_hash = ? AND expires_at > ? AND consumed_at IS NULL`,
  ).bind(tokenHash, current).first<{ id: string }>();
  if (!signup) throw new ApiError(410, "VERIFICATION_LINK_EXPIRED", "確認リンクが無効か、期限切れです。もう一度メールアドレスを入力してください。");
  const signupSession = randomToken(32);
  const verified = await c.env.DB.prepare(
    `UPDATE signup_requests
     SET email_verified_at = ?, signup_session_hash = ?, verification_token_hash = NULL
     WHERE id = ? AND verification_token_hash = ? RETURNING email, return_to`,
  ).bind(current, await sha256(signupSession), signup.id, tokenHash).first<{ email: string; return_to: string | null }>();
  if (!verified) throw new ApiError(410, "VERIFICATION_LINK_EXPIRED", "確認リンクが無効か、期限切れです。もう一度メールアドレスを入力してください。");
  try {
    await assertEmailNotRegistered(c.env.DB, verified.email);
  } catch (error) {
    await c.env.DB.prepare("UPDATE signup_requests SET consumed_at = ?, signup_session_hash = NULL WHERE id = ?").bind(current, signup.id).run();
    clearSignupCookie(c);
    if (error instanceof ApiError && verified.return_to) {
      throw new ApiError(error.status, error.code, error.message, { next: verified.return_to });
    }
    throw error;
  }
  writeSignupCookie(c, signupSession, 30 * 60);
  return jsonData(c, { verified: true, redirectTo: "/register/passkey" });
});

type SignupRow = {
  id: string;
  email: string;
  display_name: string;
  signup_session_hash: string;
  challenge: string | null;
  webauthn_user_id: string;
  invitation_id: string | null;
  return_to: string | null;
  email_verified_at: number;
  expires_at: number;
};

async function getActiveSignup(c: import("hono").Context<AppEnv>): Promise<SignupRow> {
  const signupSession = readCookie(c, SIGNUP_COOKIE);
  if (!signupSession) throw new ApiError(401, "SIGNUP_SESSION_REQUIRED", "メール確認から登録をやり直してください。");
  const row = await c.env.DB.prepare(
    `SELECT id, email, display_name, signup_session_hash, challenge, webauthn_user_id,
            invitation_id, return_to, email_verified_at, expires_at
     FROM signup_requests
     WHERE signup_session_hash = ? AND email_verified_at IS NOT NULL
       AND expires_at > ? AND consumed_at IS NULL`,
  ).bind(await sha256(signupSession), now()).first<SignupRow>();
  if (!row) throw new ApiError(401, "SIGNUP_SESSION_EXPIRED", "登録セッションが期限切れです。もう一度お試しください。");
  return row;
}

const passkeyRegistrationOptionsSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
}).strict();

auth.post("/passkey/registration/options", async (c) => {
  const input = await parseJson(c, passkeyRegistrationOptionsSchema);
  const signup = await getActiveSignup(c);
  const config = appAuthConfig(c);
  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpId,
    userID: isoBase64URL.toBuffer(signup.webauthn_user_id),
    userName: signup.email,
    userDisplayName: input.displayName,
    supportedAlgorithmIDs: passkeyRegistrationSupportedAlgorithmIDs,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    excludeCredentials: [],
  });
  await c.env.DB.prepare("UPDATE signup_requests SET challenge = ?, display_name = ? WHERE id = ?")
    .bind(options.challenge, input.displayName, signup.id)
    .run();
  return jsonData(c, options);
});

auth.post("/passkey/registration/verify", async (c) => {
  const signup = await getActiveSignup(c);
  if (!signup.challenge) throw new ApiError(409, "PASSKEY_CHALLENGE_REQUIRED", "パスキー登録を最初からやり直してください。");
  const response = parseRegistrationResponse(await c.req.json().catch(() => null));
  let verification;
  try {
    verification = await verifyPasskeyRegistration(c, response, signup.challenge);
  } catch {
    throw new ApiError(422, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  }
  if (!verification.verified) throw new ApiError(422, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");

  const current = now();
  const userId = crypto.randomUUID();
  const provision = await provisionUserStatements(c.env.DB, {
    id: userId,
    email: signup.email,
    displayName: signup.display_name,
    webauthnUserId: signup.webauthn_user_id,
    withPersonalCircle: signup.invitation_id === null,
  });
  const credential = verification.registrationInfo.credential;
  const userAgent = c.req.header("User-Agent")?.slice(0, 500) ?? "Unknown";
  try {
    await c.env.DB.batch([
      ...provision.statements,
      passkeyInsertStatement(c.env.DB, {
        registrationInfo: verification.registrationInfo, userId, webauthnUserId: signup.webauthn_user_id,
        name: deviceAndBrowserName(userAgent), createdAt: current, lastUsedAt: current,
        userAgent, addedWithEmailCode: false,
      }),
      c.env.DB.prepare("UPDATE signup_requests SET consumed_at = ?, challenge = NULL WHERE id = ?")
        .bind(current, signup.id),
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) throw new ApiError(409, "ACCOUNT_ALREADY_EXISTS", "このアカウントはすでに登録されています。");
    throw error;
  }
  if (provision.createdWork) {
    c.executionCtx.waitUntil(
      syncCreatedWorkLanguages(c.env, provision.createdWork).catch((error: unknown) =>
        console.error(JSON.stringify({ message: "initial work language sync failed", error: String(error) })),
      ),
    );
  }
  clearSignupCookie(c);
  await createSession(c, userId, "passkey", { pendingInvitationId: signup.invitation_id, passkeyCredentialId: credential.id });
  return jsonData(c, {
    userId,
    redirectTo: signup.invitation_id ? PENDING_INVITATION_PATH : signup.return_to ?? "/app",
  }, 201);
});

auth.get("/passkey/login/options", async (c) => {
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `passkey-login:${requestNetworkKey(c.req.raw)}`);
  const config = appAuthConfig(c);
  const options = await generateAuthenticationOptions({
    rpID: config.rpId,
    userVerification: "required",
    allowCredentials: [],
  });
  const challengeSession = randomToken(32);
  const current = now();
  await c.env.DB.prepare(
    `INSERT INTO auth_challenges (id_hash, flow, challenge, created_at, expires_at)
     VALUES (?, 'passkey_login', ?, ?, ?)`,
  ).bind(await sha256(challengeSession), options.challenge, current, expiresIn(5)).run();
  writeChallengeCookie(c, challengeSession, 5 * 60);
  return jsonData(c, options);
});

type PasskeyLoginRow = {
  credential_id: string;
  user_id: string;
  public_key: ArrayBuffer;
  counter: number;
  transports_json: string;
  device_type: "singleDevice" | "multiDevice";
  backed_up: number;
  email: string;
  status: UserRow["status"];
};

auth.post("/passkey/login/verify", async (c) => {
  const challengeSession = readCookie(c, CHALLENGE_COOKIE);
  if (!challengeSession) throw new ApiError(401, "PASSKEY_CHALLENGE_EXPIRED", "ログインを最初からやり直してください。");
  const challengeHash = await sha256(challengeSession);
  const challenge = await consumePasskeyChallenge(c.env.DB, { idHash: challengeHash, flow: "passkey_login", userId: null, sessionId: null });
  clearChallengeCookie(c);
  if (!challenge) throw new ApiError(401, "PASSKEY_CHALLENGE_EXPIRED", "ログインを最初からやり直してください。");

  const response = parseAuthenticationResponse(await c.req.json().catch(() => null));
  const passkey = await c.env.DB.prepare(
    `SELECT p.credential_id, p.user_id, p.public_key, p.counter, p.transports_json,
            p.device_type, p.backed_up, u.email, u.status
     FROM passkeys p JOIN users u ON u.id = p.user_id
     WHERE p.credential_id = ? AND u.status IN ('active', 'deletion_requested')`,
  ).bind(response.id).first<PasskeyLoginRow>();
  if (!passkey) throw new ApiError(401, "PASSKEY_NOT_FOUND", "このパスキーは登録されていません。");
  let verification;
  try {
    verification = await verifyPasskeyAssertion(c, { response, challenge: challenge.challenge, passkey });
  } catch {
    throw new ApiError(401, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  }
  if (!verification.verified) throw new ApiError(401, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  await recordPasskeyUse(c.env.DB, passkey.credential_id, verification.authenticationInfo.newCounter);
  if (passkey.status === "deletion_requested") {
    const redirectTo = await startAccountRestoration(c, {
      userId: passkey.user_id,
      authenticationMethod: "passkey",
      returnTo: null,
      invitationId: null,
    });
    return jsonData(c, { authenticated: false, restorationRequired: true, redirectTo });
  }
  const session = await createSession(c, passkey.user_id, "passkey", { passkeyCredentialId: passkey.credential_id });
  if (await recognizeBrowser(c, passkey.user_id)) {
    c.executionCtx.waitUntil(
      sendLoginNotificationEmail(c.env, {
        email: passkey.email,
        authenticationMethod: "passkey",
        userAgent: session.user_agent,
        ipAddress: requestNetworkKey(c.req.raw),
        occurredAt: session.created_at,
      })
        .catch((error: unknown) => console.error(JSON.stringify({ message: "login email failed", error: String(error) }))),
    );
  }
  return jsonData(c, { authenticated: true, redirectTo: "/app", theme: session.theme });
});

const providerSchema = z.enum(["google", "discord", "github"]);

const oauthStartQuerySchema = z.object({
  invitation: invitationTokenSchema.optional(),
  next: z.string().max(8_000).optional(),
}).strict();

auth.get("/oauth/:provider/start", async (c) => {
  try {
    const parsedProvider = providerSchema.safeParse(c.req.param("provider"));
    if (!parsedProvider.success) throw new ApiError(404, "PROVIDER_NOT_FOUND", "外部サービスが見つかりません。");
    const rawQuery = c.req.query();
    if (rawQuery.mode !== undefined) {
      throw new ApiError(400, "INVALID_OAUTH_MODE", "外部連携はアカウントのセキュリティ設定から開始してください。");
    }
    const query = oauthStartQuerySchema.safeParse(rawQuery);
    if (!query.success) {
      throw new ApiError(422, query.error.issues.some((issue) => issue.path[0] === "invitation")
        ? "INVALID_INVITATION_LINK"
        : "INVALID_LOGIN_REQUEST", "ログインのリクエストを確認できませんでした。");
    }
    const provider: OAuthProvider = parsedProvider.data;
    await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `oauth-start:${requestNetworkKey(c.req.raw)}`);
    const invitationId = query.data.invitation
      ? await invitationIdForToken(c.env.DB, query.data.invitation)
      : null;
    const returnTo = loginReturnPath(query.data.next);
    const oauth = await createOAuthAuthorization(c.env, provider);
    await c.env.DB.prepare(
      `INSERT INTO oauth_flows
        (state_hash, provider, code_verifier, mode, link_user_id, invitation_id, return_to, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      await sha256(oauth.state),
      provider,
      oauth.codeVerifier,
      "login",
      null,
      invitationId,
      returnTo,
      now(),
      expiresIn(10),
    ).run();
    writeOAuthCookie(c, oauth.state, 10 * 60);
    return c.redirect(oauth.url.toString(), 302);
  } catch (error) {
    return redirectToErrorPage(c, error);
  }
});

type OAuthFlowRow = {
  provider: OAuthProvider;
  code_verifier: string;
  mode: "login" | "link";
  link_user_id: string | null;
  invitation_id: string | null;
  return_to: string | null;
  expires_at: number;
};

auth.get("/oauth/:provider/callback", async (c) => {
  const parsedProvider = providerSchema.safeParse(c.req.param("provider"));
  if (!parsedProvider.success) return c.redirect(`${c.env.APP_ORIGIN}/login?error=provider`, 303);
  const provider: OAuthProvider = parsedProvider.data;
  const state = c.req.query("state");
  const code = c.req.query("code");
  const providerError = c.req.query("error");
  const browserState = readCookie(c, OAUTH_COOKIE);
  clearOAuthCookie(c);
  if (!state || !browserState || browserState !== state) {
    return c.redirect(`${c.env.APP_ORIGIN}/login?error=cancelled`, 303);
  }

  let flow: OAuthFlowRow | null = null;
  const redirectOnFailure = (errorCode: string) => {
    if (flow?.mode === "link") {
      return c.redirect(`${c.env.APP_ORIGIN}/app/account/security?link_error=${encodeURIComponent(errorCode)}`, 303);
    }
    const nextQuery = flow?.return_to ? `&next=${encodeURIComponent(flow.return_to)}` : "";
    return c.redirect(`${c.env.APP_ORIGIN}/login?error=${encodeURIComponent(errorCode)}${nextQuery}`, 303);
  };
  try {
    const stateHash = await sha256(state);
    flow = await c.env.DB.prepare(
      `SELECT provider, code_verifier, mode, link_user_id, invitation_id, return_to, expires_at
       FROM oauth_flows WHERE state_hash = ? AND provider = ?`,
    ).bind(stateHash, provider).first<OAuthFlowRow>();
    await c.env.DB.prepare("DELETE FROM oauth_flows WHERE state_hash = ?").bind(stateHash).run();
    if (!flow || flow.expires_at <= now()) throw new ApiError(401, "OAUTH_FLOW_EXPIRED", "外部ログインを最初からやり直してください。");
    if (providerError || !code) return redirectOnFailure("cancelled");
    const accessToken = await exchangeOAuthCode(c.env, provider, code, flow.code_verifier);
    const profile = await fetchOAuthProfile(provider, accessToken);
    const current = now();

    if (flow.mode === "link") {
      const active = await resolveSession(c);
      if (!active || active.user.id !== flow.link_user_id) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "ログインしてください。");
      const conflict = await c.env.DB.prepare(
        "SELECT user_id FROM external_identities WHERE provider = ? AND provider_user_id = ?",
      ).bind(provider, profile.providerUserId).first<{ user_id: string }>();
      if (conflict && conflict.user_id !== active.user.id) {
        throw new ApiError(409, "IDENTITY_ALREADY_LINKED", "この外部アカウントは別のアカウントに連携済みです。");
      }
      const existingProvider = await c.env.DB.prepare(
        "SELECT provider_user_id FROM external_identities WHERE user_id = ? AND provider = ?",
      ).bind(active.user.id, provider).first<{ provider_user_id: string }>();
      if (existingProvider && existingProvider.provider_user_id !== profile.providerUserId) {
        throw new ApiError(409, "PROVIDER_ALREADY_LINKED", `${provider}は別の外部アカウントと連携済みです。`);
      }
      await c.env.DB.prepare(
        `INSERT INTO external_identities
          (id, user_id, provider, provider_user_id, provider_email, provider_email_verified,
           provider_avatar_url, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (provider, provider_user_id)
         DO UPDATE SET provider_email = excluded.provider_email,
                       provider_email_verified = 1,
                       provider_avatar_url = excluded.provider_avatar_url,
                       last_used_at = excluded.last_used_at`,
      ).bind(
        crypto.randomUUID(), active.user.id, provider, profile.providerUserId, profile.email,
        profile.avatarUrl, current, current,
      ).run();
      if (!existingProvider) {
        await audit(c.env.DB, {
          actorUserId: active.user.id,
          action: "account.identity.linked",
          targetType: "user",
          targetId: active.user.id,
          metadata: { provider },
        });
        c.executionCtx.waitUntil(
          sendSecurityChangeNotificationEmail(c.env, {
            email: active.user.email,
            change: { kind: "identity_linked", provider, providerEmail: profile.email },
            userAgent: c.req.header("User-Agent")?.slice(0, 500) ?? "Unknown",
            ipAddress: requestNetworkKey(c.req.raw),
            occurredAt: current,
          })
            .catch((error: unknown) => console.error(JSON.stringify({ message: "identity linked email failed", error: String(error) }))),
        );
      }
      return c.redirect(`${c.env.APP_ORIGIN}/app/account/security?linked=${provider}`, 303);
    }

    const identity = await c.env.DB.prepare(
      `SELECT u.* FROM external_identities i
       JOIN users u ON u.id = i.user_id
       WHERE i.provider = ? AND i.provider_user_id = ?`,
    ).bind(provider, profile.providerUserId).first<UserRow>();
    if (identity && identity.status === "deletion_requested") {
      await c.env.DB.prepare(
        "UPDATE external_identities SET last_used_at = ? WHERE provider = ? AND provider_user_id = ?",
      ).bind(current, provider, profile.providerUserId).run();
      const restorationPath = await startAccountRestoration(c, {
        userId: identity.id,
        authenticationMethod: provider,
        returnTo: flow.return_to,
        invitationId: flow.invitation_id,
      });
      return c.redirect(`${c.env.APP_ORIGIN}${restorationPath}`, 303);
    }
    if (identity && identity.status !== "active") throw new ApiError(401, "ACCOUNT_INACTIVE", "このアカウントは利用できません。");
    let user = identity;
    if (!user) {
      const sameEmail = await c.env.DB.prepare("SELECT status FROM users WHERE email = ?")
        .bind(profile.email)
        .first<{ status: UserRow["status"] }>();
      if (sameEmail?.status === "deletion_requested") {
        throw new ApiError(409, "ACCOUNT_DELETION_REQUESTED", "このメールアドレスのアカウントは削除申請中です。以前と同じ方法でログインすると、削除を取り消せます。");
      }
      if (sameEmail) throw new ApiError(409, "ACCOUNT_LINK_REQUIRED", "このメールアドレスのアカウントへログインし、設定から外部アカウントを連携してください。");
      const userId = crypto.randomUUID();
      const provision = await provisionUserStatements(c.env.DB, {
        id: userId,
        email: profile.email,
        displayName: profile.displayName,
        webauthnUserId: randomToken(32),
        withPersonalCircle: flow.invitation_id === null,
      });
      await c.env.DB.batch([
        ...provision.statements,
        c.env.DB.prepare(
          `INSERT INTO external_identities
            (id, user_id, provider, provider_user_id, provider_email, provider_email_verified,
             provider_avatar_url, created_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        ).bind(
          crypto.randomUUID(), userId, provider, profile.providerUserId, profile.email,
          profile.avatarUrl, current, current,
        ),
      ]);
      if (provision.createdWork) {
        c.executionCtx.waitUntil(
          syncCreatedWorkLanguages(c.env, provision.createdWork).catch((error: unknown) =>
            console.error(JSON.stringify({ message: "initial work language sync failed", error: String(error) })),
          ),
        );
      }
      user = await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>();
    } else {
      await c.env.DB.prepare(
        `UPDATE external_identities SET provider_email = ?, provider_email_verified = 1,
          provider_avatar_url = ?, last_used_at = ?
         WHERE provider = ? AND provider_user_id = ?`,
      ).bind(profile.email, profile.avatarUrl, current, provider, profile.providerUserId).run();
    }
    if (!user) throw new ApiError(500, "ACCOUNT_CREATION_FAILED", "アカウントを作成できませんでした。");
    const session = await createSession(c, user.id, provider, { pendingInvitationId: flow.invitation_id });
    if (await recognizeBrowser(c, user.id)) {
      c.executionCtx.waitUntil(
        sendLoginNotificationEmail(c.env, {
          email: user.email,
          authenticationMethod: provider,
          userAgent: session.user_agent,
          ipAddress: requestNetworkKey(c.req.raw),
          occurredAt: session.created_at,
        })
          .catch((error: unknown) => console.error(JSON.stringify({ message: "login email failed", error: String(error) }))),
      );
    }
    const destination = flow.invitation_id ? PENDING_INVITATION_PATH : flow.return_to ?? "/app";
    const redirectPath = await pathAfterLogin(c.env.DB, user.id, destination);
    return c.redirect(`${c.env.APP_ORIGIN}${redirectPath}`, 303);
  } catch (error) {
    const codeValue = error instanceof ApiError ? error.code : "OAUTH_FAILED";
    console.error(JSON.stringify({ message: "oauth callback failed", provider, mode: flow?.mode ?? null, code: codeValue }));
    return redirectOnFailure(codeValue);
  }
});

const emailLoginRequestSchema = z.object({
  email: z.email().max(254),
  next: z.string().max(8_000).optional(),
}).strict();

const emailLoginConsumeSchema = z.object({
  token: z.string().min(20).max(200),
}).strict();

const emailLoginLinkLifetimeMinutes = 15;

auth.get("/email-login/preview", async (c) => {
  const token = c.req.query("token") ?? "";
  if (token.length < 20 || token.length > 200) {
    throw new ApiError(400, "INVALID_EMAIL_LINK", "リンクが正しくありません。");
  }
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `email-login-preview:${requestNetworkKey(c.req.raw)}`);
  const link = await c.env.DB.prepare(
    `SELECT email FROM email_login_links
     WHERE token_hash = ? AND expires_at > ? AND consumed_at IS NULL`,
  ).bind(await sha256(token), now()).first<{ email: string }>();
  if (!link) throw new ApiError(410, "EMAIL_LINK_EXPIRED", "このログインリンクは使えません。もう一度メールを受け取ってください。");
  return jsonData(c, { email: maskEmail(link.email) });
});

auth.post("/email-login/request", async (c) => {
  const input = await parseJson(c, emailLoginRequestSchema);
  const email = normalizeEmail(input.email);
  const network = requestNetworkKey(c.req.raw);
  await Promise.all([
    enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `email-login:ip:${network}`),
    enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `email-login:email:${email}`),
  ]);
  await Promise.all([
    enforceRateLimit(c.env.DB, `email-login:ip:${network}`, 5, 15 * 60),
    enforceRateLimit(c.env.DB, `email-login:email:${email}`, 3, 15 * 60),
  ]);
  const returnTo = loginReturnPath(input.next);
  const client = await internalSsoClientForReturnPath(c.env.DB, returnTo);
  const token = randomToken(32);
  await c.env.DB.prepare(
    `INSERT INTO email_login_links (token_hash, email, return_to, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(await sha256(token), email, returnTo, now(), expiresIn(emailLoginLinkLifetimeMinutes)).run();
  const loginUrl = `${c.env.APP_ORIGIN}/login/email?token=${encodeURIComponent(token)}`;
  try {
    await sendEmailLoginEmail(c.env, email, loginUrl, client?.displayName ?? null);
  } catch (error) {
    console.error(JSON.stringify({
      event: "email_login_send_failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    throw new ApiError(503, "EMAIL_UNAVAILABLE", "ログインリンクを送れませんでした。しばらくしてから、もう一度お試しください。");
  }
  return jsonData(c, { sent: true }, 202);
});

auth.post("/email-login/consume", async (c) => {
  const input = await parseJson(c, emailLoginConsumeSchema);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `email-login-consume:${requestNetworkKey(c.req.raw)}`);
  const current = now();
  const link = await c.env.DB.prepare(
    `UPDATE email_login_links SET consumed_at = ?
     WHERE token_hash = ? AND expires_at > ? AND consumed_at IS NULL
     RETURNING email, return_to`,
  ).bind(current, await sha256(input.token), current).first<{ email: string; return_to: string | null }>();
  if (!link) throw new ApiError(410, "EMAIL_LINK_EXPIRED", "このログインリンクは使えません。もう一度メールを受け取ってください。");

  let user = await c.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(link.email).first<UserRow>();
  if (user?.status === "deletion_requested") {
    const redirectTo = await startAccountRestoration(c, {
      userId: user.id,
      authenticationMethod: "email",
      returnTo: link.return_to,
      invitationId: null,
    });
    return jsonData(c, { authenticated: false, restorationRequired: true, redirectTo });
  }
  if (user && user.status !== "active") throw new ApiError(401, "ACCOUNT_INACTIVE", "このアカウントは利用できません。");
  if (!user) {
    const userId = crypto.randomUUID();
    const provision = await provisionUserStatements(c.env.DB, {
      id: userId,
      email: link.email,
      displayName: displayNameFromEmail(link.email),
      webauthnUserId: randomToken(32),
      withPersonalCircle: true,
    });
    try {
      await c.env.DB.batch(provision.statements);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) throw new ApiError(409, "ACCOUNT_ALREADY_EXISTS", "このアカウントはすでに登録されています。もう一度お試しください。");
      throw error;
    }
    if (provision.createdWork) {
      c.executionCtx.waitUntil(
        syncCreatedWorkLanguages(c.env, provision.createdWork).catch((error: unknown) =>
          console.error(JSON.stringify({ message: "initial work language sync failed", error: String(error) })),
        ),
      );
    }
    user = await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>();
    if (!user) throw new ApiError(500, "ACCOUNT_CREATION_FAILED", "アカウントを作成できませんでした。");
  }
  const session = await createSession(c, user.id, "email");
  if (await recognizeBrowser(c, user.id)) {
    c.executionCtx.waitUntil(
      sendLoginNotificationEmail(c.env, {
        email: user.email,
        authenticationMethod: "email",
        userAgent: session.user_agent,
        ipAddress: requestNetworkKey(c.req.raw),
        occurredAt: session.created_at,
      })
        .catch((error: unknown) => console.error(JSON.stringify({ message: "login email failed", error: String(error) }))),
    );
  }
  const redirectTo = await pathAfterLogin(c.env.DB, user.id, link.return_to ?? "/app");
  return jsonData(c, { authenticated: true, redirectTo, theme: session.theme });
});

type RestorationTicketRow = {
  user_id: string;
  authentication_method: AuthenticationMethod;
  return_to: string | null;
  invitation_id: string | null;
  email: string;
  deletion_requested_at: number;
};

async function activeRestorationTicket(c: Context<AppEnv>): Promise<{ tokenHash: string; ticket: RestorationTicketRow }> {
  const token = readCookie(c, ACCOUNT_RESTORATION_COOKIE);
  if (!token) throw new ApiError(401, "RESTORATION_EXPIRED", "もう一度ログインしてください。");
  const tokenHash = await sha256(token);
  const ticket = await c.env.DB.prepare(
    `SELECT ticket.user_id, ticket.authentication_method, ticket.return_to, ticket.invitation_id,
            account.email, account.deletion_requested_at
     FROM account_restoration_tickets ticket
     JOIN users account ON account.id = ticket.user_id
     WHERE ticket.token_hash = ? AND ticket.expires_at > ? AND ticket.consumed_at IS NULL
       AND account.status = 'deletion_requested' AND account.deletion_requested_at IS NOT NULL`,
  ).bind(tokenHash, now()).first<RestorationTicketRow>();
  if (!ticket) throw new ApiError(401, "RESTORATION_EXPIRED", "もう一度ログインしてください。");
  return { tokenHash, ticket };
}

auth.get("/account-restoration", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const { ticket } = await activeRestorationTicket(c);
  const circles = await circlesDeletedWithAccountStatement(c.env.DB, ticket.user_id).all<{ id: string; name: string }>();
  return jsonData(c, {
    email: ticket.email,
    deletionRequestedAt: ticket.deletion_requested_at,
    deletesAt: deletesAt(ticket.deletion_requested_at),
    circles: circles.results.map((circle) => ({ id: circle.id, name: circle.name })),
  });
});

const accountRestorationSchema = z.object({
  next: z.string().max(8_000).optional(),
}).strict();

auth.post("/account-restoration", async (c) => {
  const input = await parseJson(c, accountRestorationSchema);
  const { tokenHash, ticket } = await activeRestorationTicket(c);
  const current = now();
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE account_restoration_tickets SET consumed_at = ?
       WHERE token_hash = ? AND consumed_at IS NULL`,
    ).bind(current, tokenHash),
    c.env.DB.prepare(
      `UPDATE circles SET status = 'active', deletion_requested_at = NULL, updated_at = ?
       WHERE status = 'deletion_requested'
         AND deletion_requested_at = (
           SELECT deletion_requested_at FROM users WHERE id = ? AND status = 'deletion_requested'
         )
         AND id IN (SELECT circle_id FROM circle_members WHERE user_id = ?)`,
    ).bind(current, ticket.user_id, ticket.user_id),
    c.env.DB.prepare(
      `UPDATE users SET status = 'active', deletion_requested_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'deletion_requested'`,
    ).bind(current, ticket.user_id),
  ]);
  clearAccountRestorationCookie(c);
  if (results[0]?.meta.changes !== 1 || results[2]?.meta.changes !== 1) {
    throw new ApiError(401, "RESTORATION_EXPIRED", "もう一度ログインしてください。");
  }
  await audit(c.env.DB, {
    actorUserId: ticket.user_id,
    action: "account.restored",
    targetType: "user",
    targetId: ticket.user_id,
    metadata: { restoredCircles: results[1]?.meta.changes ?? 0 },
  });
  const session = await createSession(c, ticket.user_id, ticket.authentication_method, {
    pendingInvitationId: ticket.invitation_id,
  });
  c.executionCtx.waitUntil(
    sendAccountRestoredEmail(c.env, {
      email: ticket.email,
      authenticationMethod: ticket.authentication_method,
      userAgent: session.user_agent,
      ipAddress: requestNetworkKey(c.req.raw),
      occurredAt: session.created_at,
    })
      .catch((error: unknown) => console.error(JSON.stringify({ message: "account restored email failed", error: String(error) }))),
  );
  const destination = ticket.invitation_id
    ? PENDING_INVITATION_PATH
    : ticket.return_to ?? loginReturnPath(input.next) ?? "/app";
  return jsonData(c, { restored: true, redirectTo: await pathAfterLogin(c.env.DB, ticket.user_id, destination) });
});

const emailChangeTokenSchema = z.object({
  token: z.string().min(20).max(200),
}).strict();

const emailChangeInspectSchema = z.object({
  token: z.string().min(20).max(200),
  link: z.enum(["confirm", "cancel", "restore"]),
}).strict();

const EMAIL_CHANGE_RESTORE_MS = EMAIL_CHANGE_REVERT_DAYS * 24 * 60 * 60_000;

type EmailChangeRow = {
  id: string;
  user_id: string;
  old_email: string | null;
  new_email: string;
  expires_at: number;
  consumed_at: number | null;
  cancelled_at: number | null;
  revert_expires_at: number | null;
  reverted_at: number | null;
  reverted_from_email: string | null;
  restored_at: number | null;
};


function emailChangeState(row: EmailChangeRow, current: number): EmailChangeState {
  if (row.restored_at !== null) return "restored";
  if (row.reverted_at !== null) return "reverted";
  if (row.cancelled_at !== null) return "cancelled";
  if (row.consumed_at !== null) {
    return row.revert_expires_at !== null && row.revert_expires_at > current ? "revertable" : "confirmed";
  }
  return row.expires_at > current ? "pending" : "expired";
}

async function findEmailChange(db: D1Database, link: "confirm" | "cancel" | "restore", token: string): Promise<EmailChangeRow | null> {
  const tokenHash = await sha256(token);
  const where = {
    confirm: "r.token_hash = ?1",
    cancel: "(r.cancel_token_hash = ?1 OR r.revert_token_hash = ?1)",
    restore: "r.restore_token_hash = ?1",
  }[link];
  return db.prepare(
    `SELECT r.id, r.user_id, r.old_email, r.new_email, r.expires_at, r.consumed_at, r.cancelled_at,
            r.revert_expires_at, r.reverted_at, r.reverted_from_email, r.restored_at
     FROM email_change_requests r JOIN users u ON u.id = r.user_id
     WHERE ${where} AND u.status = 'active'`,
  ).bind(tokenHash).first<EmailChangeRow>();
}

const emailChangeLinkInvalid = () => new ApiError(404, "EMAIL_CHANGE_LINK_INVALID", "このリンクは正しくないか、使えなくなっています。メールのリンクをそのまま開いてください。");

function emailChangeStateError(state: Exclude<EmailChangeState, "pending" | "revertable">): ApiError {
  switch (state) {
    case "expired":
      return new ApiError(410, "EMAIL_CHANGE_EXPIRED", "この申請は、確認されないまま期限が切れました。メールアドレスは変わっていません。");
    case "cancelled":
      return new ApiError(409, "EMAIL_CHANGE_CANCELLED", "この申請は取り消されたか、新しい申請に置き換えられました。メールアドレスは変わっていません。");
    case "confirmed":
      return new ApiError(409, "EMAIL_CHANGE_CONFIRMED", `この変更は確定済みで、元に戻せる期間（確定から${EMAIL_CHANGE_REVERT_DAYS}日）も過ぎています。`);
    case "reverted":
      return new ApiError(409, "EMAIL_CHANGE_REVERTED", "この変更は、すでに元のメールアドレスに戻されています。");
    case "restored":
      return new ApiError(409, "EMAIL_CHANGE_RESTORED", "この変更は、元に戻されたあと、登録済みのパスキーで本人確認して戻し直されています。変更前のアドレスからは元に戻せません。");
  }
}

auth.post("/email-change/inspect", async (c) => {
  const input = await parseJson(c, emailChangeInspectSchema);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `email-change-inspect:${requestNetworkKey(c.req.raw)}`);
  const request = await findEmailChange(c.env.DB, input.link, input.token);
  if (!request) throw emailChangeLinkInvalid();
  let newEmail = request.new_email;
  if (input.link === "restore") {
    if (request.reverted_from_email === null) throw emailChangeLinkInvalid();
    newEmail = request.reverted_from_email;
  }
  return jsonData(c, {
    state: emailChangeState(request, now()),
    oldEmail: request.old_email === null ? null : input.link === "cancel" ? request.old_email : maskEmail(request.old_email),
    newEmail: input.link === "cancel" ? maskEmail(newEmail) : newEmail,
    confirmedAt: request.consumed_at,
    revertExpiresAt: request.revert_expires_at,
    revertedAt: request.reverted_at,
    restoreExpiresAt: request.reverted_at === null ? null : request.reverted_at + EMAIL_CHANGE_RESTORE_MS,
  });
});

auth.post("/email-change/confirm", async (c) => {
  const input = await parseJson(c, emailChangeTokenSchema);
  const current = now();
  const request = await findEmailChange(c.env.DB, "confirm", input.token);
  if (!request) throw emailChangeLinkInvalid();
  const state = emailChangeState(request, current);
  if (state === "revertable") throw emailChangeStateError("confirmed");
  if (state !== "pending") throw emailChangeStateError(state);
  const conflict = await c.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id <> ?")
    .bind(request.new_email, request.user_id)
    .first<{ id: string }>();
  if (conflict) throw new ApiError(409, "EMAIL_ALREADY_REGISTERED", "このメールアドレスはすでに登録されています。");
  const revertToken = randomToken(32);
  const revertExpiresAt = current + EMAIL_CHANGE_REVERT_DAYS * 24 * 60 * 60_000;
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE email_change_requests
       SET consumed_at = ?, old_email = (SELECT email FROM users WHERE id = ?),
           revert_token_hash = ?, revert_expires_at = ?
       WHERE id = ? AND expires_at > ? AND consumed_at IS NULL AND cancelled_at IS NULL`,
    ).bind(current, request.user_id, await sha256(revertToken), revertExpiresAt, request.id, current),
    c.env.DB.prepare(
      `UPDATE users SET email = ?, email_verified_at = ?, updated_at = ?
       WHERE id = ? AND EXISTS (
         SELECT 1 FROM email_change_requests WHERE id = ? AND consumed_at = ?
       )`,
    ).bind(request.new_email, current, current, request.user_id, request.id, current),
  ]);
  if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
    throw new ApiError(410, "EMAIL_CHANGE_EXPIRED", "この申請は、確認されないまま期限が切れました。メールアドレスは変わっていません。");
  }
  const confirmed = await c.env.DB.prepare("SELECT old_email FROM email_change_requests WHERE id = ?")
    .bind(request.id).first<{ old_email: string }>();
  if (!confirmed) throw new ApiError(500, "EMAIL_CHANGE_NOT_FOUND", "メールアドレスの変更を確認できませんでした。");
  await audit(c.env.DB, {
    actorUserId: request.user_id,
    action: "account.email_changed",
    targetType: "user",
    targetId: request.user_id,
  });
  const revertUrl = `${c.env.APP_ORIGIN}/email-change/cancel?token=${encodeURIComponent(revertToken)}`;
  c.executionCtx.waitUntil(
    sendEmailChangedEmail(c.env, {
      oldEmail: confirmed.old_email,
      newEmail: request.new_email,
      occurredAt: current,
      revertExpiresAt,
    }, revertUrl)
      .catch((error: unknown) => console.error(JSON.stringify({ message: "email changed notice failed", error: String(error) }))),
  );
  return jsonData(c, { changed: true });
});

auth.post("/email-change/cancel", async (c) => {
  const input = await parseJson(c, emailChangeTokenSchema);
  const current = now();
  const request = await findEmailChange(c.env.DB, "cancel", input.token);
  if (!request) throw emailChangeLinkInvalid();
  const state = emailChangeState(request, current);
  if (state === "pending") {
    const results = await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE email_change_requests SET cancelled_at = ?
         WHERE id = ? AND consumed_at IS NULL AND cancelled_at IS NULL`,
      ).bind(current, request.id),
      c.env.DB.prepare(
        "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      ).bind(current, request.user_id),
    ]);
    if (results[0]?.meta.changes !== 1) throw emailChangeLinkInvalid();
    clearSessionCookie(c);
    await audit(c.env.DB, {
      actorUserId: request.user_id,
      action: "account.email_change.cancelled",
      targetType: "user",
      targetId: request.user_id,
    });
    return jsonData(c, { result: "cancelled" as const });
  }
  if (state !== "revertable") throw emailChangeStateError(state);
  if (request.old_email === null) throw new ApiError(500, "EMAIL_CHANGE_NOT_FOUND", "変更前のメールアドレスを確認できませんでした。");
  const conflict = await c.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id <> ?")
    .bind(request.old_email, request.user_id)
    .first<{ id: string }>();
  if (conflict) {
    throw new ApiError(409, "EMAIL_CHANGE_REVERT_CONFLICT", "変更前のメールアドレスは、ほかのアカウントで使われているため、元に戻せません。");
  }
  const removed = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?")
    .bind(request.user_id).first<{ email: string }>();
  if (!removed) throw emailChangeLinkInvalid();
  const restoreToken = randomToken(32);
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE email_change_requests SET reverted_at = ?, reverted_from_email = ?, restore_token_hash = ?
       WHERE id = ? AND reverted_at IS NULL AND revert_expires_at > ?`,
    ).bind(current, removed.email, await sha256(restoreToken), request.id, current),
    c.env.DB.prepare(
      `UPDATE users SET email = ?, email_verified_at = ?, updated_at = ?
       WHERE id = ? AND EXISTS (
         SELECT 1 FROM email_change_requests WHERE id = ? AND reverted_at = ?
       )`,
    ).bind(request.old_email, current, current, request.user_id, request.id, current),
    c.env.DB.prepare(
      `UPDATE email_change_requests SET revert_expires_at = ?
       WHERE user_id = ? AND id <> ? AND reverted_at IS NULL AND revert_expires_at > ?`,
    ).bind(current, request.user_id, request.id, current),
    c.env.DB.prepare(
      `UPDATE email_change_requests SET cancelled_at = ?
       WHERE user_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL`,
    ).bind(current, request.user_id),
  ]);
  if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) throw emailChangeStateError("confirmed");
  await revokeAllUserAccess(c.env, request.user_id);
  clearSessionCookie(c);
  await audit(c.env.DB, {
    actorUserId: request.user_id,
    action: "account.email_change.reverted",
    targetType: "user",
    targetId: request.user_id,
  });
  c.executionCtx.waitUntil(
    sendEmailChangeRevertedEmail(c.env, {
      restoredEmail: request.old_email,
      removedEmail: removed.email,
      occurredAt: current,
      restoreExpiresAt: current + EMAIL_CHANGE_RESTORE_MS,
    }, `${c.env.APP_ORIGIN}/email-change/restore?token=${encodeURIComponent(restoreToken)}`)
      .catch((error: unknown) => console.error(JSON.stringify({ message: "email change reverted notice failed", error: String(error) }))),
  );
  return jsonData(c, { result: "reverted" as const });
});

const emailChangeRestoreSchema = z.object({
  token: z.string().min(20).max(200),
  authorization: z.string().min(1).max(200),
}).strict();

auth.post("/email-change/restore", async (c) => {
  const input = await parseJson(c, emailChangeRestoreSchema);
  const active = await resolveSession(c);
  if (!active) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "ログインしてください。");
  const { user, session } = active;
  const current = now();
  const request = await findEmailChange(c.env.DB, "restore", input.token);
  if (!request || request.user_id !== user.id || request.reverted_from_email === null || request.old_email === null) {
    throw emailChangeLinkInvalid();
  }
  const state = emailChangeState(request, current);
  if (state !== "reverted") {
    throw state === "restored" ? emailChangeStateError("restored") : emailChangeLinkInvalid();
  }
  if (request.reverted_at === null || request.reverted_at + EMAIL_CHANGE_RESTORE_MS <= current) {
    throw new ApiError(410, "EMAIL_CHANGE_RESTORE_EXPIRED", `戻し直せる期間（元に戻されてから${EMAIL_CHANGE_REVERT_DAYS}日）を過ぎています。`);
  }
  if (user.email !== request.old_email) {
    throw new ApiError(409, "EMAIL_CHANGE_RESTORE_SUPERSEDED", "元に戻されたあと、メールアドレスがさらに変更されているため、戻し直せません。");
  }
  const method = await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: user.id,
    sessionId: session.id,
    action: "email_change",
  });
  if (method !== "passkey") throw new ApiError(401, "REAUTHENTICATION_REQUIRED", "登録済みのパスキーで本人確認してください。");
  const conflict = await c.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id <> ?")
    .bind(request.reverted_from_email, user.id)
    .first<{ id: string }>();
  if (conflict) throw new ApiError(409, "EMAIL_ALREADY_REGISTERED", "このメールアドレスは、ほかのアカウントで使われているため、戻し直せません。");
  const restored = "EXISTS (SELECT 1 FROM email_change_requests WHERE id = ? AND restored_at = ?)";
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE email_change_requests SET restored_at = ?
       WHERE id = ? AND restored_at IS NULL AND reverted_at > ?
         AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)
       RETURNING id`,
    ).bind(current, request.id, current - EMAIL_CHANGE_RESTORE_MS, user.id, request.old_email),
    c.env.DB.prepare(
      `UPDATE users SET email = ?, email_verified_at = ?, updated_at = ?
       WHERE id = ? AND ${restored}
       RETURNING id`,
    ).bind(request.reverted_from_email, current, current, user.id, request.id, current),
    c.env.DB.prepare(
      `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL AND ${restored}`,
    ).bind(current, user.id, session.id, request.id, current),
    c.env.DB.prepare(
      `UPDATE circle_integration_user_grants SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND ${restored}`,
    ).bind(current, user.id, request.id, current),
    c.env.DB.prepare(
      `UPDATE email_change_requests SET revert_expires_at = ?
       WHERE user_id = ? AND revert_expires_at > ? AND ${restored}`,
    ).bind(current, user.id, current, request.id, current),
    c.env.DB.prepare(
      `UPDATE email_change_requests SET cancelled_at = ?
       WHERE user_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL AND ${restored}`,
    ).bind(current, user.id, request.id, current),
  ]);
  if (results[0]?.results.length !== 1 || results[1]?.results.length !== 1) {
    throw new ApiError(409, "EMAIL_CHANGE_RESTORE_SUPERSEDED", "メールアドレスの状態が変わったため、戻し直せませんでした。このページを開き直してください。");
  }
  await revokeUserGrants(c.env, user.id);
  await audit(c.env.DB, {
    actorUserId: user.id,
    action: "account.email_change.restored",
    targetType: "user",
    targetId: user.id,
  });
  c.executionCtx.waitUntil(
    sendEmailChangeRestoredEmail(c.env, { restoredEmail: request.reverted_from_email, removedEmail: request.old_email, occurredAt: current })
      .catch((error: unknown) => console.error(JSON.stringify({ message: "email change restored notice failed", error: String(error) }))),
  );
  return jsonData(c, { result: "restored" as const });
});

export const logoutRequestSchema = z.object({
  scope: z.enum(["local", "all"]),
}).strict();

auth.post("/logout", async (c) => {
  const input = await parseJson(c, logoutRequestSchema);
  const active = await resolveSession(c);
  if (active && input.scope === "all") {
    await revokeOwnedSession(c.env.DB, active.user.id, active.session.id);
  }
  clearSessionCookie(c);
  return jsonData(c, { loggedOut: true, scope: input.scope });
});

export default auth;
