import { z } from "zod";
import {
  ACCOUNT_TOOL_CATALOG,
  ACCOUNT_TOOL_NAMES,
} from "../../shared/account-tools";
import { ACCOUNT_TOOL_INPUT_SCHEMAS, requiredScopeForTool, accountToolUsageScope } from "./account-tools";
import { sha256 } from "./crypto";
import type { Bindings } from "../types";
import { loadHubToolCatalog, type HubToolDescriptor, type UnavailableHubService } from "./hub-tools";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function buildAccountTools() {
  return ACCOUNT_TOOL_NAMES.map((name) => ({
    name,
    ...ACCOUNT_TOOL_CATALOG[name],
    inputSchema: z.toJSONSchema(ACCOUNT_TOOL_INPUT_SCHEMAS[name], { io: "input" }),
    destructive: Boolean(ACCOUNT_TOOL_CATALOG[name].destructive),
    requiredScope: requiredScopeForTool(name),
    requiredPermissions: null,
    service: "account" as const,
    usageScope: accountToolUsageScope(name),
  }));
}

let cachedAccountTools: ReturnType<typeof buildAccountTools> | undefined;

type Transport = "remote_mcp" | "integration_api";
const catalogs = new Map<Transport, Awaited<ReturnType<typeof buildCatalog>>>();

export async function externalToolCatalog(env: Bindings, transport: Transport) {
  const cached = catalogs.get(transport);
  if (cached) return cached;
  const { tools, unavailableServices } = await loadHubToolCatalog(env);
  const catalog = await buildCatalog(tools, unavailableServices, transport);
  if (!unavailableServices.length) catalogs.set(transport, catalog);
  return catalog;
}

async function buildCatalog(serviceTools: readonly HubToolDescriptor[], unavailableServices: readonly UnavailableHubService[], transport: Transport) {
  const accountTools = cachedAccountTools ??= buildAccountTools();
  const tools = [
    ...accountTools.map(tool => transport === "integration_api" && tool.name === "get_account" ? {
      ...tool,
      description: "本人が同意した利用者連携で、本人の利用者IDのみを取得します。",
      requiredScope: "circles.read" as const,
      requiredPermissions: { allOf: ["circle.view"], anyOf: [] },
    } : tool),
    ...serviceTools.map((tool) => ({
      name: tool.namespacedName,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      readOnly: tool.readOnly,
      destructive: tool.destructive,
      requiredScope: tool.requiredScope,
      requiredPermissions: tool.requiredPermissions,
      service: tool.serviceId,
      usageScope: tool.usageScope,
    })),
  ];
  return {
    catalogVersion: await sha256(canonicalJson(unavailableServices.length ? { tools, unavailableServices } : tools)),
    ...(unavailableServices.length ? { unavailableServices } : {}),
    tools,
  };
}
