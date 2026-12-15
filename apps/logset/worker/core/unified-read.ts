import {
  readWorkSummary as readWorkSummaryCore,
  searchWorkEntries as searchWorkEntriesCore,
} from "@service-arito/logset-core/worker";
import type {
  ServiceSearchRequest,
  ServiceSearchResponse,
  ServiceSummaryRequest,
  ServiceSummaryResponse,
} from "@service-arito/brand/contracts";
import type { Bindings } from "../types";

export function readWorkSummary(
  env: Bindings,
  input: ServiceSummaryRequest<"logset">,
): Promise<ServiceSummaryResponse<"logset">> {
  return readWorkSummaryCore(env.DB, input);
}

export function searchWorkEntries(
  env: Bindings,
  input: ServiceSearchRequest<"logset">,
): Promise<ServiceSearchResponse> {
  return searchWorkEntriesCore(env.DB, input);
}
