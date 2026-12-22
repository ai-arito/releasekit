import { loadCached } from "../../../lib/api-cache";
import type { WorkContext } from "@service-arito/brand";
import { api } from "./api";
import type { ListView } from "./list-view";
import type { CirclePage, Session } from "./types";

export const PAGE_SIZE = 100;

export async function loadCirclePage(context: WorkContext | null, view: ListView, offset: number, signal?: AbortSignal): Promise<CirclePage> {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("ページ番号を確認してください。");
  if (!context) {
    const session = await api<Session>("/session", { signal });
    return { session, circleId: null, workId: null, withoutWork: false, links: [], hasNext: false, total: 0, aiSearch: false };
  }
  const path = dashboardPath(context, view, offset);
  return loadCached("/li1" + path, () => api<CirclePage>(path), signal);
}

export function dashboardPath(context: WorkContext, view: ListView, offset: number) {
  const params = new URLSearchParams({ offset: String(offset) });
  if (context.circleId !== undefined) params.set("circle", context.circleId);
  if (context.workId !== undefined) params.set("work", context.workId);
  if (view.source !== "all") params.set("source", view.source);
  if (view.withoutWork) params.set("nowork", "1");
  if (view.sort !== "created") params.set("sort", view.sort);
  if (view.query) params.set("q", view.query);
  return `/dashboard?${params}`;
}
