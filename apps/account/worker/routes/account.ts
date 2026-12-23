import { DEFAULT_HOME_SERVICES } from "../../shared/account-types";
import { renamePasskey, setAccountAvatar, updateAccountProfile } from "../core/account-operations";
import { revokeOwnedSessionWithChange } from "../core/session-revocation";
import { deleteMediaObjects, readImageUpload, serveMediaObject } from "../core/media";
import { consumePasskeyChallenge, consumeReauthenticationChallenge } from "../core/challenges";
import { permissionsForRole, type Permission } from "../core/permissions";
import { resolveWorkspaceSwitchForCircleIds } from "../core/internal-nav";
import { workLanguagesFromRow, type WorkLanguageRow } from "../core/work-languages";
import { Hono } from "hono";
import { z } from "zod";
import { versionedMediaUrl } from "../../shared/media";
import type { AppEnv, OAuthProvider, SessionRow } from "../types";
import { deviceAndBrowserName, requireAuth } from "../core/auth";
import { audit, enforceBindingRateLimit, enforceRateLimit, requestNetworkKey } from "../core/db";
import { loginNoticeStatement, isMissingNotificationSettingsTable } from "../core/notification-settings";
import { expiresIn, normalizeEmail, now, randomToken, sha256 } from "../core/crypto";
import {
  formatBrowserSummary,
  sendAccountDeletionRequestedEmail,
  sendEmailChangeEmail,
  sendEmailChangeNoticeEmail,
  sendPasskeyAddCodeEmail,
  sendSecurityChangeNotificationEmail,
  PASSKEY_ADD_CODE_TTL_MINUTES,
} from "../core/email";
import { accountDeletionBlockers, revokeUserGrants, revokeAllUserAccess } from "../core/deletion";
import { deletesAt, restorableCirclesStatement, type RestorableCircleRow } from "../core/restoration";
import {
  deliverServiceDeletionNotifications,
  memberCircleDeletionNotificationStatements,
} from "../core/service-deletion-notifications";
import {
  ApiError,
  CHALLENGE_COOKIE,
  REAUTHENTICATION_COOKIE,
  clearChallengeCookie,
  clearReauthenticationCookie,
  clearSessionCookie,
  jsonData,
  parseJson,
  readCookie,
  writeChallengeCookie,
  writeOAuthCookie,
  writeReauthenticationCookie,
  writeThemeCookie,
} from "../core/http";
import {
  consumeSensitiveActionAuthorization,
  issueSensitiveActionAuthorization,
  emailCodeWindow,
  passkeyAddByEmailCodeUntil,
  sensitiveActionSchema,
  type ReauthenticationMethod,
} from "../core/sensitive-action";
import { createOAuthAuthorization } from "../core/oauth";

const account = new Hono<AppEnv>();
account.use("*", requireAuth);

type IdentityPublic = {
  id: string;
  provider: OAuthProvider;
  provider_email: string | null;
  created_at: number;
  last_used_at: number;
};

type PasskeyPublic = {
  credential_id: string;
  name: string;
  device_type: "singleDevice" | "multiDevice";
  backed_up: number;
  created_at: number;
  last_used_at: number | null;
  created_user_agent: string | null;
  added_with_email_code: number;
  email_code_reviewed_at: number | null;
};

function passkeyReviewStatement(db: D1Database, session: SessionRow) {
  return db.prepare(
    `SELECT p.added_with_email_code FROM sessions s
     JOIN passkeys p ON p.credential_id = s.passkey_credential_id AND p.user_id = s.user_id
     WHERE s.id = ?`,
  ).bind(session.id);
}

async function canReviewEmailCodePasskeys(db: D1Database, session: SessionRow): Promise<boolean> {
  if (session.authentication_method !== "passkey") return false;
  const row = await passkeyReviewStatement(db, session).first<{ added_with_email_code: number }>();
  return row?.added_with_email_code === 0;
}

type CircleSummary = {
  id: string;
  name: string;
  icon_key: string | null;
  role: "owner" | "admin" | "member";
  joined_at: number;
  created_at: number;
  updated_at: number;
  work_count: number | null;
  member_count: number | null;
};

function sessionCookieMaxAge(session: SessionRow): number {
  return Math.max(0, Math.floor((session.absolute_expires_at - now()) / 1000));
}

type SavedContextRow = {
  circle_id: string | null;
  work_id: string | null;
  revision: number;
  updated_at: number;
  active_work: string | null;
};

const PASSKEY_BOOTSTRAP_WINDOW_MS = 10 * 60_000;

