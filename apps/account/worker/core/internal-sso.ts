import type { SharedAccountProfile } from "@service-arito/brand/contracts";
import type { SidebarSwitchLink } from "@service-arito/ui";
import { SERVICE_PERMISSIONS } from "../../shared/permissions";
import { parseAuthReturnPath } from "../../shared/auth-return-path";
import { versionedMediaUrl } from "../../shared/media";
import { ACCOUNT_ORIGIN, SERVICE_CATALOG, type ServiceCatalogItem } from "../../shared/services";
import { now, randomToken, sha256, timingSafeEqual } from "./crypto";
import { ApiError } from "./http";
import { resolveWorkspaceSwitchForCircleIds, type InternalNavEnv } from "./internal-nav";
import { CLIP_SERVICE_PERMISSIONS, type Permission } from "./permissions";
import { circleServiceAccess, loadAuthorizationRows, type WorkAuthorizationRow } from "./service-access";
import { workLanguagesFromRow } from "./work-languages";

export { CLIP_SERVICE_PERMISSIONS } from "./permissions";

const SSO_CODE_TTL_MS = 5 * 60_000;
const SSO_ACCESS_TOKEN_TTL_SECONDS = 5 * 60;
const LI1_PERMISSIONS = SERVICE_PERMISSIONS.li1;
export type Li1Permission = (typeof LI1_PERMISSIONS)[number];
const BANNER_PERMISSIONS = SERVICE_PERMISSIONS.banner;
type BannerPermission = (typeof BANNER_PERMISSIONS)[number];
const LOGSET_PERMISSIONS = SERVICE_PERMISSIONS.logset;
type LogsetPermission = (typeof LOGSET_PERMISSIONS)[number];
export type ClipPermission = (typeof CLIP_SERVICE_PERMISSIONS)[number];

type InternalSsoClientRow = {
  id: string;
  redirect_uri: string;
  status: "active" | "disabled";
};

type InternalSsoCodeRow = {
  code_hash: string;
  client_id: string;
  user_id: string;
  account_session_id: string;
  redirect_uri: string;
  code_challenge: string;
  expires_at: number;
  consumed_at: number | null;
  email: string;
  display_name: string;
  avatar_key: string | null;
  updated_at: number;
  theme: "system" | "light" | "dark";
  developer_mode: number;
  user_status: "active" | "deletion_requested" | "deleted";
  session_expires_at: number;
  session_revoked_at: number | null;
};

export type InternalSsoIdentity = {
  account: SharedAccountProfile;
  accountSessionId: string;
};

export type Li1Authorization = InternalSsoIdentity & {
  services: ServiceCatalogItem[];
  workspaceSwitch?: SidebarSwitchLink;
  circles: Array<{
    id: string;
    name: string;
    iconUrl: string | null;
    role: "owner" | "admin" | "member";
    permissions: Array<(typeof LI1_PERMISSIONS)[number]>;
    works: Array<{ id: string; name: string; iconUrl: string | null }>;
  }>;
};

type BannerAuthorizationCircle = {
  id: string;
  name: string;
  iconUrl: string | null;
  role: "owner" | "admin" | "member";
  permissions: BannerPermission[];
  works: Array<{
    id: string;
    name: string;
    iconUrl: string | null;
    languageSettings: { primaryLocale: string; locales: string[] } | null;
  }>;
};

export type BannerAuthorization = InternalSsoIdentity & {
  services: ServiceCatalogItem[];
  workspaceSwitch?: SidebarSwitchLink;
  circles: Array<BannerAuthorizationCircle & { linkPermissions: Li1Permission[] }>;
};

export type LogsetAuthorization = InternalSsoIdentity & {
  services: ServiceCatalogItem[];
  workspaceSwitch?: SidebarSwitchLink;
  circles: Array<{
    id: string;
    name: string;
    iconUrl: string | null;
    role: "owner" | "admin" | "member";
    permissions: LogsetPermission[];
    works: Array<{
      id: string;
      name: string;
      iconUrl: string | null;
      languageSettings: { primaryLocale: string; locales: string[] } | null;
    }>;
  }>;
};

