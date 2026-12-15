import { SERVICE_PERMISSIONS } from "../../shared/permissions";
import { ACCOUNT_MCP_MAX_CIRCLES, type AccountMcpScope } from "../../shared/mcp-scopes";
import { versionedMediaUrl } from "../../shared/media";
import { ACCOUNT_ORIGIN } from "../../shared/services";
import type { AccountToolActor } from "./account-tools";
import { ApiError } from "./http";
import { permissionsForUser, type Permission } from "./permissions";
import { circleServiceAccess, integrationServicePermissions, loadAuthorizationRows, type WorkAuthorizationRow as WorkRow } from "./service-access";
import { workLanguagesFromRow } from "./work-languages";
import type { Bindings } from "../types";

export const HUB_SERVICE_IDS = ["li1", "banner", "logset", "clip"] as const;
export type HubServiceId = (typeof HUB_SERVICE_IDS)[number];

type AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
};

type HubCircle = {
  id: string;
  name: string;
  role: "owner" | "admin" | "member" | "integration";
  permissions: Permission[];
  works: Array<{
    id: string;
    name: string;
    languageSettings: { primaryLocale: string; locales: string[] } | null;
  }>;
  workScoped?: boolean;
};

export type HubPrincipal = {
  kind: "user";
  userId: string;
  circleIds: readonly string[];
  scopes: ReadonlySet<AccountMcpScope>;
} | {
  kind: "integration";
  actor: Extract<AccountToolActor, { kind: "integration" }>;
};

type HubServicePermission = (typeof SERVICE_PERMISSIONS)[HubServiceId][number];

const HUB_PERMISSION_REQUIRED_SCOPE = {
  "link.view": "links.read",
  "link.create": "links.write",
  "link.update": "links.write",
  "link.delete": "links.write",
  "banner.view": "banners.read",
  "banner.create": "banners.write",
  "banner.update": "banners.write",
  "banner.delete": "banners.write",
  "logset.view": "changelogs.read",
  "logset.create": "changelogs.write",
  "logset.update": "changelogs.write",
  "logset.delete": "changelogs.write",
  "clip.view": "clip.read",
  "clip.raw.view": "clip.raw.read",
  "clip.manage": "clip.write",
  "clip.connector.manage": "clip.write",
  "clip.delivery.manage": "clip.write",
  "clip.project.settings.manage": "clip.write",
  "clip.circle.settings.manage": "clip.write",
} as const satisfies Record<HubServicePermission, AccountMcpScope>;

export function scopeFilteredServicePermissions(
  serviceId: HubServiceId,
  scopes: ReadonlySet<AccountMcpScope>,
  vocabulary: readonly Permission[] = SERVICE_PERMISSIONS[serviceId],
): Permission[] {
  return vocabulary.filter((permission) => {
    const required = (HUB_PERMISSION_REQUIRED_SCOPE as Partial<Record<Permission, AccountMcpScope>>)[permission];
    return required !== undefined && scopes.has(required);
  });
}

function accountAvatarUrl(avatarKey: string | null, updatedAt: number): string | null {
  return avatarKey
    ? new URL(versionedMediaUrl("/api/v1/account/me/avatar", updatedAt), ACCOUNT_ORIGIN).toString()
    : null;
}

/** D1は1文のバインドが100個までなので、IDの一覧はJSON配列1つにまとめて渡す。 */
function filterSql(ids: readonly string[], column: string): { sql: string; values: string[] } {
  const values = [...new Set(ids)];
  if (values.length === 0) return { sql: " AND 0 = 1", values: [] };
  return { sql: ` AND ${column} IN (SELECT value FROM json_each(?))`, values: [JSON.stringify(values)] };
}

async function userAuthorization(
  db: D1Database,
  userId: string,
  circleIds: readonly string[],
  scopes: ReadonlySet<AccountMcpScope>,
  serviceId: HubServiceId,
  permissionVocabulary: readonly Permission[] = SERVICE_PERMISSIONS[serviceId],
): Promise<{ account: AccountIdentity; circles: HubCircle[] }> {
  if (circleIds.length > ACCOUNT_MCP_MAX_CIRCLES) {
    throw new ApiError(422, "INVALID_CIRCLE_SELECTION", "許可するサークルを確認してください。");
  }
  const allowedVocabulary = scopeFilteredServicePermissions(serviceId, scopes, permissionVocabulary);
  const entitlementFilter = filterSql(circleIds, "circle_id");
  const [{ account, permissionRows, workRows }, enabledCircles] = await Promise.all([
    loadAuthorizationRows(db, userId, null, circleIds),
    db.prepare(
      `SELECT circle_id FROM circle_entitlements WHERE external_integrations_enabled = 1${entitlementFilter.sql}`,
    ).bind(...entitlementFilter.values).all<{ circle_id: string }>(),
  ]);
  const enabledCircleIds = new Set(enabledCircles.results.map((row) => row.circle_id));
  const circles = new Map(
    [...circleServiceAccess(permissionRows, allowedVocabulary)]
      .filter(([id, circle]) => enabledCircleIds.has(id) && (serviceId !== "banner" || circle.canViewWorks))
      .map(([id, circle]) => [id, { ...circle, works: [] as HubCircle["works"] }]),
  );
  for (const work of workRows) {
    const circle = circles.get(work.circle_id);
    if (circle?.canViewWorks) {
      circle.works.push({ id: work.id, name: work.name, languageSettings: workLanguagesFromRow(work) });
    }
  }
  return {
    account: {
      id: account.id,
      email: account.email,
      displayName: account.display_name,
      avatarUrl: accountAvatarUrl(account.avatar_key, account.updated_at),
      theme: account.theme,
    },
    circles: [...circles.values()].map(({ canViewWorks: _canViewWorks, iconKey: _iconKey, updatedAt: _updatedAt, ...circle }) => circle),
  };
}