async function loadAccountSnapshot(c: import("hono").Context<AppEnv>, bootstrap = false) {
  const user = c.get("user");
  const session = c.get("session");
  const db = c.env.DB;
  const current = now();
  const window = emailCodeWindow(db, session);
  const check = session.authentication_method === "passkey" ? passkeyReviewStatement(db, session) : window?.reverted;
  const statements = [
    c.env.DB.prepare(
      "SELECT id, provider, provider_email, created_at, last_used_at FROM external_identities WHERE user_id = ? ORDER BY provider",
    ).bind(user.id),
    c.env.DB.prepare(
      `SELECT credential_id, name, device_type, backed_up, created_at, last_used_at, created_user_agent,
              added_with_email_code, email_code_reviewed_at
       FROM passkeys WHERE user_id = ? ORDER BY created_at`,
    ).bind(user.id),
    c.env.DB.prepare(
      `SELECT id, user_id, token_hash, device_name, user_agent, country, created_at,
              last_used_at, expires_at, revoked_at, authentication_method
       FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY last_used_at DESC`,
    ).bind(user.id, current),
    c.env.DB.prepare(
      `SELECT c.id, c.name, c.icon_key, m.role, m.joined_at, c.created_at, c.updated_at,
              CASE WHEN m.role IN ('owner', 'admin') OR EXISTS (
                SELECT 1 FROM member_permission_groups mpg JOIN permission_group_permissions pgp ON pgp.group_id = mpg.group_id
                WHERE mpg.circle_id = c.id AND mpg.user_id = m.user_id AND pgp.permission = 'work.view'
              ) THEN (SELECT COUNT(*) FROM works w WHERE w.circle_id = c.id AND w.status = 'active') ELSE NULL END AS work_count,
              CASE WHEN m.role IN ('owner', 'admin') OR EXISTS (
                SELECT 1 FROM member_permission_groups mpg JOIN permission_group_permissions pgp ON pgp.group_id = mpg.group_id
                WHERE mpg.circle_id = c.id AND mpg.user_id = m.user_id AND pgp.permission = 'member.view'
              ) THEN (SELECT COUNT(*) FROM circle_members cm JOIN users member_user ON member_user.id = cm.user_id AND member_user.status = 'active' WHERE cm.circle_id = c.id) ELSE NULL END AS member_count
       FROM circle_members m JOIN circles c ON c.id = m.circle_id
       JOIN users u ON u.id = m.user_id AND u.status = 'active'
       WHERE m.user_id = ? AND c.status = 'active'
       ORDER BY c.name COLLATE NOCASE`,
    ).bind(user.id),
    restorableCirclesStatement(c.env.DB, user.id),
    ...(bootstrap ? [
      db.prepare(`SELECT ctx.circle_id, ctx.work_id, ctx.revision, ctx.updated_at, w.id AS active_work
        FROM account_work_contexts ctx LEFT JOIN works w
        ON w.id = ctx.work_id AND w.circle_id = ctx.circle_id AND w.status = 'active'
        WHERE ctx.user_id = ?`).bind(user.id),
      db.prepare(`SELECT DISTINCT mpg.circle_id, pgp.permission FROM member_permission_groups mpg
        JOIN permission_group_permissions pgp ON pgp.group_id = mpg.group_id
        WHERE mpg.user_id = ? AND mpg.circle_id IN (SELECT circle_id FROM circle_members WHERE user_id = ?)`).bind(user.id, user.id),
    ] : []),
    ...(check ? [check] : []),
  ];
  const rows = await db.batch([...statements, loginNoticeStatement(db, user.id)]).catch(async error => {
    if (!isMissingNotificationSettingsTable(error)) throw error;
    return db.batch(statements);
  });
  const [identities, passkeys, sessions, circles, deletionRequestedCircles] = rows as [
    D1Result<IdentityPublic>, D1Result<PasskeyPublic>, D1Result<SessionRow>, D1Result<CircleSummary>, D1Result<RestorableCircleRow>,
  ];
  const notice = rows[statements.length]?.results[0] as { login_notice: number } | undefined;
  const loginNotice = notice ? Boolean(notice.login_notice) : true;
  const checked = check ? rows[statements.length - 1]?.results[0] as { added_with_email_code?: number } | undefined : undefined;
  const emailCodePasskeyReview = session.authentication_method === "passkey" && checked?.added_with_email_code === 0;
  const emailCodeUntil = window && !checked ? window.until : null;
  writeThemeCookie(c, user.theme, sessionCookieMaxAge(session));
  const snapshot = {
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      theme: user.theme,
      developerMode: Boolean(user.developer_mode),
      defaultHomeService: user.default_home_service,
      avatarUrl: user.avatar_key ? versionedMediaUrl("/api/v1/account/me/avatar", user.updated_at) : null,
      createdAt: user.created_at,
      loginNotice,
    },
    identities: identities.results.map((identity) => ({
      id: identity.id,
      provider: identity.provider,
      email: identity.provider_email,
      createdAt: identity.created_at,
      lastUsedAt: identity.last_used_at,
    })),
    passkeyBootstrapRequiresReauth: passkeys.results.length === 0 && session.created_at < current - PASSKEY_BOOTSTRAP_WINDOW_MS,
    passkeys: passkeys.results.map((passkey) => ({
      id: passkey.credential_id,
      name: passkey.name,
      deviceType: passkey.device_type,
      backedUp: Boolean(passkey.backed_up),
      createdAt: passkey.created_at,
      lastUsedAt: passkey.last_used_at,
      createdOn: passkey.created_user_agent === null ? null : deviceAndBrowserName(passkey.created_user_agent),
      addedWithEmailCode: passkey.added_with_email_code === 1,
    })),
    emailCodePasskeysToReview: emailCodePasskeyReview
      ? passkeys.results
        .filter((passkey) => passkey.added_with_email_code === 1 && passkey.email_code_reviewed_at === null)
        .map((passkey) => passkey.credential_id)
      : [],
    sessions: sessions.results.map((session) => ({
      id: session.id,
      deviceName: session.device_name,
      userAgent: session.user_agent,
      browser: formatBrowserSummary(session.user_agent),
      country: session.country,
      createdAt: session.created_at,
      lastUsedAt: session.last_used_at,
      expiresAt: session.expires_at,
      current: session.id === c.get("session").id,
      authenticationMethod: session.authentication_method,
    })),
    passkeyAddByEmailCodeUntil: emailCodeUntil,
    circles: circles.results.map((circle) => ({
      id: circle.id,
      name: circle.name,
      iconUrl: circle.icon_key ? versionedMediaUrl(`/api/v1/circles/${circle.id}/icon`, circle.updated_at) : null,
      role: circle.role,
      joinedAt: circle.joined_at,
      workCount: circle.work_count,
      memberCount: circle.member_count,
    })),
    deletionRequestedCircles: deletionRequestedCircles.results.map((circle) => ({
      id: circle.id,
      name: circle.name,
      deletionRequestedAt: circle.deletion_requested_at,
      deletesAt: deletesAt(circle.deletion_requested_at),
    })),
  };
  if (!bootstrap) return snapshot;
  const saved = rows[5]!.results[0] as SavedContextRow | undefined;
  const groups = rows[6]!.results as { circle_id: string; permission: Permission }[];
  const permissions = (circle: CircleSummary) => permissionsForRole(circle.role,
    groups.filter(row => row.circle_id === circle.id).map(row => row.permission));
  const savedCircle = circles.results.find(circle => circle.id === saved?.circle_id);
  const workContextStale = Boolean(saved?.circle_id && (!savedCircle ||
    (saved.work_id && (!saved.active_work || !permissions(savedCircle).has("work.view")))));
  const context = !workContextStale && saved?.circle_id ? { circleId: saved.circle_id, workId: saved.work_id } : null;
  const workContext = { context, revision: saved?.revision ?? 0, updatedAt: workContextStale ? null : saved?.updated_at ?? null };
  const requestedCircleId = c.req.query("circleId");
  const circle = circles.results.find(row => row.id === requestedCircleId)
    ?? (context ? savedCircle : circles.results.length === 1 ? circles.results[0] : undefined);
  const selectedCircle = circle ? await loadSelectedCircle(db, circle, permissions(circle),
    c.req.query("workId") ?? context?.workId ?? null, c.req.query("works") === "omit") : null;
  const workspaceSwitch = resolveWorkspaceSwitchForCircleIds(
    c.env,
    snapshot.circles.map((circle) => circle.id),
  );
  return { ...snapshot, workContext, workContextStale, selectedCircle, ...(workspaceSwitch ? { workspaceSwitch } : {}) };
}

