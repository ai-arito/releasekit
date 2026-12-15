import { WorkerEntrypoint } from "cloudflare:workers";
import type { Bindings } from "../types";

export class AccountHubInternalApi extends WorkerEntrypoint<Bindings> {
  override async fetch(request: Request): Promise<Response> {
    const { handleAccountHubInternalRequest } = await import("./account-hub-handler");
    return handleAccountHubInternalRequest(this.env, request);
  }
}