export type ClipAuthorization = InternalSsoIdentity & {
  services: ServiceCatalogItem[];
  workspaceSwitch?: SidebarSwitchLink;
  circles: Array<{
    id: string;
    name: string;
    iconUrl: string | null;
    role: "owner" | "admin" | "member";
    permissions: ClipPermission[];
    works: Array<{
      id: string;
      name: string;
      iconUrl: string | null;
    }>;
  }>;
};

function avatarUrl(avatarKey: string | null, updatedAt: number): string | null {
  if (!avatarKey) return null;
  return new URL(
    versionedMediaUrl("/api/v1/account/me/avatar", updatedAt),
    ACCOUNT_ORIGIN,
  ).toString();
}

function circleIconUrl(circleId: string, iconKey: string | null, updatedAt: number): string | null {
  if (!iconKey) return null;
  return new URL(
    versionedMediaUrl(`/api/v1/circles/${circleId}/icon`, updatedAt),
    ACCOUNT_ORIGIN,
  ).toString();
}

function workIconUrl(circleId: string, workId: string, iconKey: string | null, updatedAt: number): string | null {
  if (!iconKey) return null;
  return new URL(
    versionedMediaUrl(`/api/v1/circles/${circleId}/works/${workId}/icon`, updatedAt),
    ACCOUNT_ORIGIN,
  ).toString();
}

async function activeClient(
  db: D1Database,
  clientId: string,
  redirectUri: string,
): Promise<InternalSsoClientRow> {
  const client = await db.prepare(
    "SELECT id, redirect_uri, status FROM internal_sso_clients WHERE id = ? AND redirect_uri = ?",
  ).bind(clientId, redirectUri).first<InternalSsoClientRow>();
  if (!client || client.status !== "active") {
    throw new ApiError(422, "INVALID_SSO_CLIENT", "連携先を確認できませんでした。");
  }
  return client;
}

export type InternalSsoEntryClient = {
  id: string;
  displayName: string;
};

export async function internalSsoClientForReturnPath(
  db: D1Database,
  returnTo: string | null,
): Promise<InternalSsoEntryClient | null> {
  const path = returnTo === null ? null : parseAuthReturnPath(returnTo);
  if (path === null) return null;
  const url = new URL(path, ACCOUNT_ORIGIN);
  if (url.pathname !== "/api/v1/sso/authorize") return null;
  const clientId = url.searchParams.get("client_id");
  const redirectUri = url.searchParams.get("redirect_uri");
  if (!clientId || !redirectUri) return null;
  const client = await db.prepare(
    `SELECT id, display_name FROM internal_sso_clients
     WHERE id = ? AND redirect_uri = ? AND status = 'active' AND display_name IS NOT NULL`,
  ).bind(clientId, redirectUri).first<{ id: string; display_name: string }>();
  return client ? { id: client.id, displayName: client.display_name } : null;
}

