import {
  applyDueLinkSchedules as applyDueLinkSchedulesCore,
  cancelLinkSchedule as cancelLinkScheduleCore,
  listLinkHistory as listLinkHistoryCore,
  setLinkPaused as setLinkPausedCore,
  setLinkSchedule as setLinkScheduleCore,
  type LinkHistoryEntry,
  type ManagedLink,
  type ScheduleOutcome,
} from "@service-arito/li1-core/worker";
import { createLi1Runtime } from "./runtime";
import type { Bindings, Li1AuthorizationContext } from "../types";

export type { LinkHistoryEntry, ScheduleOutcome };

export function setLinkPaused(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; paused: boolean },
): Promise<ManagedLink> {
  return setLinkPausedCore(createLi1Runtime(env), authorization, input);
}

export function setLinkSchedule(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; destinationUrl: string; switchAt: number; revertAt: number | null },
): Promise<ManagedLink> {
  return setLinkScheduleCore(createLi1Runtime(env), authorization, input);
}

export function cancelLinkSchedule(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string },
): Promise<ManagedLink> {
  return cancelLinkScheduleCore(createLi1Runtime(env), authorization, input);
}

export function applyDueLinkSchedules(env: Bindings): Promise<Record<ScheduleOutcome, number>> {
  return applyDueLinkSchedulesCore(env.DB);
}

export function listLinkHistory(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string },
): Promise<{ entries: LinkHistoryEntry[]; hasMore: boolean }> {
  return listLinkHistoryCore(createLi1Runtime(env), authorization, input);
}
