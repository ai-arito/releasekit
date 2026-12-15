import type {
  ServiceLinkListRequest,
  ServiceLinkListResponse,
  ServiceSearchRequest,
  ServiceSearchResponse,
  ServiceSummaryRequest,
  ServiceSummaryResponse,
} from "@service-arito/brand/contracts";
import {
  listServiceLinks as listServiceLinksCore,
  readLinkSummary as readLinkSummaryCore,
  searchLinks as searchLinksCore,
} from "@service-arito/li1-core/worker";
import type { Bindings } from "../types";

export function readLinkSummary(env: Bindings, input: ServiceSummaryRequest<"li1">): Promise<ServiceSummaryResponse<"li1">> {
  return readLinkSummaryCore(env.DB, input);
}

export function searchLinks(env: Bindings, input: ServiceSearchRequest<"li1">): Promise<ServiceSearchResponse> {
  return searchLinksCore(env.DB, input);
}

export function listServiceLinks(env: Bindings, input: ServiceLinkListRequest): Promise<ServiceLinkListResponse> {
  return listServiceLinksCore(env.DB, env.SHORT_ORIGIN, input);
}
