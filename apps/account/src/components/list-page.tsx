import { cachedData } from "../lib/api-cache";
import { useAccount } from "../context/account-context";
import { useCallback, useEffect, useState } from "react";
import { PAGE_SIZE, type ListPage } from "../../shared/list-page";
import { api, errorMessage } from "../lib/api";
import { PageControls } from "@service-arito/ui";

export function useListPage<T>(path: string | null) {
  const { snapshot } = useAccount();
  const [cursor, setCursor] = useState({ path, offset: 0 });
  if (cursor.path !== path) setCursor({ path, offset: 0 });
  const offset = cursor.path === path ? cursor.offset : 0;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ path: string | null; url: string; page: ListPage<T> | null; error: string | null } | null>(null);
  const url = path && `${path}?offset=${offset}`;
  const reload = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!url) { setResult(null); return; }
    const controller = new AbortController();
    const { signal } = controller;
    void api<ListPage<T>>(url, { signal }).then(page => {
      if (signal.aborted) return;
      if (offset && offset >= page.total) {
        setCursor({ path, offset: Math.max(0, Math.ceil(page.total / PAGE_SIZE) - 1) * PAGE_SIZE });
        return;
      }
      setResult({ path, url, page, error: null });
    }).catch(error => {
      if (!signal.aborted) setResult({ path, url, page: null, error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [path, url, offset, revision, snapshot.circles]);
  const current = result?.url === url ? result : null;
  const page = current ? current.page : url ? cachedData<ListPage<T>>(url) : null;
  const total = page?.total ?? (result?.path === path ? result.page?.total ?? 0 : 0);
  return {
    items: path ? page?.items ?? null : [],
    error: current?.error ?? null,
    total, reload,
    controls: <PageControls pageSize={PAGE_SIZE} offset={offset} total={total} onChange={next => setCursor({ path, offset: next })} />,
  };
}
