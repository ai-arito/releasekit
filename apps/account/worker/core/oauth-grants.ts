import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { isAccountMcpScope } from "../../shared/mcp-scopes";
import { isPermission } from "../../shared/permissions";
import type { Bindings } from "../types";
import { now } from "./crypto";
import { ApiError } from "./http";

export type IntegrationGrantSource = "remote_mcp" | "circle_integration";

export type IntegrationGrant = {
  source: IntegrationGrantSource;
  id: string;
  clientId: string;
  clientName: string;
  circleNames: string[];
  scopes: string[];
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt?: number;
};

const usageIntervalMs = 5 * 60_000;
const lastUsage = new Map<string, number>();

export async function recordIntegrationClientUse(db: D1Database, userId: string, source: IntegrationGrantSource, clientId: string): Promise<void> {
  const key = JSON.stringify([userId, source, clientId]);
  const current = now();
  const previous = lastUsage.get(key);
  if (previous !== undefined && current - previous < usageIntervalMs) return;
  await db.prepare(`INSERT INTO integration_client_last_usage(user_id, source, client_id, last_used_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(user_id, source, client_id) DO UPDATE
    SET last_used_at = excluded.last_used_at
    WHERE excluded.last_used_at >= integration_client_last_usage.last_used_at + ?`)
    .bind(userId, source, clientId, current, usageIntervalMs).run();
  if (lastUsage.size >= 4096) lastUsage.clear();
  lastUsage.set(key, current);
}

export const INTEGRATION_GRANTS_PAGE_SIZE = 100;
/** 古い許可の整理1回で解除する件数。KVの操作回数がWorkerの上限に届かないように分けて解除する。 */
const GRANT_CLEANUP_BATCH_SIZE = 50;
/** 全件を走査するときの1ページの件数（KVのlistの上限）。 */
const GRANT_SCAN_PAGE_SIZE = 1_000;

function unixSecondsToMilliseconds(value: number): number {
  return value * 1_000;
}

export function serializeRemoteMcpGrant(grant: GrantSummary): IntegrationGrant {
  const metadata = typeof grant.metadata === "object" && grant.metadata !== null
    ? grant.metadata as Record<string, unknown>
    : {};
  return {
    source: "remote_mcp",
    id: grant.id,
    clientId: grant.clientId,
    clientName: typeof metadata.clientName === "string" ? metadata.clientName : "外部アプリ",
    circleNames: Array.isArray(metadata.circleNames)
      ? metadata.circleNames.filter((circleName: unknown): circleName is string => typeof circleName === "string")
      : [],
    scopes: grant.scope.filter(isAccountMcpScope),
    createdAt: unixSecondsToMilliseconds(grant.createdAt),
    expiresAt: grant.expiresAt === undefined ? null : unixSecondsToMilliseconds(grant.expiresAt),
  };
}

async function grantDetails(db: D1Database, userId: string, includeManaged: boolean) {
  const usage = db.prepare("SELECT source, client_id, last_used_at FROM integration_client_last_usage WHERE user_id = ?")
    .bind(userId);
  const managed = db.prepare(
    `SELECT user_grant.id, integration.client_id, integration.name AS client_name,
            circle.name AS circle_name, user_grant.created_at,
            MAX(token.expires_at) AS expires_at,
            GROUP_CONCAT(DISTINCT permission.permission) AS permissions
     FROM circle_integration_user_grants user_grant
     JOIN circle_integrations integration ON integration.id = user_grant.integration_id
     JOIN circles circle ON circle.id = integration.circle_id
     JOIN circle_integration_user_grant_permissions permission ON permission.grant_id = user_grant.id
     LEFT JOIN circle_integration_tokens token
       ON token.grant_id = user_grant.id AND token.revoked_at IS NULL
     WHERE user_grant.user_id = ? AND user_grant.revoked_at IS NULL
     GROUP BY user_grant.id, integration.client_id, integration.name, circle.name, user_grant.created_at
     ORDER BY user_grant.created_at DESC`,
  ).bind(userId);
  const [uses, rows] = await db.batch(includeManaged ? [usage, managed] : [usage]);
  const usageRows = uses!.results as { source: IntegrationGrantSource; client_id: string; last_used_at: number }[];
  const grants = (rows?.results ?? []) as {
    id: string; client_id: string; client_name: string; circle_name: string;
    created_at: number; expires_at: number | null; permissions: string;
  }[];
  return {
    byClient: new Map(usageRows.map(row => [`${row.source}:${row.client_id}`, row.last_used_at])),
    managed: grants.map((grant): IntegrationGrant => ({
      source: "circle_integration",
      id: grant.id,
      clientId: grant.client_id,
      clientName: grant.client_name,
      circleNames: [grant.circle_name],
      scopes: grant.permissions.split(",").filter(isPermission),
      createdAt: grant.created_at,
      expiresAt: grant.expires_at,
    })),
  };
}

