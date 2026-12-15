import { useEffect } from "react";
import { ACCOUNT_TOOL_CATALOG, WEBMCP_TOOL_NAMES } from "../../shared/account-tools";
import { api, jsonBody } from "./api";

const emptyInputSchema = { type: "object", properties: {}, additionalProperties: false };
const circleInputSchema = {
  type: "object",
  properties: { circleId: { type: "string", format: "uuid", pattern: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$", description: "対象サークルのID" } },
  required: ["circleId"],
  additionalProperties: false,
};
const WEBMCP_INPUT_SCHEMAS = {
  get_account: emptyInputSchema,
  list_circles: emptyInputSchema,
  get_circle: circleInputSchema,
  list_circle_members: circleInputSchema,
  list_circle_permission_groups: circleInputSchema,
  list_circle_invitations: circleInputSchema,
  list_circle_works: circleInputSchema,
} satisfies Record<(typeof WEBMCP_TOOL_NAMES)[number], Record<string, unknown>>;

type ModelContextTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (input: Record<string, unknown>) => Promise<unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    untrustedContentHint?: boolean;
  };
};

type ModelContext = {
  registerTool(tool: ModelContextTool, options?: { signal?: AbortSignal }): Promise<void>;
};

declare global {
  interface Document {
    readonly modelContext?: ModelContext;
  }
}

export function useWebMcpTools(): void {
  useEffect(() => {
    const modelContext = document.modelContext;
    if (!modelContext) return;
    const controller = new AbortController();
    const registrations = WEBMCP_TOOL_NAMES.map((name) => {
      const descriptor = ACCOUNT_TOOL_CATALOG[name];
      return modelContext.registerTool({
        name,
        title: descriptor.title,
        description: descriptor.description,
        inputSchema: WEBMCP_INPUT_SCHEMAS[name],
        async execute(input) {
          return api(`/integrations/webmcp/call`, {
            method: "POST",
            ...jsonBody({ name, input }),
          });
        },
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: true,
        },
      }, { signal: controller.signal });
    });
    void Promise.all(registrations).catch((error: unknown) => {
      console.error("WebMCP tool registration failed", error);
    });
    return () => controller.abort();
  }, []);
}
