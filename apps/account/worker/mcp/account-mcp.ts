import { ACCOUNT_ORIGIN } from "../../shared/services";
import { requireActiveUser } from "../core/auth";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  Server,
  acceptedContent,
  createMcpHandler,
  inputRequired,
  inputResponse,
  isLegacyRequest,
  isJsonContentType,
  type CallToolResult,
  type ServerContext,
  type Tool,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { ACCOUNT_TOOL_CATALOG, ACCOUNT_TOOL_NAMES } from "../../shared/account-tools";
import { ACCOUNT_MCP_SCOPES, type AccountMcpScope } from "../../shared/mcp-scopes";
import { ACCOUNT_TOOL_INPUT_SCHEMAS } from "../core/account-tools";
import { findHubTool, loadHubToolCatalog } from "../core/hub-tools";
import { externalToolCatalog } from "../core/external-tool-catalog";
import { executeExternalAccountTool, executeExternalHubTool } from "../core/external-tool-execution";
import {
  BOT_MAIL_TOOL_CATALOG,
  BOT_MAIL_TOOL_INPUT_SCHEMAS,
  BOT_MAIL_TOOL_NAMES,
  executeBotMailTool,
  getOwnedBotMailDomain,
  isBotMailToolName,
} from "../core/bot-mail";
import { ApiError } from "../core/http";
import { readBoundedJson } from "../core/bounded-json";
import { recordIntegrationClientUse } from "../core/oauth-grants";
import type { Bindings } from "../types";
import { d1LegacyMcpHandler } from "./account-mcp-d1";

export const ACCOUNT_MCP_RESOURCE = `${ACCOUNT_ORIGIN}/mcp`;
const MCP_BODY_MAX_BYTES = 14 * 1024 * 1024;
const MAX_TOOL_INPUT_ELEMENTS = 10_000;

function toolInputElementCount(value: unknown): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const child of node) {
        if (++count > MAX_TOOL_INPUT_ELEMENTS) return count;
        if (child !== null && typeof child === "object") stack.push(child);
      }
      continue;
    }
    for (const key in node) {
      if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
      if (++count > MAX_TOOL_INPUT_ELEMENTS) return count;
      const child = (node as Record<string, unknown>)[key];
      if (child !== null && typeof child === "object") stack.push(child);
    }
  }
  return count;
}

async function parsedMcpBody(request: Request): Promise<unknown> {
  try { return await readBoundedJson(request, MCP_BODY_MAX_BYTES, request.signal); }
  catch (error) {
    if (error instanceof ApiError && error.status === 413) throw error;
    throw new ApiError(400, "MCP_INVALID_JSON", "Parse error: Invalid JSON");
  }
}

export type AccountMcpGrantProps = {
  userId: string;
  circleIds: string[];
  clientId: string;
  scopes: AccountMcpScope[];
};

const confirmationSchema = z.object({ confirm: z.literal(true) }).strict();

function toolResult(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

function toolError(error: unknown): CallToolResult {
  if (error instanceof ApiError) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ code: error.code, message: error.message, details: error.details }) }],
    };
  }
  console.error(JSON.stringify({
    message: "mcp tool execution failed",
    error: error instanceof Error ? error.message : String(error),
  }));
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" }) }],
  };
}

function confirmationResult(
  title: string,
  context: ServerContext,
  destructive: boolean,
): CallToolResult | ReturnType<typeof inputRequired> | null {
  const response = inputResponse(context.mcpReq.inputResponses, "confirmation");
  if (response.kind === "elicit" && response.action !== "accept") {
    return toolError(new ApiError(403, "USER_CONFIRMATION_DECLINED", "利用者が操作を取り消しました。"));
  }
  if (!destructive && response.kind !== "elicit") return null;
  const confirmation = acceptedContent(context.mcpReq.inputResponses, "confirmation", confirmationSchema);
  if (confirmation?.confirm) return null;
  return inputRequired({
    inputRequests: {
      confirmation: inputRequired.elicit({
        message: `${title}を実行します。内容を確認して続行してください。`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: { type: "boolean", title: "この操作を実行する" },
          },
          required: ["confirm"],
        },
      }),
    },
  });
}