export async function listIntegrationGrants(
  env: Bindings,
  userId: string,
  cursor: string | null,
): Promise<{ grants: IntegrationGrant[]; nextCursor: string | null }> {
  const [remote, { managed, byClient }] = await Promise.all([
    env.OAUTH_PROVIDER.listUserGrants(userId, {
      limit: INTEGRATION_GRANTS_PAGE_SIZE,
      ...(cursor === null ? {} : { cursor }),
    }),
    grantDetails(env.DB, userId, cursor === null),
  ]);
  const remoteGrants = remote.items.map(serializeRemoteMcpGrant).sort((left, right) => right.createdAt - left.createdAt);
  return {
    grants: [...managed, ...remoteGrants].map(grant => {
      const lastUsedAt = byClient.get(`${grant.source}:${grant.clientId}`);
      return lastUsedAt === undefined ? grant : { ...grant, lastUsedAt };
    }),
    nextCursor: remote.cursor ?? null,
  };
}

export async function revokeIntegrationGrant(
  env: Bindings,
  userId: string,
  source: IntegrationGrantSource,
  grantId: string,
): Promise<void> {
  if (source === "remote_mcp") {
    await env.OAUTH_PROVIDER.revokeGrant(grantId, userId);
    return;
  }
  const current = now();
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE circle_integration_user_grants SET revoked_at = ?
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
    ).bind(current, grantId, userId),
    env.DB.prepare(
      `UPDATE circle_integration_tokens SET revoked_at = ?
       WHERE grant_id = ? AND user_id = ? AND revoked_at IS NULL`,
    ).bind(current, grantId, userId),
    env.DB.prepare(
      `UPDATE circle_integration_refresh_families SET revoked_at = ?
       WHERE grant_id = ? AND user_id = ? AND revoked_at IS NULL`,
    ).bind(current, grantId, userId),
  ]);
  if (!results[0] || results[0].meta.changes === 0) {
    throw new ApiError(404, "GRANT_NOT_FOUND", "外部連携が見つかりません。");
  }
}

async function remoteGrantsForClient(env: Bindings, userId: string, clientId: string): Promise<GrantSummary[]> {
  const grants: GrantSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, {
      limit: GRANT_SCAN_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });
    grants.push(...page.items.filter((grant) => grant.clientId === clientId));
    cursor = page.cursor;
  } while (cursor);
  return grants;
}

export async function cleanupRemoteMcpGrants(
  env: Bindings,
  userId: string,
  input: { clientId: string; keep: "latest" | "none" },
): Promise<{ revokedGrantIds: string[]; remaining: number; kept: string | null }> {
  const grants = (await remoteGrantsForClient(env, userId, input.clientId))
    .sort((left, right) => right.createdAt - left.createdAt);
  if (grants.length === 0) throw new ApiError(404, "GRANT_NOT_FOUND", "外部連携が見つかりません。");
  const kept = input.keep === "latest" ? grants[0]!.id : null;
  const targets = kept === null ? grants : grants.slice(1);
  const batch = targets.slice(0, GRANT_CLEANUP_BATCH_SIZE);
  for (const grant of batch) {
    await env.OAUTH_PROVIDER.revokeGrant(grant.id, userId);
  }
  return {
    revokedGrantIds: batch.map((grant) => grant.id),
    remaining: targets.length - batch.length,
    kept,
  };
}