export async function issueInternalSsoCode(
  db: D1Database,
  input: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    userId: string;
    accountSessionId: string;
  },
): Promise<string> {
  await activeClient(db, input.clientId, input.redirectUri);
  const current = now();
  const session = await db.prepare(
    `SELECT 1 AS present
     FROM sessions session
     JOIN users user ON user.id = session.user_id
     WHERE session.id = ? AND session.user_id = ?
       AND session.revoked_at IS NULL AND session.expires_at > ?
       AND user.status = 'active'`,
  ).bind(input.accountSessionId, input.userId, current).first<{ present: number }>();
  if (!session) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "ログインしてください。");

  const code = randomToken(32);
  await db.prepare(
    `INSERT INTO internal_sso_codes
      (code_hash, client_id, user_id, account_session_id, redirect_uri, code_challenge,
       created_at, expires_at, consumed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).bind(
    await sha256(code),
    input.clientId,
    input.userId,
    input.accountSessionId,
    input.redirectUri,
    input.codeChallenge,
    current,
    current + SSO_CODE_TTL_MS,
  ).run();
  return code;
}

export async function consumeInternalSsoCode(
  db: D1Database,
  input: { clientId: string; redirectUri: string; code: string; codeVerifier: string },
): Promise<InternalSsoIdentity> {
  await activeClient(db, input.clientId, input.redirectUri);
  const current = now();
  const codeHash = await sha256(input.code);
  const code = await db.prepare(
    `SELECT sso.code_hash, sso.client_id, sso.user_id, sso.account_session_id,
            sso.redirect_uri, sso.code_challenge, sso.expires_at, sso.consumed_at,
            user.email, user.display_name, user.avatar_key, user.updated_at, user.theme, user.developer_mode,
            user.status AS user_status,
            session.expires_at AS session_expires_at, session.revoked_at AS session_revoked_at
     FROM internal_sso_codes sso
     JOIN users user ON user.id = sso.user_id
     JOIN sessions session ON session.id = sso.account_session_id
     WHERE sso.code_hash = ?`,
  ).bind(codeHash).first<InternalSsoCodeRow>();

  if (
    !code
    || code.client_id !== input.clientId
    || code.redirect_uri !== input.redirectUri
    || code.consumed_at !== null
    || code.expires_at <= current
    || code.user_status !== "active"
    || code.session_revoked_at !== null
    || code.session_expires_at <= current
  ) {
    throw new ApiError(401, "INVALID_SSO_CODE", "ログインを完了できませんでした。");
  }
  const verifierMatches = await timingSafeEqual(await sha256(input.codeVerifier), code.code_challenge);
  if (!verifierMatches) throw new ApiError(401, "INVALID_SSO_CODE", "ログインを完了できませんでした。");

  const consumed = await db.prepare(
    "UPDATE internal_sso_codes SET consumed_at = ? WHERE code_hash = ? AND consumed_at IS NULL",
  ).bind(current, codeHash).run();
  if (consumed.meta.changes !== 1) {
    throw new ApiError(401, "INVALID_SSO_CODE", "ログインを完了できませんでした。");
  }
  return {
    account: {
      id: code.user_id,
      email: code.email,
      displayName: code.display_name,
      avatarUrl: avatarUrl(code.avatar_key, code.updated_at),
      theme: code.theme,
      developerMode: Boolean(code.developer_mode),
    },
    accountSessionId: code.account_session_id,
  };
}

type ServiceSessionCircle<P extends Permission> = {
  id: string;
  name: string;
  iconUrl: string | null;
  role: "owner" | "admin" | "member";
  permissions: P[];
};

function sessionAccount(account: Awaited<ReturnType<typeof loadAuthorizationRows>>["account"]): InternalSsoIdentity["account"] {
  return { id: account.id, email: account.email, displayName: account.display_name,
    avatarUrl: avatarUrl(account.avatar_key, account.updated_at), theme: account.theme, developerMode: Boolean(account.developer_mode) };
}

type SessionAuthorizationEnv = InternalNavEnv & { DB: D1Database };

async function authorizeWorkServiceSession<P extends Permission, W>(
  env: SessionAuthorizationEnv,
  input: { userId: string; accountSessionId: string },
  service: {
    permissions: readonly P[];
    canUse: (permissions: readonly P[]) => boolean;
    work: (row: WorkAuthorizationRow) => W;
  },
): Promise<InternalSsoIdentity & {
  services: ServiceCatalogItem[];
  workspaceSwitch?: SidebarSwitchLink;
  circles: Array<ServiceSessionCircle<P> & { works: W[] }>;
}> {
  const { account, permissionRows, workRows } = await loadAuthorizationRows(env.DB, input.userId, input.accountSessionId);
  const workspaceSwitch = resolveWorkspaceSwitchForCircleIds(
    env,
    permissionRows.map((row) => row.id),
  );
  const circles = circleServiceAccess(permissionRows, service.permissions);
  const usable = (circle: { permissions: readonly P[]; canViewWorks: boolean }) =>
    circle.canViewWorks && service.canUse(circle.permissions);
  const works = new Map<string, W[]>();
  for (const row of workRows) {
    const circle = circles.get(row.circle_id);
    if (!circle || !usable(circle)) continue;
    const group = works.get(row.circle_id);
    const work = service.work(row);
    if (group) group.push(work);
    else works.set(row.circle_id, [work]);
  }
  return {
    account: sessionAccount(account),
    accountSessionId: input.accountSessionId,
    services: [...SERVICE_CATALOG],
    ...(workspaceSwitch ? { workspaceSwitch } : {}),
    circles: [...circles.values()]
      .filter(usable)
      .map(({ canViewWorks: _canViewWorks, iconKey, updatedAt, ...circle }) => ({
        ...circle,
        iconUrl: circleIconUrl(circle.id, iconKey, updatedAt),
        works: works.get(circle.id) ?? [],
      })),
  };
}

function groupServiceWorks(rows: WorkAuthorizationRow[]) {
  const byCircle = new Map<string, WorkAuthorizationRow[]>();
  for (const row of rows) {
    const works = byCircle.get(row.circle_id);
    if (works) works.push(row);
    else byCircle.set(row.circle_id, [row]);
  }
  return byCircle;
}

export async function authorizeLi1Session(
  env: SessionAuthorizationEnv,
  input: { userId: string; accountSessionId: string },
): Promise<Li1Authorization> {
  const { account, permissionRows, workRows } = await loadAuthorizationRows(env.DB, input.userId, input.accountSessionId);
  const works = groupServiceWorks(workRows);
  const workspaceSwitch = resolveWorkspaceSwitchForCircleIds(
    env,
    permissionRows.map((row) => row.id),
  );
  return {
    account: sessionAccount(account),
    accountSessionId: input.accountSessionId,
    services: [...SERVICE_CATALOG],
    ...(workspaceSwitch ? { workspaceSwitch } : {}),
    circles: [...circleServiceAccess(permissionRows, LI1_PERMISSIONS).values()]
      .map(({ canViewWorks, iconKey, updatedAt, ...circle }) => ({
        ...circle,
        iconUrl: circleIconUrl(circle.id, iconKey, updatedAt),
        works: canViewWorks
          ? (works.get(circle.id) ?? []).map((work) => ({
            id: work.id,
            name: work.name,
            iconUrl: workIconUrl(work.circle_id, work.id, work.icon_key, work.updated_at),
          }))
          : [],
      })),
  };
}

export async function authorizeBannerSession(
  env: SessionAuthorizationEnv,
  input: { userId: string; accountSessionId: string },
  note?: { circleId: string } | { workId: string },
): Promise<BannerAuthorization> {
  const { account, permissionRows, workRows } = await loadAuthorizationRows(
    env.DB, input.userId, input.accountSessionId,
    note && "circleId" in note ? [note.circleId] : null,
    !note ? "all" : "workId" in note ? note : "none",
  );
  const works = groupServiceWorks(workRows);
  const languages = new Map<string, ReturnType<typeof workLanguagesFromRow>>();
  function languageSettings(row: WorkAuthorizationRow) {
    if (row.primary_locale === null && row.enabled_locales_json === null) return null;
    const key = JSON.stringify([row.primary_locale, row.enabled_locales_json]);
    if (!languages.has(key)) languages.set(key, workLanguagesFromRow(row));
    return languages.get(key)!;
  }
  const workspaceSwitch = resolveWorkspaceSwitchForCircleIds(
    env,
    permissionRows.map((row) => row.id),
  );
  const banner = circleServiceAccess(permissionRows, BANNER_PERMISSIONS);
  const li1 = circleServiceAccess(permissionRows, LI1_PERMISSIONS);
  return {
    account: sessionAccount(account), accountSessionId: input.accountSessionId, services: [...SERVICE_CATALOG],
    ...(workspaceSwitch ? { workspaceSwitch } : {}),
    circles: [...banner.values()]
      .filter(circle => circle.canViewWorks && circle.permissions.includes("banner.view"))
      .map(({ canViewWorks: _canViewWorks, iconKey, updatedAt, ...circle }) => ({
        ...circle,
        iconUrl: circleIconUrl(circle.id, iconKey, updatedAt),
        works: (works.get(circle.id) ?? [])
          .map(work => ({
            id: work.id,
            name: work.name,
            iconUrl: workIconUrl(work.circle_id, work.id, work.icon_key, work.updated_at),
            languageSettings: languageSettings(work),
          })),
        linkPermissions: li1.get(circle.id)!.permissions,
      })),
  };
}

export function authorizeLogsetSession(
  env: SessionAuthorizationEnv,
  input: { userId: string; accountSessionId: string },
): Promise<LogsetAuthorization> {
  return authorizeWorkServiceSession(env, input, {
    permissions: LOGSET_PERMISSIONS,
    canUse: (permissions) => permissions.includes("logset.view"),
    work: (row) => ({
      id: row.id,
      name: row.name,
      iconUrl: workIconUrl(row.circle_id, row.id, row.icon_key, row.updated_at),
      languageSettings: workLanguagesFromRow(row),
    }),
  });
}

export function authorizeClipSession(
  env: SessionAuthorizationEnv,
  input: { userId: string; accountSessionId: string },
): Promise<ClipAuthorization> {
  return authorizeWorkServiceSession(env, input, {
    permissions: CLIP_SERVICE_PERMISSIONS,
    canUse: (permissions) => permissions.length > 0,
    work: (row) => ({
      id: row.id,
      name: row.name,
      iconUrl: workIconUrl(row.circle_id, row.id, row.icon_key, row.updated_at),
    }),
  });
}

export async function authenticateInternalSsoClientSecret(
  db: D1Database,
  input: { clientId: string; clientSecret: string },
): Promise<boolean> {
  const client = await db.prepare(
    `SELECT client_secret_hash FROM internal_sso_clients
     WHERE id = ? AND status = 'active' AND client_secret_hash IS NOT NULL`,
  ).bind(input.clientId).first<{ client_secret_hash: string }>();
  const secretMatches = await timingSafeEqual(await sha256(input.clientSecret), client?.client_secret_hash ?? "");
  return client !== null && secretMatches;
}

export async function issueInternalSsoAccessToken(
  db: D1Database,
  input: { clientId: string; userId: string; accountSessionId: string },
): Promise<{ accessToken: string; expiresIn: number }> {
  const accessToken = randomToken(32);
  const current = now();
  await db.prepare(
    `INSERT INTO internal_sso_access_tokens
      (token_hash, client_id, user_id, account_session_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(
    await sha256(accessToken),
    input.clientId,
    input.userId,
    input.accountSessionId,
    current,
    current + SSO_ACCESS_TOKEN_TTL_SECONDS * 1000,
  ).run();
  return { accessToken, expiresIn: SSO_ACCESS_TOKEN_TTL_SECONDS };
}

export type InternalSsoUserInfo = {
  sub: string;
  email: string;
  email_verified: true;
  name: string;
  picture: string | null;
};

export async function internalSsoUserInfo(db: D1Database, accessToken: string): Promise<InternalSsoUserInfo | null> {
  const current = now();
  const row = await db.prepare(
    `SELECT user.id, user.email, user.display_name, user.avatar_key, user.updated_at
     FROM internal_sso_access_tokens token
     JOIN internal_sso_clients client ON client.id = token.client_id AND client.status = 'active'
     JOIN users user ON user.id = token.user_id AND user.status = 'active'
     JOIN sessions session ON session.id = token.account_session_id AND session.user_id = token.user_id
     WHERE token.token_hash = ? AND token.expires_at > ?
       AND session.revoked_at IS NULL AND session.expires_at > ?`,
  ).bind(await sha256(accessToken), current, current).first<{
    id: string;
    email: string;
    display_name: string;
    avatar_key: string | null;
    updated_at: number;
  }>();
  if (!row) return null;
  return {
    sub: row.id,
    email: row.email,
    email_verified: true,
    name: row.display_name,
    picture: avatarUrl(row.avatar_key, row.updated_at),
  };
}

export async function purgeExpiredInternalSsoCodes(db: D1Database): Promise<{ deleted: number; accessTokensDeleted: number }> {
  const current = now();
  const [codes, accessTokens] = await db.batch([
    db.prepare("DELETE FROM internal_sso_codes WHERE expires_at <= ? OR consumed_at IS NOT NULL").bind(current),
    db.prepare("DELETE FROM internal_sso_access_tokens WHERE expires_at <= ?").bind(current),
  ]);
  return { deleted: codes!.meta.changes, accessTokensDeleted: accessTokens!.meta.changes };
}
