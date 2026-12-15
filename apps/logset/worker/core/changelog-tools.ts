import {
  CHANGELOG_TOOL_INPUT_SCHEMAS,
  executeChangelogTool as executeChangelogToolCore,
  type ChangelogToolName,
} from "@service-arito/logset-core/worker";
import type { Bindings, LogsetAuthorizationContext } from "../types";
import { createLogsetRuntime } from "./runtime";

export { CHANGELOG_TOOL_INPUT_SCHEMAS };

export function executeChangelogTool(
  env: Bindings,
  authorization: LogsetAuthorizationContext,
  name: ChangelogToolName,
  rawInput: unknown,
): Promise<unknown> {
  return executeChangelogToolCore(createLogsetRuntime(env), authorization, name, rawInput);
}
