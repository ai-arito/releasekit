import {
  readBannerWorkSummary,
  searchBannerItems,
} from "@service-arito/banner-core/worker";
import type {
  ServiceSearchRequest,
  ServiceSearchResponse,
  ServiceSummaryRequest,
  ServiceSummaryResponse,
} from "@service-arito/brand/contracts";
import type { Bindings } from "../types";

export function workSummary(
  env: Bindings,
  input: ServiceSummaryRequest<"banner">,
): Promise<ServiceSummaryResponse<"banner">> {
  return readBannerWorkSummary(env.DB, input);
}

export function searchBanners(
  env: Bindings,
  input: ServiceSearchRequest<"banner">,
): Promise<ServiceSearchResponse> {
  return searchBannerItems(env.DB, input);
}
