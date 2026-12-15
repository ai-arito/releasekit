import type { ApiMcpUsageActorKind, CircleApiMcpUsage } from "../../shared/api-mcp-usage";
export type { ApiMcpUsageActorKind, CircleApiMcpUsage } from "../../shared/api-mcp-usage";
import { now } from "./crypto";
import type { Permission } from "./permissions";
import { ApiError } from "./http";

export type ApiMcpUsageTransport = "integration_api" | "remote_mcp";

export type ApiMcpUsageAttribution = {
  circleId: string;
  actorKind: ApiMcpUsageActorKind;
  actorId: string;
  transport: ApiMcpUsageTransport;
};


export function apiMcpUsagePeriod(current = now()): string {
  return new Date(current + 9 * 60 * 60_000).toISOString().slice(0, 7);
}

export function previousApiMcpUsagePeriod(period = apiMcpUsagePeriod()): string {
  const [year, month] = period.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, 1));
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
}

async function reserveApiMcpUsage(
  db: D1Database,
  attribution: ApiMcpUsageAttribution,
  period: string,
): Promise<void> {
  const reserved = await db.prepare(
    `INSERT INTO circle_api_mcp_usage
      (circle_id, period, actor_kind, actor_id, transport, request_count)
     SELECT ?, ?, ?, ?, ?, 1
     WHERE EXISTS (
       SELECT 1
       FROM circle_entitlements entitlement
       WHERE entitlement.circle_id = ?
         AND entitlement.external_integrations_enabled = 1
         AND (
           entitlement.monthly_api_mcp_request_limit IS NULL
           OR COALESCE((
             SELECT SUM(usage.request_count)
             FROM circle_api_mcp_usage usage
             WHERE usage.circle_id = entitlement.circle_id AND usage.period = ?
           ), 0) < entitlement.monthly_api_mcp_request_limit
         )
     )
     ON CONFLICT (circle_id, period, actor_kind, actor_id, transport)
     DO UPDATE SET request_count = request_count + 1
     RETURNING request_count`,
  ).bind(
    attribution.circleId,
    period,
    attribution.actorKind,
    attribution.actorId,
    attribution.transport,
    attribution.circleId,
    period,
  ).first<{ request_count: number }>();
  if (reserved) return;

  const entitlement = await db.prepare(
    `SELECT external_integrations_enabled, monthly_api_mcp_request_limit
     FROM circle_entitlements WHERE circle_id = ?`,
  ).bind(attribution.circleId).first<{
    external_integrations_enabled: number;
    monthly_api_mcp_request_limit: number | null;
  }>();
  if (!entitlement) {
    throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  }
  if (!entitlement.external_integrations_enabled) {
    throw new ApiError(403, "INTEGRATION_PLAN_UNAVAILABLE", "このサークルでは外部連携を利用できません。");
  }
  throw new ApiError(429, "API_MCP_QUOTA_REACHED", "API・MCPの利用枠に達しています。", {
    limit: entitlement.monthly_api_mcp_request_limit,
    period,
  });
}

async function releaseApiMcpUsage(
  db: D1Database,
  attribution: ApiMcpUsageAttribution,
  period: string,
): Promise<void> {
  await db.batch([
    db.prepare(
      `UPDATE circle_api_mcp_usage
       SET request_count = request_count - 1
       WHERE circle_id = ? AND period = ? AND actor_kind = ? AND actor_id = ?
         AND transport = ? AND request_count > 0`,
    ).bind(
      attribution.circleId,
      period,
      attribution.actorKind,
      attribution.actorId,
      attribution.transport,
    ),
    db.prepare(
      `DELETE FROM circle_api_mcp_usage
       WHERE circle_id = ? AND period = ? AND actor_kind = ? AND actor_id = ?
         AND transport = ? AND request_count = 0`,
    ).bind(
      attribution.circleId,
      period,
      attribution.actorKind,
      attribution.actorId,
      attribution.transport,
    ),
  ]);
}

export async function withApiMcpUsage<T>(
  db: D1Database,
  attribution: ApiMcpUsageAttribution,
  execute: () => Promise<T>,
): Promise<T> {
  const period = apiMcpUsagePeriod();
  await reserveApiMcpUsage(db, attribution, period);
  try {
    return await execute();
  } catch (error) {
    try {
      await releaseApiMcpUsage(db, attribution, period);
    } catch (releaseError) {
      console.error(JSON.stringify({
        message: "failed to release api mcp usage reservation",
        circleId: attribution.circleId,
        actorKind: attribution.actorKind,
        actorId: attribution.actorId,
        transport: attribution.transport,
        error: releaseError instanceof Error ? releaseError.message : String(releaseError),
      }));
    }
    throw error;
  }
}

export type CircleApiMcpUsageAccess = {
  canViewMembers: boolean;
  allowedWorkIds: readonly string[] | null;
  allowedPermissions?: ReadonlySet<Permission>;
};