type WorkRow = WorkLanguageRow & { id: string; name: string; icon_key: string | null; created_at: number; updated_at: number };

async function loadSelectedCircle(db: D1Database, circle: CircleSummary, permissions: Set<Permission>, workId: string | null, omit: boolean) {
  const includeWorks = permissions.has("work.view") && !omit;
  const selectedOnly = permissions.has("work.view") && omit && workId;
  const statements = [db.prepare("SELECT domain FROM circle_email_domains WHERE circle_id = ? ORDER BY domain").bind(circle.id)];
  if (includeWorks || selectedOnly) {
    statements.push(db.prepare(
      `SELECT id, name, icon_key, primary_locale, enabled_locales_json, created_at, updated_at
       FROM works WHERE circle_id = ? AND status = 'active' ${selectedOnly ? "AND id = ?" : "ORDER BY name COLLATE NOCASE"}`,
    ).bind(circle.id, ...(selectedOnly ? [selectedOnly] : [])));
  }
  const [domains, workRows] = await db.batch(statements);
  const works = ((workRows?.results ?? []) as WorkRow[]).map(row => ({
    id: row.id,
    name: row.name,
    iconUrl: row.icon_key ? versionedMediaUrl(`/api/v1/circles/${circle.id}/works/${row.id}/icon`, row.updated_at) : null,
    languageSettings: workLanguagesFromRow(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
  return {
    id: circle.id,
    name: circle.name,
    iconUrl: circle.icon_key ? versionedMediaUrl(`/api/v1/circles/${circle.id}/icon`, circle.updated_at) : null,
    role: circle.role,
    permissions: [...permissions],
    allowedEmailDomains: (domains!.results as { domain: string }[]).map(row => row.domain),
    createdAt: circle.created_at,
    updatedAt: circle.updated_at,
    works: includeWorks ? works : null,
    selectedWork: works.find(work => work.id === workId) ?? null,
  };
}

account.get("/me", async (c) => jsonData(c, await loadAccountSnapshot(c)));
account.get("/bootstrap", async (c) => jsonData(c, await loadAccountSnapshot(c, true)));

const reauthenticationOptionsSchema = z.object({ action: sensitiveActionSchema });

account.post("/me/reauthentication/options", async (c) => {
  const input = await parseJson(c, reauthenticationOptionsSchema);
  const user = c.get("user");
  const session = c.get("session");
  const passkeys = await c.env.DB.prepare(
    "SELECT credential_id, transports_json FROM passkeys WHERE user_id = ? ORDER BY created_at",
  ).bind(user.id).all<{ credential_id: string; transports_json: string }>();
  if (passkeys.results.length === 0) {
    throw new ApiError(409, "PASSKEY_REQUIRED", "本人確認に使用するパスキーを登録してください。");
  }
  const { authenticationOptions } = await import("../core/webauthn");
  const options = await authenticationOptions(c, passkeys.results);
  const challengeSession = randomToken(32);
  const current = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `DELETE FROM sensitive_action_challenges
       WHERE expires_at <= ? OR (user_id = ? AND session_id = ?)`,
    ).bind(current, user.id, session.id),
    c.env.DB.prepare(
      `DELETE FROM sensitive_action_authorizations
       WHERE expires_at <= ? OR consumed_at IS NOT NULL`,
    ).bind(current),
    c.env.DB.prepare(
      `INSERT INTO sensitive_action_challenges
        (id_hash, user_id, session_id, action, challenge, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      await sha256(challengeSession),
      user.id,
      session.id,
      input.action,
      options.challenge,
      current,
      expiresIn(5),
    ),
  ]);
  writeReauthenticationCookie(c, challengeSession, 5 * 60);
  return jsonData(c, options);
});

const reauthenticationVerifySchema = z.object({
  action: sensitiveActionSchema,
  response: z.unknown(),
});

type ReauthenticationPasskey = {
  credential_id: string;
  user_id: string;
  public_key: ArrayBuffer;
  counter: number;
  transports_json: string;
  device_type: "singleDevice" | "multiDevice";
  backed_up: number;
};

account.post("/me/reauthentication/verify", async (c) => {
  const input = await parseJson(c, reauthenticationVerifySchema);
  const user = c.get("user");
  const session = c.get("session");
  const challengeSession = readCookie(c, REAUTHENTICATION_COOKIE);
  if (!challengeSession) {
    throw new ApiError(401, "REAUTHENTICATION_EXPIRED", "本人確認を最初からやり直してください。");
  }
  const challengeHash = await sha256(challengeSession);
  const challenge = await consumeReauthenticationChallenge(c.env.DB, {
    idHash: challengeHash, userId: user.id, sessionId: session.id, action: input.action,
  });
  clearReauthenticationCookie(c);
  if (!challenge) {
    throw new ApiError(401, "REAUTHENTICATION_EXPIRED", "本人確認を最初からやり直してください。");
  }

  const { parseAuthenticationResponse, verifyPasskeyAssertion, recordPasskeyUse } =
    await import("../core/webauthn");
  const response = parseAuthenticationResponse(input.response);
  const passkey = await c.env.DB.prepare(
    `SELECT credential_id, user_id, public_key, counter, transports_json, device_type, backed_up
     FROM passkeys WHERE credential_id = ? AND user_id = ?`,
  ).bind(response.id, user.id).first<ReauthenticationPasskey>();
  if (!passkey || (response.response.userHandle && response.response.userHandle !== user.webauthn_user_id)) {
    throw new ApiError(401, "PASSKEY_VERIFICATION_FAILED", "このアカウントのパスキーを確認できませんでした。");
  }
  let verification;
  try {
    verification = await verifyPasskeyAssertion(c, { response, challenge: challenge.challenge, passkey });
  } catch {
    throw new ApiError(401, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  }
  if (!verification.verified) {
    throw new ApiError(401, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  }
  await recordPasskeyUse(c.env.DB, passkey.credential_id, verification.authenticationInfo.newCounter);
  return jsonData(c, await issueSensitiveActionAuthorization(c.env.DB, {
    userId: user.id,
    sessionId: session.id,
    action: input.action,
    method: "passkey",
  }));
});

const emailCodeRequestSchema = z.object({ action: z.literal("passkey_add") }).strict();
const emailCodeVerifySchema = z.object({
  action: z.literal("passkey_add"),
  code: z.string().regex(/^\d{6}$/u),
}).strict();

const EMAIL_CODE_MAX_FAILED_ATTEMPTS = 5;

async function requirePasskeyAddByEmailCode(db: D1Database, session: SessionRow): Promise<void> {
  if (await passkeyAddByEmailCodeUntil(db, session) === null) {
    throw new ApiError(403, "EMAIL_CODE_NOT_AVAILABLE", "この端末では、メールの確認コードで本人確認できません。登録済みのパスキーで本人確認してください。");
  }
}

function emailCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0]! >= limit);
  return String(value[0]! % 1_000_000).padStart(6, "0");
}

account.post("/me/reauthentication/email-code", async (c) => {
  const input = await parseJson(c, emailCodeRequestSchema);
  const user = c.get("user");
  const session = c.get("session");
  await requirePasskeyAddByEmailCode(c.env.DB, session);
  await enforceBindingRateLimit(c.env.AUTH_IP_LIMITER, `sensitive-action-email-code:${user.id}`);
  await enforceRateLimit(c.env.DB, `sensitive-action-email-code:${user.id}`, 5, 15 * 60);
  const id = crypto.randomUUID();
  const code = emailCode();
  const current = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `DELETE FROM sensitive_action_email_codes
       WHERE expires_at <= ? OR (user_id = ? AND session_id = ? AND action = ?)`,
    ).bind(current, user.id, session.id, input.action),
    c.env.DB.prepare(
      `INSERT INTO sensitive_action_email_codes
        (id, user_id, session_id, action, code_hash, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, session.id, input.action, await sha256(`${id}:${code}`), current, expiresIn(PASSKEY_ADD_CODE_TTL_MINUTES)),
  ]);
  await sendPasskeyAddCodeEmail(c.env, {
    email: user.email,
    code,
    userAgent: c.req.header("User-Agent")?.slice(0, 500) ?? "Unknown",
    ipAddress: requestNetworkKey(c.req.raw),
    occurredAt: current,
  });
  await audit(c.env.DB, {
    actorUserId: user.id,
    action: "account.reauthentication.email_code_sent",
    targetType: "user",
    targetId: user.id,
    metadata: { action: input.action },
  });
  return jsonData(c, { sent: true, expiresInSeconds: PASSKEY_ADD_CODE_TTL_MINUTES * 60 }, 202);
});

account.post("/me/reauthentication/email-code/verify", async (c) => {
  const input = await parseJson(c, emailCodeVerifySchema);
  const user = c.get("user");
  const session = c.get("session");
  await requirePasskeyAddByEmailCode(c.env.DB, session);
  const current = now();
  const row = await c.env.DB.prepare(
    `SELECT id FROM sensitive_action_email_codes
     WHERE user_id = ? AND session_id = ? AND action = ? AND consumed_at IS NULL AND expires_at > ?`,
  ).bind(user.id, session.id, input.action, current).first<{ id: string }>();
  if (!row) {
    throw new ApiError(401, "EMAIL_CODE_EXPIRED", "確認コードの有効期限が切れました。もう一度コードを送ってください。");
  }
  const attempt = await c.env.DB.prepare(
    `UPDATE sensitive_action_email_codes
     SET consumed_at = CASE WHEN code_hash = ?1 THEN ?2 ELSE NULL END,
         failed_attempts = failed_attempts + CASE WHEN code_hash = ?1 THEN 0 ELSE 1 END
     WHERE id = ?3 AND consumed_at IS NULL AND expires_at > ?2 AND failed_attempts < ?4
     RETURNING consumed_at`,
  ).bind(await sha256(`${row.id}:${input.code}`), current, row.id, EMAIL_CODE_MAX_FAILED_ATTEMPTS)
    .first<{ consumed_at: number | null }>();
  if (!attempt) {
    const locked = await c.env.DB.prepare(
      "SELECT 1 AS present FROM sensitive_action_email_codes WHERE id = ? AND consumed_at IS NULL AND expires_at > ? AND failed_attempts >= ?",
    ).bind(row.id, current, EMAIL_CODE_MAX_FAILED_ATTEMPTS).first<{ present: number }>();
    if (locked) {
      throw new ApiError(429, "EMAIL_CODE_LOCKED", "確認コードを何度もまちがえたため、このコードは使えなくなりました。もう一度コードを送ってください。");
    }
    throw new ApiError(401, "EMAIL_CODE_EXPIRED", "確認コードの有効期限が切れました。もう一度コードを送ってください。");
  }
  if (attempt.consumed_at === null) {
    throw new ApiError(401, "EMAIL_CODE_INVALID", "確認コードが違います。メールに届いた6桁の数字を入力してください。");
  }
  return jsonData(c, await issueSensitiveActionAuthorization(c.env.DB, {
    userId: user.id,
    sessionId: session.id,
    action: input.action,
    method: "email_code",
  }));
});

const profileSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  theme: z.enum(["system", "light", "dark"]).optional(),
  developerMode: z.boolean().optional(),
  defaultHomeService: z.enum(DEFAULT_HOME_SERVICES).optional(),
  loginNotice: z.boolean().optional(),
}).strict().refine((value) =>
  value.displayName !== undefined
  || value.theme !== undefined
  || value.developerMode !== undefined || value.defaultHomeService !== undefined
  || value.loginNotice !== undefined,
);