export function createAccountMcpServer(env: Bindings, props: AccountMcpGrantProps, legacyProjectionServer?: Server): Server {
  const server = new Server({ name: "account.arito", version: "3.0.0" }, {
    capabilities: { tools: {} },
    inputRequired: { roundTimeoutMs: 10 * 60_000 },
  });
  const scopes = new Set(props.scopes.filter((scope): scope is AccountMcpScope => ACCOUNT_MCP_SCOPES.includes(scope)));
  const actor = {
    kind: "user" as const,
    env,
    userId: props.userId,
    scopes,
    allowedCircleIds: props.circleIds,
    allowedWorkIds: null,
    requireExternalIntegrationsEnabled: true,
  };
  const principal = { kind: "user" as const, userId: props.userId, circleIds: props.circleIds, scopes };

  server.setRequestHandler("tools/list", async () => {
    const services = await loadHubToolCatalog(env);
    const catalog = await externalToolCatalog(services.tools, services.unavailableServices);
    const domain = getOwnedBotMailDomain(env, props.userId);
    const botMailTools: Tool[] = domain !== null
      ? BOT_MAIL_TOOL_NAMES.map((toolName): Tool => {
        const descriptor = BOT_MAIL_TOOL_CATALOG[toolName];
        return {
          name: toolName,
          title: descriptor.title,
          description: descriptor.description(domain),
          inputSchema: z.toJSONSchema(BOT_MAIL_TOOL_INPUT_SCHEMAS[toolName], { io: "input" }) as Tool["inputSchema"],
          annotations: { readOnlyHint: descriptor.readOnly, destructiveHint: descriptor.destructive },
          _meta: {
            usageScope: "account",
            catalogVersion: catalog.catalogVersion,
          },
        };
      })
      : [];
    return {
      tools: [
        ...catalog.tools.map((tool): Tool => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema as Tool["inputSchema"],
          ...("outputSchema" in tool ? { outputSchema: { type: "object", ...tool.outputSchema } as Tool["outputSchema"] } : {}),
          annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive },
          _meta: {
            requiredScope: tool.requiredScope,
            requiredPermissions: tool.requiredPermissions,
            ...(tool.service === "account" ? {} : { service: tool.service }),
            usageScope: tool.usageScope,
            catalogVersion: catalog.catalogVersion,
          },
        })),
        ...botMailTools,
      ],
      _meta: {
        catalogVersion: catalog.catalogVersion,
        unavailableServices: services.unavailableServices,
      },
    };
  });

  server.setRequestHandler("tools/call", async (request, context) => {
    const { name, arguments: input = {} } = request.params;
    try {
      if (toolInputElementCount(input) > MAX_TOOL_INPUT_ELEMENTS) {
        throw new ApiError(422, "TOOL_INPUT_ELEMENT_LIMIT_EXCEEDED",
          `Tool arguments exceed the limit of ${MAX_TOOL_INPUT_ELEMENTS} combined array elements and object members.`,
          { maximumElements: MAX_TOOL_INPUT_ELEMENTS });
      }
      if (isBotMailToolName(name)) {
        const response = (legacyProjectionServer ?? server).projectCallToolResult(
          toolResult(await executeBotMailTool(env, props.userId, name, input)),
          undefined,
        );
        if (!response.isError) await recordIntegrationClientUse(env.DB, props.userId, "remote_mcp", props.clientId);
        return response;
      }
      if (ACCOUNT_TOOL_NAMES.includes(name as typeof ACCOUNT_TOOL_NAMES[number])) {
        const accountName = name as typeof ACCOUNT_TOOL_NAMES[number];
        const descriptor = ACCOUNT_TOOL_CATALOG[accountName];
        const parsed = ACCOUNT_TOOL_INPUT_SCHEMAS[accountName].safeParse(input);
        if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
        const confirmation = confirmationResult(descriptor.title, context, Boolean(descriptor.destructive));
        if (confirmation) return confirmation;
        const response = (legacyProjectionServer ?? server).projectCallToolResult(toolResult(await executeExternalAccountTool(actor, "remote_mcp", accountName, parsed.data)), undefined);
        if (!response.isError) await recordIntegrationClientUse(env.DB, props.userId, "remote_mcp", props.clientId);
        return response;
      }
      const descriptor = await findHubTool(env, name);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
      }
      const confirmation = confirmationResult(descriptor.title, context, descriptor.destructive);
      if (confirmation) return confirmation;
      const result = await executeExternalHubTool(env, principal, "remote_mcp", name, input, descriptor);
      const response = toolResult(result);
      if (descriptor.outputSchema) {
        if (!result || typeof result !== "object" || Array.isArray(result)) throw new ApiError(503, "INVALID_TOOL_OUTPUT", "応答の形式を確認できませんでした。");
        response.structuredContent = result as Record<string, unknown>;
      }
      const projected = (legacyProjectionServer ?? server).projectCallToolResult(response, descriptor.outputSchema);
      if (!projected.isError) await recordIntegrationClientUse(env.DB, props.userId, "remote_mcp", props.clientId);
      return projected;
    } catch (error) {
      return toolError(error);
    }
  });
  return server;
}

export function createAccountMcpHttpHandler(env: Bindings, props: AccountMcpGrantProps) {
  const factory = () => createAccountMcpServer(env, props);
  const reportTransportError = (error: Error) => {
    console.error(JSON.stringify({ message: "mcp transport error", error: error.message }));
  };
  const handler = createMcpHandler(factory, {
    legacy: "stateless",
    responseMode: "auto",
    onerror: reportTransportError,
  });
  const legacy = d1LegacyMcpHandler(env, props, projector => createAccountMcpServer(env, props, projector),
    value => confirmationSchema.safeParse(value).success);
  return {
    async fetch(request: Request, options?: Parameters<typeof handler.fetch>[1]) {
      let servedOptions = options;
      if (request.method === "POST" && options?.parsedBody === undefined && isJsonContentType(request.headers.get("Content-Type"))) {
        try { servedOptions = { ...options, parsedBody: await parsedMcpBody(request) }; }
        catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return Response.json({ jsonrpc: "2.0", id: null, error: {
            code: error.status === 413 ? -32600 : -32700, message: error.message,
          } }, { status: error.status, headers: { "Cache-Control": "no-store" } });
        }
      }
      if (await isLegacyRequest(request, servedOptions?.parsedBody)) return legacy(request, servedOptions);
      return handler.fetch(request, servedOptions);
    },
  };
}

export class AccountMcpApiHandler extends WorkerEntrypoint<Bindings, AccountMcpGrantProps> {
  override async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props;
    try { await requireActiveUser(this.env.DB, props.userId); }
    catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return Response.json({ error: error.code }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    }
    const handler = createAccountMcpHttpHandler(this.env, props);
    return handler.fetch(request, {
      authInfo: {
        token: "validated-by-workers-oauth-provider",
        clientId: props.clientId,
        scopes: props.scopes,
        resource: new URL(ACCOUNT_MCP_RESOURCE),
      },
    });
  }
}
