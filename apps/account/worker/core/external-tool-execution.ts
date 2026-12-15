import { requireActiveUser } from "./auth";
import type { AccountToolName } from "../../shared/account-tools";
import {
  executeAccountTool,
  type AccountToolActor,
} from "./account-tools";
import {
  executeHubTool,
  findHubTool,
  hubToolCircleId,
  parseHubToolName,
  type HubToolDescriptor,
} from "./hub-tools";
import type { HubPrincipal } from "./hub-authorization";
import { ApiError } from "./http";
import {
  withApiMcpUsage,
  type ApiMcpUsageAttribution,
  type ApiMcpUsageTransport,
} from "./api-mcp-usage";
import type { Bindings } from "../types";

function inputCircleId(input: unknown): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const circleId = (input as Record<string, unknown>).circleId;
  return typeof circleId === "string" ? circleId : null;
}

function integrationCircleId(actor: Extract<AccountToolActor, { kind: "integration" }>): string {
  if (actor.allowedCircleIds?.length !== 1 || !actor.allowedCircleIds[0]) {
    throw new ApiError(403, "INTEGRATION_CIRCLE_REQUIRED", "対象サークルを確認できませんでした。");
  }
  return actor.allowedCircleIds[0];
}

function attributionForActor(
  actor: AccountToolActor,
  circleId: string,
  transport: ApiMcpUsageTransport,
): ApiMcpUsageAttribution {
  if (actor.kind === "integration") {
    const grantedCircleId = integrationCircleId(actor);
    if (circleId !== grantedCircleId) {
      throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", {
        circleId,
      });
    }
    return {
      circleId,
      actorKind: actor.userId ? "user" : "integration",
      actorId: actor.userId ?? actor.integrationId,
      transport,
    };
  }
  if (actor.allowedCircleIds !== null && !actor.allowedCircleIds.includes(circleId)) {
    throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", {
      circleId,
    });
  }
  return { circleId, actorKind: "user", actorId: actor.userId, transport };
}

export async function executeExternalAccountTool(
  actor: AccountToolActor,
  transport: ApiMcpUsageTransport,
  name: AccountToolName,
  input: unknown,
): Promise<unknown> {
  const circleId = actor.kind === "integration" ? integrationCircleId(actor) : inputCircleId(input);
  if (!circleId) return executeAccountTool(actor, name, input);
  const attribution = attributionForActor(actor, circleId, transport);
  return withApiMcpUsage(actor.env.DB, attribution, () => executeAccountTool(actor, name, input));
}

export async function executeExternalHubTool(
  env: Bindings,
  principal: HubPrincipal,
  transport: ApiMcpUsageTransport,
  toolName: string,
  input: unknown,
  descriptor: HubToolDescriptor | null,
): Promise<unknown> {
  if (principal.kind === "user") await requireActiveUser(env.DB, principal.userId);
  const circleId = hubToolCircleId(input);
  const attribution = principal.kind === "integration"
    ? attributionForActor(principal.actor, circleId, transport)
    : (() => {
      if (!principal.circleIds.includes(circleId)) {
        throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", {
          circleId,
        });
      }
      return {
        circleId,
        actorKind: "user" as const,
        actorId: principal.userId,
        transport,
      };
    })();
  const parsedName = parseHubToolName(toolName);
  if (!parsedName) throw new ApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  const tool = descriptor ?? await findHubTool(env, toolName);
  const scopes = principal.kind === "user" ? principal.scopes : principal.actor.scopes;
  if (!scopes.has(tool.requiredScope)) {
    throw new ApiError(403, "OAUTH_SCOPE_REQUIRED", "この連携には必要な許可がありません。", { scope: tool.requiredScope });
  }
  return withApiMcpUsage(env.DB, attribution, () => executeHubTool(env, principal, tool, input));
}