account.patch("/me", async (c) => {
  const input = await parseJson(c, profileSchema);
  const user = c.get("user");
  await updateAccountProfile(c.env, { userId: user.id, auditMetadata: {} }, input, input.loginNotice);
  if (input.theme !== undefined) writeThemeCookie(c, input.theme, sessionCookieMaxAge(c.get("session")));
  const developerMode = input.developerMode !== undefined ? input.developerMode : Boolean(user.developer_mode);
  return jsonData(c, {
    updated: true,
    developerMode,
    defaultHomeService: input.defaultHomeService ?? user.default_home_service,
    ...(input.theme !== undefined ? { theme: input.theme } : {}),
    ...(input.loginNotice !== undefined ? { loginNotice: input.loginNotice } : {}),
  });
});

const emailChangeSchema = z.object({
  email: z.email().max(254),
  authorization: z.string().min(1).max(200),
});

account.post("/me/email-change", async (c) => {
  const input = await parseJson(c, emailChangeSchema);
  const user = c.get("user");
  const newEmail = normalizeEmail(input.email);
  if (newEmail === user.email) throw new ApiError(409, "EMAIL_UNCHANGED", "現在と同じメールアドレスです。");
  await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: user.id,
    sessionId: c.get("session").id,
    action: "email_change",
  });
  const conflict = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(newEmail).first<{ id: string }>();
  if (conflict) throw new ApiError(409, "EMAIL_ALREADY_REGISTERED", "このメールアドレスはすでに登録されています。");
  const token = randomToken(32);
  const cancelToken = randomToken(32);
  const current = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE email_change_requests SET cancelled_at = ?
       WHERE user_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL`,
    ).bind(current, user.id),
    c.env.DB.prepare(
      `INSERT INTO email_change_requests
        (id, user_id, old_email, new_email, token_hash, cancel_token_hash, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      user.id,
      user.email,
      newEmail,
      await sha256(token),
      await sha256(cancelToken),
      current,
      expiresIn(30),
    ),
  ]);
  const confirmUrl = `${c.env.APP_ORIGIN}/email-change/confirm?token=${encodeURIComponent(token)}`;
  const cancelUrl = `${c.env.APP_ORIGIN}/email-change/cancel?token=${encodeURIComponent(cancelToken)}`;
  await Promise.all([
    sendEmailChangeEmail(c.env, newEmail, confirmUrl),
    sendEmailChangeNoticeEmail(c.env, user.email, newEmail, cancelUrl),
  ]);
  await audit(c.env.DB, {
    actorUserId: user.id,
    action: "account.email_change.requested",
    targetType: "user",
    targetId: user.id,
  });
  return jsonData(c, { sent: true }, 202);
});

