import {
  assistLinkSearch as assistLinkSearchCore,
  CLEF_MODEL,
  lexicalCandidates,
  linkAssistEnabled as linkAssistEnabledCore,
  type AssistResult,
} from "@service-arito/li1-core/worker";
import { createLi1Runtime } from "./runtime";
import type { Bindings, Li1AuthorizationContext } from "../types";

export { CLEF_MODEL, lexicalCandidates, type AssistResult };

export function linkAssistEnabled(env: Bindings): boolean {
  return linkAssistEnabledCore(createLi1Runtime(env));
}

export function assistLinkSearch(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { circleId: string; workId?: string; query: string },
): Promise<AssistResult> {
  return assistLinkSearchCore(createLi1Runtime(env), authorization, input);
}
