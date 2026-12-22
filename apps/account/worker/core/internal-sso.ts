import type { SharedAccountProfile } from "@service-arito/brand/contracts";
import { SERVICE_PERMISSIONS } from "../../shared/permissions";
import { versionedMediaUrl } from "../../shared/media";
import { ACCOUNT_ORIGIN, SERVICE_CATALOG } from "../../shared/services";
import { resolveWorkspaceSwitchForCircleIds, type InternalNavEnv } from "./internal-nav";
import { CLIP_SERVICE_PERMISSIONS, type Permission } from "./permissions";
import { circleServiceAccess, loadAuthorizationRows, type AccountRow, type WorkAuthorizationRow } from "./service-access";
import { workLanguagesFromRow } from "./work-languages";

const LI1_PERMISSIONS = SERVICE_PERMISSIONS.li1;
const BANNER_PERMISSIONS = SERVICE_PERMISSIONS.banner;
const LOGSET_PERMISSIONS = SERVICE_PERMISSIONS.logset;

type SessionInput = { userId: string; accountSessionId: string; rows?: Awaited<ReturnType<typeof loadAuthorizationRows>> };
type SessionAuthorizationEnv = InternalNavEnv & { DB: D1Database };
type NoteScope = { circleId: string } | { workId: string };

function mediaUrl(path: string, key: string | null, updatedAt: number) {
  return key ? new URL(versionedMediaUrl(path, updatedAt), ACCOUNT_ORIGIN).toString() : null;
}

function avatarUrl(key: string | null, updatedAt: number) {
  return mediaUrl("/api/v1/account/me/avatar", key, updatedAt);
}

function workSummary(row: WorkAuthorizationRow) {
  return {
    id: row.id,
    name: row.name,
    iconUrl: mediaUrl(`/api/v1/circles/${row.circle_id}/works/${row.id}/icon`, row.icon_key, row.updated_at),
  };
}

function sessionAccount(row: AccountRow): SharedAccountProfile {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: avatarUrl(row.avatar_key, row.updated_at),
    theme: row.theme,
    developerMode: Boolean(row.developer_mode),
  };
}

async function authorizeService<P extends Permission, W>(
  env: SessionAuthorizationEnv,
  input: SessionInput,
  permissions: readonly P[],
  projectWork: (row: WorkAuthorizationRow) => W,
  requiresWorkAccess?: (permissions: readonly P[]) => boolean,
  note?: NoteScope,
) {
  const { account, permissionRows, workRows } = input.rows ?? await loadAuthorizationRows(
    env.DB, input.userId, input.accountSessionId,
    note && "circleId" in note ? [note.circleId] : null,
    !note ? "all" : "workId" in note ? note : "none",
  );
  const workspaceSwitch = resolveWorkspaceSwitchForCircleIds(env, permissionRows.map(row => row.id));
  const access = circleServiceAccess(permissionRows, permissions);
  const works = new Map<string, W[]>();
  const circles = [];
  for (const { canViewWorks, iconKey, updatedAt, ...circle } of access.values()) {
    // li1 exposes circles even without work.view, but never their works.
    if (requiresWorkAccess && (!canViewWorks || !requiresWorkAccess(circle.permissions))) continue;
    const visibleWorks: W[] = [];
    if (canViewWorks) works.set(circle.id, visibleWorks);
    circles.push({
      ...circle,
      iconUrl: mediaUrl(`/api/v1/circles/${circle.id}/icon`, iconKey, updatedAt),
      works: visibleWorks,
    });
  }
  for (const row of workRows) works.get(row.circle_id)?.push(projectWork(row));
  const session = {
    account: sessionAccount(account),
    accountSessionId: input.accountSessionId,
    services: [...SERVICE_CATALOG],
    ...(workspaceSwitch ? { workspaceSwitch } : {}),
    circles,
  };
  return { session, permissionRows };
}

export async function authorizeLi1Session(env: SessionAuthorizationEnv, input: SessionInput) {
  const { session } = await authorizeService(env, input, LI1_PERMISSIONS, workSummary);
  return session;
}

export async function authorizeBannerSession(env: SessionAuthorizationEnv, input: SessionInput, note?: NoteScope) {
  const languages = new Map<string, ReturnType<typeof workLanguagesFromRow>>();
  function languageSettings(row: WorkAuthorizationRow) {
    if (row.primary_locale === null && row.enabled_locales_json === null) return null;
    const key = JSON.stringify([row.primary_locale, row.enabled_locales_json]);
    if (!languages.has(key)) languages.set(key, workLanguagesFromRow(row));
    return languages.get(key)!;
  }
  const { session, permissionRows } = await authorizeService(
    env, input, BANNER_PERMISSIONS,
    row => ({ ...workSummary(row), languageSettings: languageSettings(row) }),
    permissions => permissions.includes("banner.view"), note,
  );
  const links = circleServiceAccess(permissionRows, LI1_PERMISSIONS);
  return {
    ...session,
    circles: session.circles.map(circle => ({ ...circle, linkPermissions: links.get(circle.id)!.permissions })),
  };
}

export async function authorizeLogsetSession(env: SessionAuthorizationEnv, input: SessionInput) {
  const { session } = await authorizeService(
    env, input, LOGSET_PERMISSIONS,
    row => ({ ...workSummary(row), languageSettings: workLanguagesFromRow(row) }),
    permissions => permissions.includes("logset.view"),
  );
  return session;
}

export async function authorizeClipSession(env: SessionAuthorizationEnv, input: SessionInput) {
  const { session } = await authorizeService(env, input, CLIP_SERVICE_PERMISSIONS, workSummary, permissions => permissions.length > 0);
  return session;
}