account.put("/me/avatar", async (c) => {
  const user = c.get("user");
  const image = await readImageUpload(c);
  return jsonData(c, await setAccountAvatar(c.env, { userId: user.id, auditMetadata: {} }, image, user.avatar_key, operation => c.executionCtx.waitUntil(operation)));
});

account.delete("/me/avatar", async (c) => {
  const user = c.get("user");
  const updatedAt = now();
  await c.env.DB.prepare("UPDATE users SET avatar_key = NULL, updated_at = ? WHERE id = ?")
    .bind(updatedAt, user.id)
    .run();
  if (user.avatar_key) c.executionCtx.waitUntil(deleteMediaObjects(c.env, [user.avatar_key]));
  return jsonData(c, { avatarUrl: null });
});

account.get("/me/avatar", async (c) => {
  const user = c.get("user");
  if (!user.avatar_key) throw new ApiError(404, "AVATAR_NOT_FOUND", "プロフィール画像がありません。");
  return serveMediaObject(c, user.avatar_key, { cacheControl: "private, max-age=300", missingCode: "AVATAR_NOT_FOUND", missingMessage: "プロフィール画像がありません。" });
});

const passkeyOptionsSchema = z.object({ authorization: z.string().min(1).max(200) }).strict();

async function createPasskeyRegistrationOptions(c: import("hono").Context<AppEnv>, method: ReauthenticationMethod | null) {
  const user = c.get("user");
  const existing = await c.env.DB.prepare("SELECT credential_id, transports_json FROM passkeys WHERE user_id = ?")
    .bind(user.id)
    .all<{ credential_id: string; transports_json: string }>();
  const { registrationOptions } = await import("../core/webauthn");
  const options = await registrationOptions(c, user, user.display_name, existing.results);
  const challengeSession = randomToken(32);
  const current = now();
  await c.env.DB.prepare(
    `INSERT INTO auth_challenges
      (id_hash, flow, challenge, user_id, session_id, reauthentication_method, created_at, expires_at)
     VALUES (?, 'passkey_add', ?, ?, ?, ?, ?, ?)`,
  ).bind(
    await sha256(challengeSession),
    options.challenge,
    user.id,
    c.get("session").id,
    method,
    current,
    expiresIn(5),
  ).run();
  writeChallengeCookie(c, challengeSession, 5 * 60);
  return options;
}

