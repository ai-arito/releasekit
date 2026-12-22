import { z } from "zod";
import {
  bannerToolCatalog,
  executeBannerTool,
  type BannerAuthorizationContext,
  type BannerToolName,
} from "@service-arito/banner-core/worker";
import {
  accountHubToolCatalog as clipToolCatalog,
  executeClipTool,
  type ClipToolName,
  type HubCallerAuthorization as ClipAuthorizationContext,
} from "@service-arito/clip-core/worker";
import {
  executeLinkTool,
  li1ToolCatalog,
  type Li1AuthorizationContext,
  type LinkToolName,
} from "@service-arito/li1-core/worker";
import {
  executeChangelogTool,
  logsetToolCatalog,
  type ChangelogToolName,
  type LogsetAuthorizationContext,
} from "@service-arito/logset-core/worker";
import type { AccountMcpScope } from "../../shared/mcp-scopes";
import {
  authorizationForHubService,
  HUB_SERVICE_IDS,
  type HubPrincipal,
  type HubServiceId,
} from "./hub-authorization";
import { ApiError } from "./http";
import { createAccountBannerRuntime, toAccountBannerApiError } from "./banner-runtime";
import { createAccountClipEnv, toAccountClipApiError } from "./clip-runtime";
import { createAccountLi1Runtime, toAccountLi1ApiError } from "./li1-runtime";
import { createAccountLogsetRuntime, toAccountApiError } from "./logset-runtime";
import type { Permission } from "./permissions";
import type { Bindings } from "../types";

type ServiceTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  destructive: boolean;
  usageScope: "circle";
};

export type ClipPermissionRequirement = {
  allOf: readonly Permission[];
  anyOf: readonly Permission[];
};

export type HubToolDescriptor = ServiceTool & {
  outputSchema?: Record<string, unknown>;
  serviceInputSchema: Record<string, unknown>;
  serviceAcceptsCircleId: boolean;
  serviceId: HubServiceId;
  namespacedName: string;
  requiredScope: AccountMcpScope;
  requiredPermissions: ClipPermissionRequirement | null;
};

const circleIdSchema = z.uuid();
const circleIdInputSchema = {
  type: "string",
  format: "uuid",
  description: "利用を記録する対象サークルのID",
} as const;

function invalidServiceInputSchema(serviceId: HubServiceId, toolName: string): ApiError {
  return new ApiError(503, "INVALID_SERVICE_CATALOG", "姉妹サービスの入力仕様を確認できませんでした。", {
    service: serviceId,
    tool: toolName,
  });
}

function isSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function externalHubInputSchema(
  inputSchema: Record<string, unknown>,
  serviceId: HubServiceId,
  toolName: string,
): {
  inputSchema: Record<string, unknown>;
  serviceAcceptsCircleId: boolean;
} {
  const unionKeys = (["oneOf", "anyOf"] as const)
    .filter((key) => Array.isArray(inputSchema[key]));
  if (unionKeys.length > 1) throw invalidServiceInputSchema(serviceId, toolName);
  const unionKey = unionKeys[0];
  if (unionKey) {
    const branches = inputSchema[unionKey] as unknown[];
    if (branches.length === 0 || branches.length > 50 || !branches.every(isSchemaObject)) {
      throw invalidServiceInputSchema(serviceId, toolName);
    }
    const externalBranches = branches.map((branch) => externalHubInputSchema(branch, serviceId, toolName));
    const acceptance = new Set(externalBranches.map((branch) => branch.serviceAcceptsCircleId));
    if (acceptance.size !== 1) throw invalidServiceInputSchema(serviceId, toolName);
    return {
      inputSchema: {
        ...inputSchema,
        [unionKey]: externalBranches.map((branch) => branch.inputSchema),
      },
      serviceAcceptsCircleId: externalBranches[0]?.serviceAcceptsCircleId ?? false,
    };
  }
  if (inputSchema.type !== "object" || !isSchemaObject(inputSchema.properties)
    || inputSchema.additionalProperties !== false) {
    throw invalidServiceInputSchema(serviceId, toolName);
  }
  const properties = inputSchema.properties;
  const serviceAcceptsCircleId = Object.hasOwn(properties, "circleId");
  const required = inputSchema.required === undefined ? [] : inputSchema.required;
  if (!Array.isArray(required)
    || required.some(key => typeof key !== "string" || !Object.prototype.propertyIsEnumerable.call(properties, key))
    || new Set(required).size !== required.length) {
    throw invalidServiceInputSchema(serviceId, toolName);
  }
  return {
    inputSchema: {
      ...inputSchema,
      properties: {
        ...properties,
        circleId: circleIdInputSchema,
      },
      required: required.includes("circleId") ? [...required] : [...required, "circleId"],
    },
    serviceAcceptsCircleId,
  };
}

const services = {
  li1: { scope: "links", catalog: li1ToolCatalog, error: toAccountLi1ApiError },
  banner: { scope: "banners", catalog: bannerToolCatalog, error: toAccountBannerApiError },
  logset: { scope: "changelogs", catalog: logsetToolCatalog, error: toAccountApiError },
  clip: { scope: "clip", catalog: clipToolCatalog, error: toAccountClipApiError },
} as const satisfies Record<HubServiceId, unknown>;

export type UnavailableHubService = { service: HubServiceId; code: string };

const CLIP_RAW_VIEW_TOOLS = new Set([
  "list_issue_events", "get_event", "get_crash_forensics", "list_feedback", "get_feedback", "export_issues_for_ai",
]);