export async function circleApiMcpUsage(
  db: D1Database,
  circleId: string,
  period = apiMcpUsagePeriod(),
  access?: CircleApiMcpUsageAccess,
): Promise<CircleApiMcpUsage> {
  const [entitlement, rows, integrationRows, integrationPerms, integrationWorks] = await Promise.all([
    db.prepare(
      `SELECT monthly_api_mcp_request_limit
       FROM circle_entitlements WHERE circle_id = ?`,
    ).bind(circleId).first<{ monthly_api_mcp_request_limit: number | null }>(),
    db.prepare(
      `SELECT
         usage.actor_kind,
         usage.actor_id,
         COALESCE(user.display_name, integration.name,
           CASE usage.actor_kind WHEN 'user' THEN '削除済みユーザー' ELSE '削除済み外部連携' END) AS actor_name,
         SUM(CASE usage.transport WHEN 'integration_api' THEN usage.request_count ELSE 0 END) AS api_count,
         SUM(CASE usage.transport WHEN 'remote_mcp' THEN usage.request_count ELSE 0 END) AS mcp_count,
         SUM(usage.request_count) AS total_count
       FROM circle_api_mcp_usage usage
       LEFT JOIN users user ON usage.actor_kind = 'user' AND user.id = usage.actor_id
       LEFT JOIN circle_integrations integration
         ON usage.actor_kind = 'integration' AND integration.id = usage.actor_id
       WHERE usage.circle_id = ? AND usage.period = ?
       GROUP BY usage.actor_kind, usage.actor_id, actor_name
       ORDER BY total_count DESC, actor_name COLLATE NOCASE`,
    ).bind(circleId, period).all<{
      actor_kind: ApiMcpUsageActorKind;
      actor_id: string;
      actor_name: string;
      api_count: number;
      mcp_count: number;
      total_count: number;
    }>(),
    access
      ? db.prepare("SELECT id FROM circle_integrations WHERE circle_id = ?").bind(circleId).all<{ id: string }>()
      : Promise.resolve(null),
    access
      ? db.prepare(
        `SELECT p.integration_id, p.permission
         FROM circle_integration_permissions p
         JOIN circle_integrations i ON i.id = p.integration_id
         WHERE i.circle_id = ?`,
      ).bind(circleId).all<{ integration_id: string; permission: Permission }>()
      : Promise.resolve(null),
    access
      ? db.prepare(
        `SELECT w.integration_id, w.work_id
         FROM circle_integration_works w
         JOIN circle_integrations i ON i.id = w.integration_id
         WHERE i.circle_id = ?`,
      ).bind(circleId).all<{ integration_id: string; work_id: string }>()
      : Promise.resolve(null),
  ]);
  if (!entitlement) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const current = rows.results.reduce((total, row) => total + row.total_count, 0);
  if (!access) {
    return {
      period,
      current,
      limit: entitlement.monthly_api_mcp_request_limit,
      actors: rows.results.map((row) => ({
        actorKind: row.actor_kind,
        actorId: row.actor_id,
        name: row.actor_name,
        api: row.api_count,
        mcp: row.mcp_count,
        total: row.total_count,
      })),
    };
  }

  const visibleIntegrationIds = new Set<string>();
  const existingIntegrationIds = new Set((integrationRows?.results ?? []).map((r) => r.id));
  for (const id of existingIntegrationIds) {
    const perms = (integrationPerms?.results ?? [])
      .filter((p) => p.integration_id === id)
      .map((p) => p.permission);
    const works = (integrationWorks?.results ?? [])
      .filter((w) => w.integration_id === id)
      .map((w) => w.work_id);
    if (access.allowedPermissions && perms.some((perm) => !access.allowedPermissions!.has(perm))) {
      continue;
    }
    if (access.allowedWorkIds !== null) {
      if (works.length === 0 || !works.every((workId) => access.allowedWorkIds!.includes(workId))) {
        continue;
      }
    }
    visibleIntegrationIds.add(id);
  }

  const actors: CircleApiMcpUsage["actors"] = [];
  let aggregatedUserApi = 0;
  let aggregatedUserMcp = 0;
  let aggregatedUserTotal = 0;

  for (const row of rows.results) {
    if (row.actor_kind === "user") {
      if (access.allowedWorkIds !== null) continue;
      if (access.canViewMembers) {
        actors.push({
          actorKind: "user",
          actorId: row.actor_id,
          name: row.actor_name,
          api: row.api_count,
          mcp: row.mcp_count,
          total: row.total_count,
        });
      } else {
        aggregatedUserApi += row.api_count;
        aggregatedUserMcp += row.mcp_count;
        aggregatedUserTotal += row.total_count;
      }
      continue;
    }
    const isDeletedIntegration = !existingIntegrationIds.has(row.actor_id);
    if (isDeletedIntegration ? access.allowedWorkIds === null : visibleIntegrationIds.has(row.actor_id)) {
      actors.push({
        actorKind: "integration",
        actorId: row.actor_id,
        name: row.actor_name,
        api: row.api_count,
        mcp: row.mcp_count,
        total: row.total_count,
      });
    }
  }

  if (!access.canViewMembers && access.allowedWorkIds === null && aggregatedUserTotal > 0) {
    actors.push({
      actorKind: "user",
      actorId: "circle-members",
      name: "サークルメンバー",
      api: aggregatedUserApi,
      mcp: aggregatedUserMcp,
      total: aggregatedUserTotal,
    });
    actors.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "ja"));
  }

  return {
    period,
    current,
    limit: entitlement.monthly_api_mcp_request_limit,
    actors,
  };
}
