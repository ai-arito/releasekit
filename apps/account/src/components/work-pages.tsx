import { Button, Input } from "@service-arito/ui";
import { useState, type ReactNode } from "react";

export const WORK_PAGE_SIZE = 100;

export function WorkPages<T extends { name: string }>({ works, children }: {
  works: readonly T[];
  children: (page: readonly T[]) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  if (works.length <= WORK_PAGE_SIZE) return children(works);

  const needle = query.trim().toLowerCase();
  const matches = needle ? works.filter(work => work.name.toLowerCase().includes(needle)) : works;
  const last = Math.max(0, Math.ceil(matches.length / WORK_PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const start = current * WORK_PAGE_SIZE;
  return <>
    <Input type="search" aria-label="作品名で検索" placeholder="作品名で検索"
      onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
      value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} />
    <div>
      <Button type="button" variant="ghost" size="sm" disabled={!current} onClick={() => setPage(current - 1)}>前の作品</Button>
      <span role="status">{matches.length ? `${start + 1}〜${Math.min(start + WORK_PAGE_SIZE, matches.length)} / ${matches.length}件` : "該当する作品なし"}</span>
      <Button type="button" variant="ghost" size="sm" disabled={current === last} onClick={() => setPage(current + 1)}>次の作品</Button>
    </div>
    {children(matches.slice(start, start + WORK_PAGE_SIZE))}
  </>;
}
