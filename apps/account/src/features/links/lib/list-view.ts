import { LINK_SOURCES, type LinkSource } from "@service-arito/brand/contracts";
import type { WorkContext } from "@service-arito/brand";
import { managementPath } from "@service-arito/li1-core/browser";

export const LINK_SORTS = { created: "新しい順", updated: "更新が新しい順", memo: "メモ順", work: "作品順" } as const;
export type LinkSort = keyof typeof LINK_SORTS;

export type ListView = { sort: LinkSort; query: string; withoutWork: boolean; source: LinkSource | "all" };

const QUERY_MAX_LENGTH = 200;

function isSort(value: string): value is LinkSort {
  return Object.hasOwn(LINK_SORTS, value);
}

export function parseListView(search: string, context: WorkContext | null): ListView | null {
  const params = new URLSearchParams(search);
  for (const key of ["sort", "q", "nowork", "source"]) if (params.getAll(key).length > 1) return null;
  const sort = params.get("sort") ?? "created";
  const query = params.get("q") ?? "";
  const nowork = params.get("nowork");
  const source = params.get("source") ?? "all";
  if (source !== "all" && !LINK_SOURCES.some(s => s === source)) return null;
  if (!isSort(sort) || query.length > QUERY_MAX_LENGTH || (nowork !== null && nowork !== "1")) return null;
  if (nowork === "1" && context?.workId !== undefined) return null;
  return { sort, query, withoutWork: nowork === "1", source: source as ListView["source"] };
}

export function listPath(context: WorkContext, view: ListView): string {
  const [path, search = ""] = managementPath(context, "/app/links").split("?");
  const params = new URLSearchParams(search);
  if (view.source !== "all") params.set("source", view.source);
  if (view.withoutWork) params.set("nowork", "1");
  if (view.sort !== "created") params.set("sort", view.sort);
  if (view.query) params.set("q", view.query);
  const queryText = params.toString();
  return queryText ? `${path}?${queryText}` : path!;
}
