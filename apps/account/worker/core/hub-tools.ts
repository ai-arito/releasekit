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

const baseServiceToolSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/u),
  title: z.string().min(1),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
  readOnly: z.boolean(),
  destructive: z.boolean(),
  usageScope: z.literal("circle"),
}).strict();

export type ClipPermissionRequirement = {
  allOf: readonly Permission[];
  anyOf: readonly Permission[];
};

export type HubToolDescriptor = Omit<z.infer<typeof baseServiceToolSchema>, "inputSchema"> & {
  inputSchema: Record<string, unknown>;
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

function assertObjectInputSchema(
  inputSchema: Record<string, unknown>,
  serviceId: HubServiceId,
  toolName: string,
): void {
  const unionKeys = (["oneOf", "anyOf"] as const).filter((key) => Array.isArray(inputSchema[key]));
  if (unionKeys.length > 1) throw invalidServiceInputSchema(serviceId, toolName);
  const unionKey = unionKeys[0];
  if (unionKey) {
    const branches = inputSchema[unionKey] as unknown[];
    if (branches.length === 0 || branches.length > 50 || !branches.every(isSchemaObject)) {
      throw invalidServiceInputSchema(serviceId, toolName);
    }
    for (const branch of branches) assertObjectInputSchema(branch, serviceId, toolName);
    return;
  }
  if (inputSchema.type !== "object" || !isSchemaObject(inputSchema.properties)
    || inputSchema.additionalProperties !== false) {
    throw invalidServiceInputSchema(serviceId, toolName);
  }
  const propertyNames = new Set(Object.keys(inputSchema.properties));
  if (inputSchema.required !== undefined) {
    if (!Array.isArray(inputSchema.required)
      || inputSchema.required.some((value) => typeof value !== "string" || !propertyNames.has(value))
      || new Set(inputSchema.required).size !== inputSchema.required.length) {
      throw invalidServiceInputSchema(serviceId, toolName);
    }
  }
}

export function externalHubInputSchema(
  inputSchema: Record<string, unknown>,
  serviceId: HubServiceId,
  toolName: string,
): {
  inputSchema: Record<string, unknown>;
  serviceAcceptsCircleId: boolean;
} {
  assertObjectInputSchema(inputSchema, serviceId, toolName);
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
  if (inputSchema.type !== "object" || !isSchemaObject(inputSchema.properties)) {
    throw invalidServiceInputSchema(serviceId, toolName);
  }
  const properties = inputSchema.properties;
  const serviceAcceptsCircleId = Object.hasOwn(properties, "circleId");
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required.filter((value): value is string => typeof value === "string")
    : [];
  return {
    inputSchema: {
      ...inputSchema,
      properties: {
        ...properties,
        circleId: circleIdInputSchema,
      },
      required: [...new Set([...required, "circleId"])],
    },
    serviceAcceptsCircleId,
  };
}

type SisterServiceId = HubServiceId;

const SCOPE_PREFIX = {
  li1: "links",
  banner: "banners",
  logset: "changelogs",
  clip: "clip",
} as const satisfies Record<SisterServiceId, string>;

export const HUB_CATALOG_TIMEOUT_MS = 5_000;

export type UnavailableHubService = { service: HubServiceId; code: string };

function buildHubToolDescriptors(
  serviceId: SisterServiceId,
  rawTools: z.infer<typeof baseServiceToolSchema>[],
): HubToolDescriptor[] {
  const names = new Set<string>();
  return rawTools.map((tool) => {
    if (names.has(tool.name)) {
      throw new ApiError(503, "DUPLICATE_SERVICE_TOOL", `${serviceId}.aritoのツール名が重複しています。`, {
        service: serviceId,
        tool: tool.name,
      });
    }
    names.add(tool.name);
    const externalInput = externalHubInputSchema(tool.inputSchema, serviceId, tool.name);
    return {
      ...tool,
      inputSchema: externalInput.inputSchema,
      serviceInputSchema: tool.inputSchema,
      serviceAcceptsCircleId: externalInput.serviceAcceptsCircleId,
      serviceId,
      namespacedName: `${serviceId}_${tool.name}`,
      requiredScope: `${SCOPE_PREFIX[serviceId]}.${tool.readOnly ? "read" : "write"}` as AccountMcpScope,
      requiredPermissions: null,
    };
  });
}

async function serviceCatalog(serviceId: SisterServiceId): Promise<HubToolDescriptor[]> {
  if (serviceId === "logset") {
    return buildHubToolDescriptors("logset", logsetToolCatalog());
  }
  if (serviceId === "banner") {
    return buildHubToolDescriptors("banner", bannerToolCatalog());
  }
  if (serviceId === "li1") {
    return buildHubToolDescriptors("li1", li1ToolCatalog());
  }
  return buildHubToolDescriptors("clip", clipToolCatalog());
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
  if (principal.kind === "user") {
    if (!principal.circleIds.includes(circleId)) {
      throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", {
        circleId,
      });
    }
    return { ...principal, circleIds: [circleId], scopes: principal.scopes };
  }
  if (principal.actor.allowedCircleIds === null || !principal.actor.allowedCircleIds.includes(circleId)) {
    throw new ApiError(403, "CIRCLE_NOT_GRANTED", "この連携には対象サークルが許可されていません。", {
      circleId,
    });
  }
  return {
    ...principal,
    actor: { ...principal.actor, allowedCircleIds: [circleId] },
  };
}