account.post("/me/passkeys/options", async (c) => {
  const input = await parseJson(c, passkeyOptionsSchema);
  const user = c.get("user");
  const method = await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: user.id,
    sessionId: c.get("session").id,
    action: "passkey_add",
  });
  return jsonData(c, await createPasskeyRegistrationOptions(c, method));
});

account.post("/me/passkeys/bootstrap/options", async (c) => {
  if (await passkeyCount(c) !== 0) {
    throw new ApiError(409, "PASSKEY_ALREADY_REGISTERED", "追加のパスキーは本人確認後に登録してください。");
  }
  if (c.get("session").created_at < now() - PASSKEY_BOOTSTRAP_WINDOW_MS) {
    throw new ApiError(401, "RECENT_LOGIN_REQUIRED", "もう一度ログインしてからパスキーを登録してください。");
  }
  return jsonData(c, await createPasskeyRegistrationOptions(c, null));
});

const addPasskeySchema = z.object({
  name: z.string().trim().max(80).optional(),
  response: z.unknown(),
});

account.post("/me/passkeys", async (c) => {
  const input = await parseJson(c, addPasskeySchema);
  const user = c.get("user");
  const challengeSession = readCookie(c, CHALLENGE_COOKIE);
  if (!challengeSession) throw new ApiError(401, "PASSKEY_CHALLENGE_EXPIRED", "パスキー登録を最初からやり直してください。");
  const challengeHash = await sha256(challengeSession);
  const challenge = await consumePasskeyChallenge(c.env.DB, { idHash: challengeHash, flow: "passkey_add", userId: user.id, sessionId: c.get("session").id });
  clearChallengeCookie(c);
  if (!challenge) throw new ApiError(401, "PASSKEY_CHALLENGE_EXPIRED", "パスキー登録を最初からやり直してください。");
  const { parseRegistrationResponse, verifyPasskeyRegistration, passkeyInsertStatement } =
    await import("../core/webauthn");
  const response = parseRegistrationResponse(input.response);
  let verification;
  try {
    verification = await verifyPasskeyRegistration(c, response, challenge.challenge);
  } catch {
    throw new ApiError(422, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  }
  if (!verification.verified) throw new ApiError(422, "PASSKEY_VERIFICATION_FAILED", "パスキーを確認できませんでした。");
  const credential = verification.registrationInfo.credential;
  const userAgent = c.req.header("User-Agent")?.slice(0, 500) ?? "Unknown";
  const name = input.name || deviceAndBrowserName(userAgent);
  const addedWithEmailCode = challenge.reauthenticationMethod === "email_code";
  await passkeyInsertStatement(c.env.DB, {
    registrationInfo: verification.registrationInfo, userId: user.id, webauthnUserId: user.webauthn_user_id,
    name, createdAt: now(), lastUsedAt: null, userAgent, addedWithEmailCode,
  }).run();
  await audit(c.env.DB, {
    actorUserId: user.id,
    action: "account.passkey.added",
    targetType: "passkey",
    targetId: credential.id,
    metadata: { name, addedWithEmailCode },
  });
  c.executionCtx.waitUntil(
    sendSecurityChangeNotificationEmail(c.env, {
      email: user.email,
      change: { kind: "passkey_added", passkeyName: name, addedWithEmailCode },
      userAgent,
      ipAddress: requestNetworkKey(c.req.raw),
      occurredAt: now(),
    })
      .catch((error: unknown) => console.error(JSON.stringify({ message: "passkey added email failed", error: String(error) }))),
  );
  return jsonData(c, { id: credential.id, name }, 201);
});

account.post("/me/passkeys/email-code-review", async (c) => {
  const user = c.get("user");
  if (!await canReviewEmailCodePasskeys(c.env.DB, c.get("session"))) {
    throw new ApiError(403, "PASSKEY_LOGIN_REQUIRED", "メールの確認コードで追加したものではない、登録済みのパスキーでログインしてから確認してください。");
  }
  await c.env.DB.prepare(
    `UPDATE passkeys SET email_code_reviewed_at = ?
     WHERE user_id = ? AND added_with_email_code = 1 AND email_code_reviewed_at IS NULL`,
  ).bind(now(), user.id).run();
  await audit(c.env.DB, {
    actorUserId: user.id,
    action: "account.passkey.email_code_reviewed",
    targetType: "user",
    targetId: user.id,
  });
  return jsonData(c, { reviewed: true });
});

const passkeyNameSchema = z.object({ name: z.string().trim().min(1).max(80) });

account.patch("/me/passkeys/:credentialId", async (c) => {
  const input = await parseJson(c, passkeyNameSchema);
  return jsonData(c, await renamePasskey(c.env, c.get("user").id, { credentialId: c.req.param("credentialId"), name: input.name }));
});

async function passkeyCount(c: import("hono").Context<AppEnv>): Promise<number> {
  const result = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM passkeys WHERE user_id = ?")
    .bind(c.get("user").id)
    .first<{ count: number }>();
  return result?.count ?? 0;
}

account.delete("/me/passkeys/:credentialId", async (c) => {
  const input = await parseJson(c, z.object({ authorization: z.string().min(1).max(200) }).strict());
  await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: c.get("user").id,
    sessionId: c.get("session").id,
    action: "passkey_delete",
  });
  if (await passkeyCount(c) <= 1) throw new ApiError(409, "LAST_PASSKEY", "最後のパスキーは削除できません。");
  let result: D1Result;
  try {
    result = await c.env.DB.prepare("DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?")
      .bind(c.req.param("credentialId"), c.get("user").id)
      .run();
  } catch (error) {
    if (String(error).includes("LAST_PASSKEY")) {
      throw new ApiError(409, "LAST_PASSKEY", "最後のパスキーは削除できません。");
    }
    throw error;
  }
  if (result.meta.changes === 0) throw new ApiError(404, "PASSKEY_NOT_FOUND", "パスキーが見つかりません。");
  await audit(c.env.DB, {
    actorUserId: c.get("user").id,
    action: "account.passkey.deleted",
    targetType: "passkey",
    targetId: c.req.param("credentialId"),
  });
  return jsonData(c, { deleted: true });
});

