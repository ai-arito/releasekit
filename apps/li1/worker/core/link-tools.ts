import {
  executeLinkTool as executeLinkToolCore,
  LINK_TOOL_INPUT_SCHEMAS,
  type LinkToolName,
} from "@service-arito/li1-core/worker";
import { createLi1Runtime } from "./runtime";
import type { Bindings, Li1AuthorizationContext } from "../types";

export { LINK_TOOL_INPUT_SCHEMAS };

export function executeLinkTool(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  name: LinkToolName,
  rawInput: unknown,
): Promise<unknown> {
  return executeLinkToolCore(createLi1Runtime(env), authorization, name, rawInput);
}