async function integrationAuthorization(
  env: Bindings,
  actor: Extract<AccountToolActor, { kind: "integration" }>,
  serviceId: HubServiceId,
  permissionVocabulary: readonly Permission[] = SERVICE_PERMISSIONS[serviceId],
): Promise<{
  actor: { id: string; userId: string | null; name: string };
  account: AccountIdentity;
  circles: HubCircle[];
}> {
  const circleIds = actor.allowedCircleIds === null ? [] : [...new Set(actor.allowedCircleIds)];
  if (circleIds.length === 0 || circleIds.length > 100) {
    throw new ApiError(403, "INTEGRATION_CIRCLE_REQUIRED", "対象サークルを確認できませんでした。");
  }
  const circleFilter = filterSql(circleIds, "c.id");
  const workFilter = filterSql(circleIds, "circle_id");
  const [integration, circleRows, workRows] = await Promise.all([
    env.DB.prepare("SELECT name FROM circle_integrations WHERE id = ? AND status = 'active'")
      .bind(actor.integrationId).first<{ name: string }>(),
    env.DB.prepare(
      `SELECT c.id, c.name
       FROM circles c
       JOIN circle_entitlements ce ON ce.circle_id = c.id AND ce.external_integrations_enabled = 1
       WHERE c.status = 'active'${circleFilter.sql}
       ORDER BY c.name COLLATE NOCASE`,
    ).bind(...circleFilter.values).all<{ id: string; name: string }>(),
    env.DB.prepare(
      `SELECT id, circle_id, name, primary_locale, enabled_locales_json
       FROM works WHERE status = 'active'${workFilter.sql}
       ORDER BY name COLLATE NOCASE`,
    ).bind(...workFilter.values).all<WorkRow>(),
  ]);
  if (!integration) throw new ApiError(403, "INTEGRATION_UNAVAILABLE", "外部連携を利用できません。");

  const servicePermissions = permissionVocabulary;
  const circles: HubCircle[] = [];
  for (const row of circleRows.results) {
    let permissions = integrationServicePermissions(servicePermissions.filter((permission) => actor.allowedPermissions.has(permission)), actor.allowedWorkIds);
    let canViewWorks = actor.allowedPermissions.has("work.view");
    if (actor.requireUserPermissions) {
      if (!actor.userId) throw new ApiError(403, "INTEGRATION_USER_REQUIRED", "利用者を確認できませんでした。");
      const user = await permissionsForUser(env.DB, actor.userId, row.id);
      permissions = permissions.filter((permission) => user.permissions.has(permission));
      canViewWorks = canViewWorks && user.permissions.has("work.view");
    }
    if (serviceId === "banner" && !canViewWorks) continue;
    const works = canViewWorks
      ? workRows.results
        .filter((work) => work.circle_id === row.id)
        .filter((work) => actor.allowedWorkIds === null || actor.allowedWorkIds.includes(work.id))
        .map((work) => ({
          id: work.id,
          name: work.name,
          languageSettings: workLanguagesFromRow(work),
        }))
      : [];
    circles.push({
      id: row.id,
      name: row.name,
      role: "integration",
      permissions,
      works,
      ...(actor.allowedWorkIds !== null ? { workScoped: true } : {}),
    });
  }

  const account = {
    id: actor.integrationId,
    email: "integration@account.releasekit.example.com",
    displayName: integration.name,
    avatarUrl: null,
    theme: "system" as const,
  };
  return {
    actor: { id: actor.integrationId, userId: actor.userId, name: integration.name },
    account,
    circles,
  };
}

function simpleWorkCircles(circles: HubCircle[]) {
  return circles.map((circle) => ({
    ...circle,
    works: circle.works.map(({ languageSettings: _languageSettings, ...work }) => work),
  }));
}

export async function authorizationForHubService(
  env: Bindings,
  principal: HubPrincipal,
  serviceId: HubServiceId,
): Promise<unknown> {
  const authorization = principal.kind === "integration"
    ? await integrationAuthorization(env, principal.actor, serviceId)
    : await userAuthorization(env.DB, principal.userId, principal.circleIds, principal.scopes, serviceId);
  if (authorization.circles.length === 0) {
    throw new ApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  if (serviceId === "li1" || serviceId === "clip") {
    return { account: authorization.account, circles: simpleWorkCircles(authorization.circles) };
  }
  if (serviceId === "banner") {
    const { avatarUrl: _avatarUrl, ...account } = authorization.account;
    return { account, circles: authorization.circles };
  }
  return { account: authorization.account, circles: authorization.circles };
}