function serviceInput(descriptor: HubToolDescriptor, input: unknown): unknown {
  if (descriptor.serviceAcceptsCircleId) return input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const { circleId: _circleId, ...rest } = input as Record<string, unknown>;
  return rest;
}

async function cachedServiceCatalog(_env: Bindings, serviceId: HubServiceId): Promise<HubToolDescriptor[]> {
  return serviceCatalog(serviceId);
}

export async function loadHubToolCatalog(env: Bindings): Promise<{
  tools: HubToolDescriptor[];
  unavailableServices: UnavailableHubService[];
}> {
  const catalogs = await Promise.allSettled(HUB_SERVICE_IDS.map((serviceId) => cachedServiceCatalog(env, serviceId)));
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
  if (descriptor.serviceId === "logset") {
    try {
      return await executeChangelogTool(
        createAccountLogsetRuntime(env),
        authorization as LogsetAuthorizationContext,
        descriptor.name as ChangelogToolName,
        serviceInput(descriptor, input),
      );
    } catch (error) {
      toAccountApiError(error);
    }
  }
  if (descriptor.serviceId === "banner") {
    try {
      return await executeBannerTool(
        createAccountBannerRuntime(env),
        authorization as BannerAuthorizationContext,
        descriptor.name as BannerToolName,
        serviceInput(descriptor, input),
      );
    } catch (error) {
      toAccountBannerApiError(error);
    }
  }
  if (descriptor.serviceId === "li1") {
    try {
      return await executeLinkTool(
        createAccountLi1Runtime(env),
        authorization as Li1AuthorizationContext,
        descriptor.name as LinkToolName,
        serviceInput(descriptor, input),
      );
    } catch (error) {
      toAccountLi1ApiError(error);
    }
  }
  try {
    return await executeClipTool(
      createAccountClipEnv(env),
      authorization as ClipAuthorizationContext,
      descriptor.name as ClipToolName,
      serviceInput(descriptor, input),
    );
  } catch (error) {
    toAccountClipApiError(error);
  }
}

export async function findHubTool(env: Bindings, namespacedName: string): Promise<HubToolDescriptor> {
  const parsed = parseHubToolName(namespacedName);
  if (!parsed) throw new ApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  const tools = await cachedServiceCatalog(env, parsed.serviceId);
  const descriptor = tools.find((tool) => tool.name === parsed.localName);
  if (!descriptor) throw new ApiError(404, "TOOL_NOT_FOUND", "ツールが見つかりません。");
  return descriptor;
}
