import type { IssuedServiceLink, LinkSourceBackfillRequest, LinkSourceBackfillResponse, ServiceLinkIssueRequest } from "@service-arito/brand/contracts";
import {
  backfillLinkSources as backfillLinkSourcesCore,
  issueServiceLink as issueServiceLinkCore,
} from "@service-arito/li1-core/worker";
import { createLi1Runtime } from "./runtime";
import type { Bindings } from "../types";

export function issueServiceLink(env: Bindings, input: ServiceLinkIssueRequest): Promise<IssuedServiceLink> {
  return issueServiceLinkCore(createLi1Runtime(env), input);
}

export function backfillLinkSources(env: Bindings, input: LinkSourceBackfillRequest): Promise<LinkSourceBackfillResponse> {
  return backfillLinkSourcesCore(env.DB, input);
}
