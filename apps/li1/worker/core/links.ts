import type { LinkSource } from "@service-arito/brand/contracts";
import {
  applyCircleLifecycle as applyCircleLifecycleCore,
  assertWorkScopeForExisting,
  auditLink as auditLinkCore,
  auditableUrl,
  circleWithPermission,
  createLink as createLinkCore,
  deleteLink as deleteLinkCore,
  detachDeletedWork as detachDeletedWorkCore,
  existingLink as existingLinkCore,
  exportLinksCsv as exportLinksCsvCore,
  LINK_PAGE_SIZE,
  LINK_SORTS,
  listLinks as listLinksCore,
  listLinksByIds as listLinksByIdsCore,
  managedLink,
  normalizeDestinationUrl,
  normalizeMemo,
  operationKey,
  SEARCH_QUERY_MAX_LENGTH,
  updateLink as updateLinkCore,
  updateLinkMemo as updateLinkMemoCore,
  updateLinkWork as updateLinkWorkCore,
  type LinkPage,
  type LinkRow,
  type LinkSchedule,
  type LinkSort,
  type ManagedLink,
} from "@service-arito/li1-core/worker";
import { createLi1Runtime } from "./runtime";
import type { Bindings, Li1AuthorizationContext } from "../types";

export {
  assertWorkScopeForExisting,
  auditableUrl,
  circleWithPermission,
  LINK_PAGE_SIZE,
  LINK_SORTS,
  managedLink,
  normalizeDestinationUrl,
  normalizeMemo,
  operationKey,
  SEARCH_QUERY_MAX_LENGTH,
  type LinkPage,
  type LinkRow,
  type LinkSchedule,
  type LinkSort,
  type ManagedLink,
};

export function listLinks(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { offset?: number; circleId?: string; workId?: string; withoutWork?: boolean; query?: string; sort?: LinkSort; source?: LinkSource } = {},
): Promise<LinkPage> {
  return listLinksCore(createLi1Runtime(env), authorization, input);
}

export function createLink(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { circleId: string; destinationUrl: string; forwardQuery?: boolean; workId?: string | null; memo?: string },
): Promise<ManagedLink> {
  return createLinkCore(createLi1Runtime(env), authorization, input);
}

export function existingLink(env: Bindings, linkId: string): Promise<LinkRow> {
  return existingLinkCore(env.DB, linkId);
}

export function updateLink(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; destinationUrl?: string; forwardQuery?: boolean; memo?: string; workId?: string | null },
): Promise<ManagedLink & { previousDestinationUrl: string }> {
  return updateLinkCore(createLi1Runtime(env), authorization, input);
}

export function updateLinkMemo(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; memo: string },
): Promise<ManagedLink> {
  return updateLinkMemoCore(createLi1Runtime(env), authorization, input);
}

export function updateLinkWork(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; workId: string | null },
): Promise<ManagedLink> {
  return updateLinkWorkCore(createLi1Runtime(env), authorization, input);
}

export function deleteLink(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  input: { linkId: string },
): Promise<{ deleted: true; id: string; code: string }> {
  return deleteLinkCore(createLi1Runtime(env), authorization, input);
}

export function auditLink(
  env: Bindings,
  actorUserId: string,
  link: { id: string; circle_id: string },
  action: string,
  destination: { before?: string; after?: string } = {},
  values: { before?: string; after?: string } = {},
): D1PreparedStatement {
  return auditLinkCore(env.DB, actorUserId, link, action, destination, values);
}

export function applyCircleLifecycle(
  env: Bindings,
  input: { circleId: string; event: "deletion_requested" | "deleted" },
): Promise<{ circleId: string; event: "deletion_requested" | "deleted" }> {
  return applyCircleLifecycleCore(createLi1Runtime(env), input);
}

export function detachDeletedWork(env: Bindings, input: { circleId: string; workId: string }): Promise<void> {
  return detachDeletedWorkCore(env.DB, input);
}

export function listLinksByIds(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  circleId: string,
  ids: string[],
): Promise<ManagedLink[]> {
  return listLinksByIdsCore(createLi1Runtime(env), authorization, circleId, ids);
}

export function exportLinksCsv(
  env: Bindings,
  authorization: Li1AuthorizationContext,
  circleId: string,
): Promise<string> {
  return exportLinksCsvCore(createLi1Runtime(env), authorization, circleId);
}
