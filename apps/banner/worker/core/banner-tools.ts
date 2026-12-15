import {
  BANNER_TOOL_INPUT_SCHEMAS,
  executeBannerTool as coreExecuteBannerTool,
  type BannerToolName,
} from "@service-arito/banner-core/worker";
import type { BannerAuthorizationContext, Bindings } from "../types";
import { createBannerWorkerRuntime } from "./runtime";

export { BANNER_TOOL_INPUT_SCHEMAS };

export function executeBannerTool(
  env: Bindings,
  authorization: BannerAuthorizationContext,
  name: BannerToolName,
  rawInput: unknown,
): Promise<unknown> {
  return coreExecuteBannerTool(createBannerWorkerRuntime(env), authorization, name, rawInput);
}