const accountProviderSchema = z.enum(["google", "discord", "github"]);

account.post("/me/identities/:provider/link", async (c) => {
  const provider = accountProviderSchema.safeParse(c.req.param("provider"));
  if (!provider.success) throw new ApiError(404, "IDENTITY_NOT_FOUND", "外部連携が見つかりません。");
  const input = await parseJson(c, z.object({ authorization: z.string().min(1).max(200) }).strict());
  const user = c.get("user");
  await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: user.id,
    sessionId: c.get("session").id,
    action: "identity_link",
  });
  await enforceBindingRateLimit(
    c.env.AUTH_IP_LIMITER,
    `oauth-link:${requestNetworkKey(c.req.raw)}:${user.id}`,
  );
  const oauth = await createOAuthAuthorization(c.env, provider.data);
  const current = now();
  await c.env.DB.prepare(
    `INSERT INTO oauth_flows
      (state_hash, provider, code_verifier, mode, link_user_id, invitation_id, return_to, created_at, expires_at)
     VALUES (?, ?, ?, 'link', ?, NULL, NULL, ?, ?)`,
  ).bind(
    await sha256(oauth.state),
    provider.data,
    oauth.codeVerifier,
    user.id,
    current,
    expiresIn(10),
  ).run();
  writeOAuthCookie(c, oauth.state, 10 * 60);
  return jsonData(c, { redirectTo: oauth.url.toString() });
});

