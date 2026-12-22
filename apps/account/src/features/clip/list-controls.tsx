import { InlineSelect } from "../shared/ui";
import { useMediaQuery } from "../shared/hooks";
import { type ReactNode, type Ref } from "react";
import { useSearchParams } from "react-router-dom";
import { GlobeSimple, MagnifyingGlass, type Icon } from "@phosphor-icons/react";
import { EmptyState, Skeleton, StatusDot } from "@service-arito/ui";
import { ISSUE_STATUS_LABELS, type IssueStatus } from "@service-arito/clip-core/browser";
import { Button } from "./components/ui";

const statuses = ["open", "resolved", "ignored", "all"] as const;
type FilterStatus = typeof statuses[number];
type Patch = Record<string, string>;

export function useListFilters(keys: readonly string[], clearDetail?: string) {
  const [searchParams, setSearchParams] = useSearchParams();
  const status = statuses.find(value => value === searchParams.get("status")) ?? "open";
  const environment = searchParams.get("env") ?? "";
  const query = searchParams.get("q") ?? "";

  function updateParam(patch: Patch) {
    const next = new URLSearchParams(searchParams);
    if (clearDetail) next.delete(clearDetail);
    for (const [key, value] of Object.entries(patch)) {
      if (!value || (key === "status" && value === "open") || (key === "sort" && value === "last_seen")) next.delete(key);
      else next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  }

  const clearFilters = () => updateParam(Object.fromEntries(keys.map(key => [key, ""])));
  return { status, environment, query, searchParams, updateParam, clearFilters };
}

export function refreshList<T>(
  fetch: (signal: AbortSignal) => Promise<T>,
  accept: (data: T) => void,
  setError: (message: string | null) => void,
  label: string,
  setLoading?: (loading: boolean) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  setError(null);
  void fetch(signal)
    .then(data => { if (!signal.aborted) accept(data); })
    .catch(error => {
      if (!signal.aborted) setError(error instanceof Error ? error.message : label + "一覧を取得できませんでした。");
    })
    .finally(() => { if (!signal.aborted) setLoading?.(false); });
  return () => controller.abort();
}

export function useDesktopTriage() {
  return useMediaQuery("(min-width: 1120px)");
}

export function ListStatus({ status }: { status: IssueStatus }) {
  const state = status === "open" ? "danger" : status === "resolved" ? "ok" : "empty";
  return <StatusDot state={state} label={ISSUE_STATUS_LABELS[status]} />;
}

type ToolbarProps = {
  label: string;
  status: FilterStatus;
  counts?: Record<IssueStatus, number>;
  updateParam: (patch: Patch) => void;
  searchRef: Ref<HTMLInputElement>;
  placeholder: string;
  draft: Patch;
  onSearch: (query: string) => void;
  children: ReactNode;
};

export function reportCount(counts: ToolbarProps["counts"]) {
  return counts ? counts.open + counts.resolved + counts.ignored : 0;
}

export function environmentFilter(options: readonly string[], value: string, update: ToolbarProps["updateParam"]) {
  if (options.length < 2 && !value) return null;
  return <FilterSelect icon={GlobeSimple} label="環境" all="すべての環境" value={value}
    onChange={env => update({ env })} options={options.map(env => [env, env] as const)} />;
}

export function ListToolbar({ label, status, counts, updateParam, searchRef, placeholder, draft, onSearch, children }: ToolbarProps) {
  const total = reportCount(counts);
  return (
    <div className="clip-filters">
      <div className="seg" role="group" aria-label="ステータス">
        {statuses.map(value => (
          <button key={value} type="button" className="seg__opt" aria-pressed={status === value}
            onClick={() => updateParam({ status: value })}>
            {value === "all" ? "すべて" : ISSUE_STATUS_LABELS[value]}
            {counts && <span className="seg__count">{value === "all" ? total : counts[value]}</span>}
          </button>
        ))}
      </div>
      <form className="filter-bar clip-toolbar" role="search" aria-label={label + "の絞り込み"}
        onSubmit={event => {
          event.preventDefault();
          updateParam(Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()])));
        }}>
        <div className="inline-search clip-toolbar__search">
          <MagnifyingGlass size={16} aria-hidden="true" />
          <input ref={searchRef} type="search" aria-label={label + "を検索"} placeholder={placeholder}
            value={draft.q} onChange={event => onSearch(event.target.value)} />
        </div>
        {children}
      </form>
    </div>
  );
}

type SelectProps = {
  icon: Icon;
  label: string;
  value: string;
  onChange: (value: string) => void;
  all?: string;
  options: ReadonlyArray<readonly [string, string]>;
};

export function FilterSelect({ icon: Icon, label, value, onChange, all, options }: SelectProps) {
  return (
    <InlineSelect className="inline-select clip-toolbar__select" icon={Icon} iconSize={16}
      label={label} value={value} onChange={event => onChange(event.target.value)}>
      {all && <option value="">{all}</option>}
      {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </InlineSelect>
  );
}

export function ListSkeleton({ label }: { label: string }) {
  return (
    <div className="skel-stack" role="status" aria-busy="true">
      <span className="vh">{label}一覧を読み込んでいます</span>
      {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} variant="row" />)}
    </div>
  );
}

export function EmptyReports({ label, icon: Icon, filtered, clear, children }: {
  label: string;
  icon: Icon;
  filtered: boolean;
  clear: () => void;
  children: ReactNode;
}) {
  if (!filtered) return (
    <div className="clip-card clip-empty-panel">
      <EmptyState title={`まだ${label}は届いていません。`} icon={<Icon size={24} />} actions={children} />
    </div>
  );
  return (
    <div className="clip-empty">
      <p>条件に一致する{label}がありません。</p>
      <Button variant="ghost" size="sm" onClick={clear}>絞り込みを解除</Button>
    </div>
  );
}

export function StatChip({ icon: Icon, size = 13, label, text, unit }: {
  icon: Icon; size?: number; label: string; text: string; unit?: string;
}) {
  const title = `${label} ${text}${unit ?? ""}`;
  return (
    <span className={unit ? "stat-chip" : "stat-chip clip-stat-time"} title={title}>
      <span className="stat-chip__icon" aria-hidden="true"><Icon size={size} /></span>
      <span className={unit ? "stat-chip__val num" : "stat-chip__val"} aria-hidden="true">{text}</span>
      <span className="vh">{title}</span>
    </span>
  );
}
