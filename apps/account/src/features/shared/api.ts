import type { SavedWorkContext, WorkContextSnapshot } from "@service-arito/brand/contracts";
import { workRevision } from "../../lib/api-cache";
import { api, ApiClientError, jsonBody, trackedFetch } from "../../lib/api";

type Service = "banner" | "li1" | "clip";

export function featureUrl(service: Service, path: string) {
  return "/api/v1/" + service + path;
}

export function featureRequest(service: Service, path: string, init?: RequestInit) {
  return trackedFetch("/" + service + path, init);
}

export function requestError(payload: unknown) {
  const { error } = payload as { error?: {
    code?: unknown;
    message?: unknown;
    requestId?: unknown;
    details?: Record<string, unknown>;
  } };
  return {
    code: typeof error?.code === "string" ? error.code : "REQUEST_FAILED",
    message: typeof error?.message === "string" ? error.message : "処理を完了できませんでした。",
    requestId: typeof error?.requestId === "string" ? error.requestId : null,
    details: error?.details,
  };
}

export async function saveWorkContext(context: NonNullable<SavedWorkContext>) {
  const path = "/account/work-context";
  const save = (expectedRevision: number) =>
    api<WorkContextSnapshot>(path, { method: "PUT", ...jsonBody({ context, expectedRevision }) });
  try {
    await save(workRevision());
  } catch (error) {
    if (!(error instanceof ApiClientError && error.status === 409 && error.code === "CONTEXT_CONFLICT")) throw error;
    const latest = await api<WorkContextSnapshot>(path);
    await save(latest.revision);
  }
}