account.delete("/me/identities/:provider", async (c) => {
  const provider = accountProviderSchema.safeParse(c.req.param("provider"));
  if (!provider.success) throw new ApiError(404, "IDENTITY_NOT_FOUND", "外部連携が見つかりません。");
  const input = await parseJson(c, z.object({ authorization: z.string().min(1).max(200) }).strict());
  await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: c.get("user").id,
    sessionId: c.get("session").id,
    action: "identity_unlink",
  });
  if (await passkeyCount(c) === 0) throw new ApiError(409, "PASSKEY_REQUIRED", "外部連携を解除する前にパスキーを登録してください。");
  let result: D1Result;
  try {
    result = await c.env.DB.prepare("DELETE FROM external_identities WHERE provider = ? AND user_id = ?")
      .bind(provider.data, c.get("user").id)
      .run();
  } catch (error) {
    if (String(error).includes("PASSKEY_REQUIRED")) {
      throw new ApiError(409, "PASSKEY_REQUIRED", "外部連携を解除する前にパスキーを登録してください。");
    }
    throw error;
  }
  if (result.meta.changes === 0) throw new ApiError(404, "IDENTITY_NOT_FOUND", "外部連携が見つかりません。");
  await audit(c.env.DB, {
    actorUserId: c.get("user").id,
    action: "account.identity.unlinked",
    targetType: "user",
    targetId: c.get("user").id,
    metadata: { provider: provider.data },
  });
  return jsonData(c, { unlinked: true });
});

account.delete("/me/sessions/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const result = await revokeOwnedSessionWithChange(c.env.DB, c.get("user").id, sessionId);
  if (!result.changed) throw new ApiError(404, "SESSION_NOT_FOUND", "ログイン状態が見つかりません。");
  await audit(c.env.DB, {
    actorUserId: c.get("user").id,
    action: "account.session.revoked",
    targetType: "session",
    targetId: sessionId,
  });
  if (sessionId === c.get("session").id) clearSessionCookie(c);
  return jsonData(c, { revoked: true });
});

account.post("/me/sessions/revoke-others", async (c) => {
  const result = await c.env.DB.prepare(
    "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL",
  ).bind(now(), c.get("user").id, c.get("session").id).run();
  await audit(c.env.DB, {
    actorUserId: c.get("user").id,
    action: "account.sessions.revoked_others",
    targetType: "user",
    targetId: c.get("user").id,
    metadata: { count: result.meta.changes },
  });
  return jsonData(c, { revoked: true });
});

account.post("/me/revoke-all-access", async (c) => {
  const result = await revokeAllUserAccess(c.env, c.get("user").id);
  await audit(c.env.DB, {
    actorUserId: c.get("user").id,
    action: "account.access.revoked_all",
    targetType: "user",
    targetId: c.get("user").id,
    metadata: { sessionCount: result.count },
  });
  clearSessionCookie(c);
  return jsonData(c, result);
});


account.get("/me/deletion-impact", async (c) => {
  const blockers = await accountDeletionBlockers(c.env.DB, c.get("user").id);
  return jsonData(c, { blockers });
});

const accountDeletionSchema = z.object({
  authorization: z.string().min(1).max(200),
});

account.delete("/me", async (c) => {
  const input = await parseJson(c, accountDeletionSchema);
  const user = c.get("user");
  const blockers = await accountDeletionBlockers(c.env.DB, c.get("user").id);
  if (blockers.length > 0) {
    throw new ApiError(409, "LAST_ADMIN_BLOCKS_DELETION", "管理者が不在になるサークルがあります。", {
      circles: blockers,
    });
  }
  await consumeSensitiveActionAuthorization(c.env.DB, {
    authorization: input.authorization,
    userId: user.id,
    sessionId: c.get("session").id,
    action: "account_delete",
  });
  const current = now();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE circles SET status = 'deletion_requested', deletion_requested_at = ?, updated_at = ?
         WHERE status = 'active' AND id IN (
           SELECT membership.circle_id
           FROM circle_members membership
           WHERE membership.user_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM circle_members other_membership
               JOIN users other_user
                 ON other_user.id = other_membership.user_id AND other_user.status = 'active'
               WHERE other_membership.circle_id = membership.circle_id
                 AND other_membership.user_id <> ?
             )
         )`,
      ).bind(current, current, user.id, user.id),
      ...memberCircleDeletionNotificationStatements(c.env.DB, { userId: user.id, occurredAt: current }),
      c.env.DB.prepare(
        "UPDATE users SET status = 'deletion_requested', deletion_requested_at = ?, updated_at = ? WHERE id = ?",
      ).bind(current, current, user.id),
      c.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
        .bind(current, user.id),
    ]);
  } catch (error) {
    if (String(error).includes("LAST_ADMIN_REQUIRED")) {
      throw new ApiError(409, "LAST_ADMIN_BLOCKS_DELETION", "管理者が不在になるサークルがあります。");
    }
    throw error;
  }
  clearSessionCookie(c);
  await revokeUserGrants(c.env, user.id);
  const scheduledDeletionAt = deletesAt(current);
  c.executionCtx.waitUntil(deliverServiceDeletionNotifications(c.env));
  c.executionCtx.waitUntil(
    sendAccountDeletionRequestedEmail(c.env, {
      email: user.email,
      userAgent: c.req.header("User-Agent")?.slice(0, 500) ?? "Unknown",
      ipAddress: requestNetworkKey(c.req.raw),
      occurredAt: current,
      deletesAt: scheduledDeletionAt,
    })
      .catch((error: unknown) => console.error(JSON.stringify({ message: "account deletion email failed", error: String(error) }))),
  );
  return jsonData(c, {
    deletionRequested: true,
    deletesAt: scheduledDeletionAt,
  }, 202);
});

export default account;