function buildHubToolDescriptors(
  serviceId: HubServiceId,
  rawTools: ServiceTool[],
): HubToolDescriptor[] {
  const names = new Set<string>();
  return rawTools.map((tool) => {
    if (names.has(tool.name)) {
      throw new ApiError(503, "DUPLICATE_SERVICE_TOOL", `サービス ${serviceId} のツール名が重複しています。`, {
        service: serviceId,
        tool: tool.name,
      });
    }
    names.add(tool.name);
    const clipCredentials = serviceId === "clip" && (tool.name === "get_dsn_setup" || tool.name === "get_plugin_bundle");
    const clipRaw = serviceId === "clip" && CLIP_RAW_VIEW_TOOLS.has(tool.name);
    const externalInput = externalHubInputSchema(tool.inputSchema, serviceId, tool.name);
    return {
      ...tool,
      inputSchema: externalInput.inputSchema,
      serviceInputSchema: tool.inputSchema,
      serviceAcceptsCircleId: externalInput.serviceAcceptsCircleId,
      serviceId,
      namespacedName: `${serviceId}_${tool.name}`,
      requiredScope: clipRaw ? "clip.raw.read" : `${services[serviceId].scope}.${tool.readOnly && !clipCredentials ? "read" : "write"}` as AccountMcpScope,
      requiredPermissions: clipRaw
        ? { allOf: ["clip.view", "clip.raw.view"], anyOf: [] }
        : clipCredentials ? { allOf: ["clip.view", "clip.manage"], anyOf: [] } : null,
    };
  });
}

const serviceCatalogs = new Map<HubServiceId, HubToolDescriptor[]>();
const toolsByName = new Map<string, HubToolDescriptor>();

async function serviceCatalog(serviceId: HubServiceId): Promise<HubToolDescriptor[]> {
  const cached = serviceCatalogs.get(serviceId);
  if (cached) return cached;
  const tools = buildHubToolDescriptors(serviceId, services[serviceId].catalog());
  serviceCatalogs.set(serviceId, tools);
  for (const tool of tools) toolsByName.set(tool.namespacedName, tool);
  return tools;
}

export function hubToolCircleId(input: unknown): string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  }
  const parsed = circleIdSchema.safeParse((input as Record<string, unknown>).circleId);
  if (!parsed.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "対象サークルを確認してください。", {
      fields: { circleId: ["UUID形式で指定してください。"] },
    });
  }
  return parsed.data;
}

function principalForCircle(principal: HubPrincipal, circleId: string): HubPrincipal {
  const allowed = principal.kind === "user" ? principal.circleIds : principal.actor.allowedCircleIds;
  if (!allowed?.includes(circleId)) {
    throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", { circleId });
  }
  return principal.kind === "user"
    ? { ...principal, circleIds: [circleId] }
    : { ...principal, actor: { ...principal.actor, allowedCircleIds: [circleId] } };
}

function serviceInput(descriptor: HubToolDescriptor, input: unknown): unknown {
  if (descriptor.serviceAcceptsCircleId) return input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const { circleId: _circleId, ...rest } = input as Record<string, unknown>;
  return rest;
}

export async function loadHubToolCatalog(_env: Bindings): Promise<{
  tools: HubToolDescriptor[];
  unavailableServices: UnavailableHubService[];
}> {
  const catalogs = await Promise.allSettled(HUB_SERVICE_IDS.map(serviceCatalog));
  const tools: HubToolDescriptor[] = [];
  const unavailableServices: UnavailableHubService[] = [];
  catalogs.forEach((catalog, index) => {
    if (catalog.status === "fulfilled") tools.push(...catalog.value);
    else unavailableServices.push({
      service: HUB_SERVICE_IDS[index]!,
      code: catalog.reason instanceof ApiError ? catalog.reason.code : "SERVICE_CATALOG_UNAVAILABLE",
    });
  });
  return { tools, unavailableServices };
}

export function parseHubToolName(name: string): { serviceId: HubServiceId; localName: string } | null {
  for (const serviceId of HUB_SERVICE_IDS) {
    const prefix = `${serviceId}_`;
    if (name.startsWith(prefix)) {
      const localName = name.slice(prefix.length);
      return localName ? { serviceId, localName } : null;
    }
  }
  return null;
}

export async function executeHubTool(
  env: Bindings,
  principal: HubPrincipal,
  descriptor: HubToolDescriptor,
  input: unknown,
): Promise<unknown> {
  const circleId = hubToolCircleId(input);
  const authorization = await authorizationForHubService(
    env,
    principalForCircle(principal, circleId),
    descriptor.serviceId,
  );
  const { serviceId, name } = descriptor;
  try {
    const args = serviceInput(descriptor, input);
    switch (serviceId) {
      case "logset":
        return await executeChangelogTool(createAccountLogsetRuntime(env),
          authorization as LogsetAuthorizationContext, name as ChangelogToolName, args);
      case "banner":
        return await executeBannerTool(createAccountBannerRuntime(env),
          authorization as BannerAuthorizationContext, name as BannerToolName, args);
      case "li1":
        return await executeLinkTool(createAccountLi1Runtime(env),
          authorization as Li1AuthorizationContext, name as LinkToolName, args);
      case "clip":
        return await executeClipTool(createAccountClipEnv(env),
          authorization as ClipAuthorizationContext, name as ClipToolName, args);
    }
  } catch (error) {
    services[serviceId].error(error);
  }
}

export async function findHubTool(_env: Bindings, namespacedName: string): Promise<HubToolDescriptor> {
  const parsed = parseHubToolName(namespacedName);
  if (!parsed) throw new ApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  if (!serviceCatalogs.has(parsed.serviceId)) await serviceCatalog(parsed.serviceId);
  const descriptor = toolsByName.get(namespacedName);
  if (!descriptor) throw new ApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  return descriptor;
}
