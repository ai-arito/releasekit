import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowSquareOut,
  ArrowsDownUp,
  Bug,
  CaretDown,
  Clock,
  Copy,
  Cpu,
  Devices,
  GlobeSimple,
  Lightning,
  MagnifyingGlass,
  Pulse,
  SidebarSimple,
  Sparkle,
  WarningCircle,
} from "@phosphor-icons/react";
import { useListKeyboardShortcuts, buttonClass, EmptyState, Skeleton, StatusDot, Tag, type StatusDotState } from "@service-arito/ui";
import {
  CRASH_CATEGORIES,
  CRASH_CATEGORY_LABELS,
  ENGINES,
  ENGINE_LABELS,
  ISSUE_STATUS_LABELS,
  formatReleaseVersion,
  selectDisplayRelease,
  type CrashCategory,
  type EngineId,
  type HourlyTrendPoint,
  type IssueSort,
  type IssueStatus,
  type IssueSummary,
  type ReleaseHealthSummary,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { Sparkline } from "./components/sparkline";
import { Button, PageFetchError } from "./components/ui";
import { IssueDetailView } from "./issue-detail-view";
import {
  bulkUpdateIssuesApi,
  fetchAiExport,
  fetchIssues,
  fetchReleaseHealth,
  peekIssues,
  peekReleaseHealth,
  type IssueListResponse,
} from "./lib/api";
import { formatRelativeTime } from "./lib/format";
import type { DomainProject } from "./lib/session";

const STATUS_TABS: readonly { value: IssueStatus | "all"; label: string }[] = [
  { value: "open", label: "未解決" },
  { value: "resolved", label: "解決済み" },
  { value: "ignored", label: "無視" },
  { value: "all", label: "すべて" },
];

const ISSUE_FILTER_KEYS = ["status", "engine", "env", "cat", "sort", "ver", "os", "gpu", "tag", "q"] as const;

function withStatus(data: IssueListResponse, ids: ReadonlySet<string>, next: IssueStatus, filter: IssueStatus | "all") {
  const counts = { ...data.counts };
  const items = data.items.flatMap(issue => {
    if (!ids.has(issue.id) || issue.status === next) return [issue];
    counts[issue.status] = Math.max(0, counts[issue.status] - 1);
    counts[next]++;
    if (filter !== "all" && filter !== next) return [];
    return [{ ...issue, status: next, regressedAt: next === "open" ? issue.regressedAt : null }];
  });
  return { ...data, counts, items };
}

function issueDotState(status: IssueStatus): StatusDotState {
  if (status === "open") return "danger";
  if (status === "resolved") return "ok";
  return "empty";
}

// An in-flight clipboard write survives navigation and cannot be cancelled.
let clipboardReady = Promise.resolve();

export function IssuesView({ project, developerMode = false }: { project: DomainProject; developerMode?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useToast();

  const statusParam = (searchParams.get("status") as IssueStatus | "all" | null) ?? "open";
  const status: IssueStatus | "all" = ["open", "resolved", "ignored", "all"].includes(statusParam) ? statusParam : "open";
  const engineParam = searchParams.get("engine") ?? "";
  const engine: EngineId | "" = (ENGINES as readonly string[]).includes(engineParam) ? (engineParam as EngineId) : "";
  const environment = searchParams.get("env") ?? "";
  const categoryParam = searchParams.get("cat") ?? "";
  const crashCategory: CrashCategory | "" = (CRASH_CATEGORIES as readonly string[]).includes(categoryParam)
    ? (categoryParam as CrashCategory)
    : "";
  const sortParam = searchParams.get("sort") ?? "last_seen";
  const sort: IssueSort = ["last_seen", "first_seen", "occurrences", "users"].includes(sortParam)
    ? (sortParam as IssueSort)
    : "last_seen";
  const version = searchParams.get("ver") ?? "";
  const os = searchParams.get("os") ?? "";
  const gpu = searchParams.get("gpu") ?? "";
  const tag = searchParams.get("tag") ?? "";
  const query = searchParams.get("q") ?? "";
  const selectedIssueParam = searchParams.get("issue") ?? "";

  const currentFilters = useMemo(() => ({
    status,
    engine,
    environment,
    crashCategory,
    version,
    os,
    gpu,
    tag,
    query,
    sort,
    limit: 50,
    offset: 0,
  }), [status, engine, environment, crashCategory, version, os, gpu, tag, query, sort]);

  const [draftQuery, setDraftQuery] = useState(query);
  const [draftVersion, setDraftVersion] = useState(version);
  const [draftOs, setDraftOs] = useState(os);
  const [draftGpu, setDraftGpu] = useState(gpu);
  const [draftTag, setDraftTag] = useState(tag);
  const [showAdvanced, setShowAdvanced] = useState(Boolean(version || os || gpu || tag));
  const [result, setResult] = useState(() => ({
    projectId: project.id, filters: currentFilters, data: peekIssues(project.id, currentFilters),
  }));
  const current = result.projectId === project.id && result.filters === currentFilters;
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ projectId: string; ids: Set<string>; status: IssueStatus } | null>(null);
  const original = current ? result.data : null;
  const saving = pending?.projectId === project.id;
  const data = saving && original ? withStatus(original, pending.ids, pending.status, status) : original;
  const selectedIds = original?.items.filter(issue => checked.has(issue.id)).map(issue => issue.id) ?? [];
  const canManage = project.permissions.includes("clip.manage");

  function clearSelection() {
    setChecked(new Set());
    anchor.current = null;
  }

  useLayoutEffect(clearSelection, [project.id, currentFilters]);
  useLayoutEffect(() => {
    const visible = new Set(original?.items.map(issue => issue.id));
    if (anchor.current && !visible.has(anchor.current)) anchor.current = null;
    setChecked(prev => [...prev].every(id => visible.has(id)) ? prev : new Set([...prev].filter(id => visible.has(id))));
  }, [original]);
  useLayoutEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = !saving && checked.size > 0 && checked.size !== original?.items.length;
  }, [checked, original, saving]);

  function toggleIssue(index: number, shift: boolean) {
    if (!original) return;
    const { items } = original;
    const issue = items[index];
    if (!issue) return;
    const start = shift ? items.findIndex(item => item.id === anchor.current) : -1;
    const range = start < 0 ? [issue] : items.slice(Math.min(index, start), Math.max(index, start) + 1);
    const next = new Set(checked);
    for (const item of range) {
      if (checked.has(issue.id)) next.delete(item.id);
      else next.add(item.id);
    }
    anchor.current = issue.id;
    setChecked(next);
  }

  function setData(data: IssueListResponse | null) {
    setResult({ projectId: project.id, filters: currentFilters, data });
  }
  const [releases, setReleases] = useState<ReleaseHealthSummary[]>(
    () => peekReleaseHealth(project.id, environment)?.releases ?? [],
  );
  const [knownReleaseEnvs, setKnownReleaseEnvs] = useState<string[]>([]);
  const [projectTrend, setProjectTrend] = useState<readonly HourlyTrendPoint[]>(
    () => peekReleaseHealth(project.id, environment)?.hourlyTrend ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !peekIssues(project.id, currentFilters));
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [isDesktopTriage, setIsDesktopTriage] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1120px)").matches : true,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1120px)");
    const sync = () => setIsDesktopTriage(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    setDraftQuery(query);
    setDraftVersion(version);
    setDraftOs(os);
    setDraftGpu(gpu);
    setDraftTag(tag);
    if (version || os || gpu || tag) setShowAdvanced(true);
  }, [query, version, os, gpu, tag]);

  useEffect(() => {
    const controller = new AbortController();
    const cachedRel = peekReleaseHealth(project.id, environment);
    if (cachedRel) {
      setReleases(cachedRel.releases);
      setProjectTrend(cachedRel.hourlyTrend ?? cachedRel.releases[0]?.hourlyTrend ?? []);
      if (!environment) {
        setKnownReleaseEnvs(
          [...new Set(cachedRel.releases.map((r) => r.environment).filter(Boolean))],
        );
      }
    }
    void fetchReleaseHealth(project.id, environment || undefined, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setReleases(res.releases);
          setProjectTrend(res.hourlyTrend ?? res.releases[0]?.hourlyTrend ?? []);
          if (!environment) {
            setKnownReleaseEnvs(
              [...new Set(res.releases.map((r) => r.environment).filter(Boolean))],
            );
          }
        }
      })
      .catch(() => {
      });
    return () => controller.abort();
  }, [project.id, environment, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const cached = attempt === 0 ? peekIssues(project.id, currentFilters) : null;
    setData(cached);
    setLoading(!cached);
    setError(null);
    void fetchIssues(project.id, currentFilters, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "エラー一覧を取得できませんでした。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [project.id, currentFilters, attempt]);

  function updateParam(patch: Record<string, string>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (!value || (key === "status" && value === "open") || (key === "sort" && value === "last_seen")) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    setSearchParams(next, { replace: true });
  }

  function selectTriageIssue(issueId: string | null) {
    updateParam({ issue: issueId ?? "" });
  }

  function handleTriageStatusChanged(changedId: string, nextStatus: IssueStatus) {
    if (!data) return;
    const updated = withStatus(data, new Set([changedId]), nextStatus, status);
    setData(updated);
    if (updated.items.length !== data.items.length) {
      const index = data.items.findIndex(item => item.id === changedId);
      selectTriageIssue(updated.items[index]?.id ?? updated.items.at(-1)?.id ?? null);
    }
  }

  const view = useRef({ projectId: project.id, filters: currentFilters, searchParams });
  useLayoutEffect(() => {
    view.current = { projectId: project.id, filters: currentFilters, searchParams };
  }, [project.id, currentFilters, searchParams]);

  async function applyStatus(next: IssueStatus) {
    if (!original || pending || !selectedIds.length) return;
    const ids = new Set(selectedIds);
    setPending({ projectId: project.id, ids, status: next });
    try {
      const { updatedIds } = await bulkUpdateIssuesApi(project.id, selectedIds, next);
      const updated = new Set(updatedIds);
      setResult(prev => prev.projectId === project.id && prev.data
        ? { ...prev, data: withStatus(prev.data, updated, next, prev.filters.status) }
        : prev);
      if (view.current.projectId !== project.id) return;
      if (view.current.filters === currentFilters) {
        clearSelection();
        if (view.current.searchParams === searchParams && updated.has(selectedIssueParam) && status !== "all" && status !== next) {
          selectTriageIssue(original.items.find(item => !updated.has(item.id))?.id ?? null);
        }
      }
      if (updated.size !== ids.size || view.current.filters !== currentFilters) setAttempt(n => n + 1);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "変更できませんでした", "danger");
    } finally {
      setPending(null);
    }
  }

  function handleTriageDeleted(deletedId: string) {
    if (!data) {
      selectTriageIssue(null);
      return;
    }
    const prevItem = data.items.find((entry) => entry.id === deletedId);
    const nextCounts = { ...data.counts };
    if (prevItem) {
      nextCounts[prevItem.status] = Math.max(0, nextCounts[prevItem.status] - 1);
    }
    const idx = data.items.findIndex((entry) => entry.id === deletedId);
    const remaining = data.items.filter((entry) => entry.id !== deletedId);
    const nextCandidate = remaining[idx] ?? remaining[idx - 1] ?? null;
    setData({ ...data, items: remaining, counts: nextCounts });
    selectTriageIssue(nextCandidate?.id ?? null);
  }

  function clearFilters() {
    const next = new URLSearchParams(searchParams);
    for (const key of ISSUE_FILTER_KEYS) next.delete(key);
    setSearchParams(next, { replace: true });
  }

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    updateParam({
      q: draftQuery.trim(),
      ver: draftVersion.trim(),
      os: draftOs.trim(),
      gpu: draftGpu.trim(),
      tag: draftTag.trim(),
    });
  }

  const copyCount = Math.min(data?.items.length ?? 0, 20);
  const copyTarget = JSON.stringify([project.id, currentFilters, selectedIds, data?.items.slice(0, copyCount).map(({ id }) => id)]);
  const pendingCopy = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pendingCopy.current?.abort(), [copyTarget]);

  async function copyForAi(issueIds?: readonly string[]) {
    const expected = issueIds ?? data?.items.slice(0, copyCount).map(item => item.id);
    if (!expected?.length || loading || error || pendingCopy.current) return;
    const controller = new AbortController();
    pendingCopy.current = controller;
    setExporting(true);
    try {
      const exported = await fetchAiExport(project.id, { ...currentFilters, limit: expected.length }, controller.signal, issueIds);
      if (controller.signal.aborted) return;
      if (exported.count !== expected.length || exported.issueIds.length !== expected.length ||
          exported.issueIds.some((id, index) => id !== expected[index])) {
        showToast("一覧が変わりました。更新後にもう一度コピーしてください。", "danger");
        setAttempt((n) => n + 1);
        return;
      }
      const write = clipboardReady.then(() => {
        if (!controller.signal.aborted) return navigator.clipboard.writeText(exported.markdown);
      });
      clipboardReady = write.catch(() => undefined);
      await write;
      if (controller.signal.aborted) return;
      showToast(`AI 相談用データ（${exported.count}件）をコピーしました`);
    } catch (err) {
      if (!controller.signal.aborted) {
        showToast(err instanceof Error ? err.message : "コピーできませんでした", "danger");
      }
    } finally {
      pendingCopy.current = null;
      setExporting(false);
    }
  }

  const counts = data?.counts ?? { open: 0, resolved: 0, ignored: 0 };
  const totalAll = counts.open + counts.resolved + counts.ignored;
  const activeAdvancedCount = [version, os, gpu, tag].filter(Boolean).length;
  const hasActiveFacetFilter = activeAdvancedCount > 0;
  const isTrueEmpty = Boolean(
    data && totalAll === 0 && !query && !engine && !environment && !crashCategory && !hasActiveFacetFilter,
  );
  const knownVersions = data?.versions ?? [];
  const knownOsList = data?.osList ?? [];
  const knownGpuList = data?.gpuList ?? [];
  const projectEngines = data?.engines ?? [...new Set((data?.items ?? []).map((item) => item.engine))];
  const projectEnvs = [...new Set([
    ...(data?.environments ?? (data?.items ?? []).map((item) => item.environment).filter(Boolean)),
    ...knownReleaseEnvs,
    ...(environment ? [environment] : []),
  ])];
  const projectCategories = data?.crashCategories ?? [...new Set((data?.items ?? []).map((item) => item.crashCategory))];
  const showEngineBadge = projectEngines.length >= 2;
  const showEngineFilter = showEngineBadge || Boolean(engine);
  const showEnvFilter = projectEnvs.length >= 2 || Boolean(environment);
  const showCategoryFilter = projectCategories.length >= 2
    || projectCategories.some((c) => c !== "managed_error")
    || Boolean(crashCategory);
  const latestRelease = selectDisplayRelease(releases, environment);
  const leavesList = saving && pending.ids.has(selectedIssueParam) && status !== "all" && status !== pending.status;
  const activeTriageId = isDesktopTriage && selectedIssueParam
    ? (leavesList ? data?.items[0]?.id : selectedIssueParam)
    : null;

  const searchRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const shortcuts = useListKeyboardShortcuts({
    items: data?.items ?? [],
    disabled: saving,
    onFocusSearch: isTrueEmpty ? undefined : () => searchRef.current?.focus(),
    onEscape: clearSelection,
    onOpen: index => {
      const issue = data?.items[index];
      if (!issue) return;
      if (isDesktopTriage) selectTriageIssue(activeTriageId === issue.id ? null : issue.id);
      else navigate(`/app/clip/projects/${project.id}/issues/${issue.id}`);
    },
  });

  function handleCheckboxKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      shortcuts.clearActive();
      clearSelection();
    }
  }

  return (
    <>
      {shortcuts.helpModal}
      <div className="clip-head clip-head--issues">
        <h1>エラー</h1>
        {!isTrueEmpty && (
          <div className="clip-head__actions">
            <Button
              variant="secondary"
              size="sm"
              busy={exporting}
              disabled={saving || !copyCount || loading || Boolean(error)}
              title="表示順に先頭20件までを AI チャット用にコピー"
              onClick={() => void copyForAi()}
            >
              <Copy size={15} aria-hidden="true" />
              <span className="clip-copy-label" data-max-label="AI コピー（先頭20件）">
                <span>AI コピー（{data && data.items.length > copyCount ? "先頭" : ""}{copyCount}件）</span>
              </span>
            </Button>
            <Link
              className={buttonClass({ variant: "primary", size: "sm" })}
              to={`/app/clip/projects/${project.id}/setup`}
              aria-label="AI 導入（ワンクリック）"
              title="AI でワンクリック導入"
            >
              <Sparkle size={15} aria-hidden="true" />
              AI 導入
            </Link>
          </div>
        )}
      </div>

      {latestRelease && (
        <section className="clip-release-bar" aria-label="最新リリースの稼働状況">
          <div className="clip-release-bar__lead">
            <Pulse size={16} aria-hidden="true" />
            <span className="clip-release-bar__label">最新リリース</span>
            <Tag className="clip-num">{formatReleaseVersion(latestRelease.version)}</Tag>
            {latestRelease.environment && <Tag tone="outline">{latestRelease.environment}</Tag>}
            {latestRelease.logsetUrl && latestRelease.logsetUrl.startsWith("https://logset.releasekit.example.com/") && (
              <a
                className="clip-release-bar__logset"
                href={latestRelease.logsetUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {latestRelease.logsetTitle || "更新履歴（logset）"}
                <ArrowSquareOut size={13} aria-hidden="true" />
                <span className="vh">（新しいタブで開く）</span>
              </a>
            )}
          </div>
          <dl className="clip-release-bar__stats">
            <div>
              <dt>正常稼働率</dt>
              <dd className="clip-num">{latestRelease.crashFreeRate.toFixed(1)}%</dd>
            </div>
            <div>
              <dt>セッション</dt>
              <dd className="clip-num">{latestRelease.sessionsTotal.toLocaleString("ja-JP")}</dd>
            </div>
            <div>
              <dt>クラッシュ</dt>
              <dd className="clip-num">{latestRelease.sessionsCrashed.toLocaleString("ja-JP")}</dd>
            </div>
            {latestRelease.sessionsAbnormal > 0 && (
              <div className="clip-release-bar__abnormal">
                <dt>異常終了</dt>
                <dd className="clip-num">
                  <StatusDot state="warn" size="sm" />
                  {latestRelease.sessionsAbnormal.toLocaleString("ja-JP")}
                </dd>
              </div>
            )}
            {projectTrend.length > 0 && (() => {
              const total24h = projectTrend.reduce((sum, pt) => sum + pt.occurrences, 0);
              return (
                <div className="clip-release-bar__trend">
                  <dt>24時間発生</dt>
                  <dd className="clip-release-bar__spark">
                    <Sparkline
                      points={projectTrend}
                      label={`直近24時間のエラー発生推移（合計 ${total24h.toLocaleString("ja-JP")} 件）`}
                    />
                    <span className="clip-num">{total24h.toLocaleString("ja-JP")}件</span>
                  </dd>
                </div>
              );
            })()}
          </dl>
        </section>
      )}

      {!isTrueEmpty && (
        <div className="clip-filters">
          <div className="seg" role="group" aria-label="ステータス">
            {STATUS_TABS.map((tab) => {
              const count = tab.value === "all" ? totalAll : counts[tab.value];
              return (
                <button
                  key={tab.value}
                  type="button"
                  className="seg__opt"
                  aria-pressed={status === tab.value}
                  onClick={() => updateParam({ status: tab.value })}
                >
                  {tab.label}
                  {data && <span className="seg__count">{count}</span>}
                </button>
              );
            })}
          </div>

          <form className="filter-bar clip-toolbar" role="search" aria-label="エラーの絞り込み" onSubmit={handleSearchSubmit}>
            <div className="inline-search clip-toolbar__search">
              <MagnifyingGlass size={16} aria-hidden="true" />
              <input
                ref={searchRef}
                type="search"
                aria-label="エラーを検索"
                placeholder="エラー・発生箇所を検索"
                value={draftQuery}
                onChange={(e) => setDraftQuery(e.target.value)}
              />
            </div>
            {showEngineFilter && (
              <div className="inline-select clip-toolbar__select">
                <Cpu size={16} className="inline-select__icon" aria-hidden="true" />
                <select
                  aria-label="エンジン"
                  value={engine}
                  onChange={(e) => updateParam({ engine: e.target.value })}
                >
                  <option value="">すべてのエンジン</option>
                  {ENGINES.map((engineId) => (
                    <option key={engineId} value={engineId}>{ENGINE_LABELS[engineId]}</option>
                  ))}
                </select>
                <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
              </div>
            )}
            {showEnvFilter && (
              <div className="inline-select clip-toolbar__select">
                <GlobeSimple size={16} className="inline-select__icon" aria-hidden="true" />
                <select
                  aria-label="環境"
                  value={environment}
                  onChange={(e) => updateParam({ env: e.target.value })}
                >
                  <option value="">すべての環境</option>
                  {projectEnvs.map((envName) => (
                    <option key={envName} value={envName}>{envName}</option>
                  ))}
                </select>
                <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
              </div>
            )}
            {showCategoryFilter && (
              <div className="inline-select clip-toolbar__select">
                <WarningCircle size={16} className="inline-select__icon" aria-hidden="true" />
                <select
                  aria-label="クラッシュ分類"
                  value={crashCategory}
                  onChange={(e) => updateParam({ cat: e.target.value })}
                >
                  <option value="">すべての分類</option>
                  {CRASH_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>{CRASH_CATEGORY_LABELS[cat]}</option>
                  ))}
                </select>
                <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
              </div>
            )}
            <div className="inline-select clip-toolbar__select">
              <ArrowsDownUp size={16} className="inline-select__icon" aria-hidden="true" />
              <select
                aria-label="並び順"
                value={sort}
                onChange={(e) => updateParam({ sort: e.target.value })}
              >
                <option value="last_seen">最新発生順</option>
                <option value="occurrences">発生回数順</option>
                <option value="users">影響端末順</option>
                <option value="first_seen">初回発生順</option>
              </select>
              <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={showAdvanced}
              aria-controls="clip-advanced-filters"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {activeAdvancedCount > 0 ? `詳細検索 (${activeAdvancedCount})` : "詳細検索"}
            </Button>
            {showAdvanced && (
              <div id="clip-advanced-filters" className="clip-advanced-filters">
                <input
                  type="text"
                  list="clip-filter-versions"
                  aria-label="バージョンで絞り込み"
                  placeholder="バージョン (例: 1.2.0)"
                  value={draftVersion}
                  onChange={(e) => setDraftVersion(e.target.value)}
                />
                <datalist id="clip-filter-versions">
                  {knownVersions.map((v) => <option key={v} value={v} />)}
                </datalist>
                <input
                  type="text"
                  list="clip-filter-os"
                  aria-label="OS で絞り込み"
                  placeholder="OS (例: Windows 11)"
                  value={draftOs}
                  onChange={(e) => setDraftOs(e.target.value)}
                />
                <datalist id="clip-filter-os">
                  {knownOsList.map((v) => <option key={v} value={v} />)}
                </datalist>
                <input
                  type="text"
                  list="clip-filter-gpu"
                  aria-label="GPU で絞り込み"
                  placeholder="GPU (例: RTX 4070)"
                  value={draftGpu}
                  onChange={(e) => setDraftGpu(e.target.value)}
                />
                <datalist id="clip-filter-gpu">
                  {knownGpuList.map((v) => <option key={v} value={v} />)}
                </datalist>
                <input
                  type="text"
                  aria-label="タグで絞り込み"
                  placeholder="タグ (例: key:value / 値)"
                  value={draftTag}
                  onChange={(e) => setDraftTag(e.target.value)}
                />
                <Button type="submit" variant="secondary" size="sm">適用</Button>
                {hasActiveFacetFilter && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => updateParam({ ver: "", os: "", gpu: "", tag: "" })}
                  >
                    詳細を解除
                  </Button>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}

      {data && data.items.length > 0 && (
        <label className="clip-select-all">
          <input ref={selectAll} type="checkbox" onKeyDown={handleCheckboxKey} disabled={saving} checked={!saving && checked.size === data.items.length}
            onChange={event => {
              anchor.current = null;
              setChecked(new Set(event.target.checked ? data.items.map(item => item.id) : []));
            }} />
          すべて選択
        </label>
      )}
      {selectedIds.length > 0 && !saving && (
        <div className="clip-bulk" role="group" aria-label="一括操作">
          <strong aria-live="polite">{selectedIds.length}件選択</strong>
          {canManage && (
            <>
              <Button size="sm" variant="secondary" onClick={() => void applyStatus("resolved")}>解決済み</Button>
              <Button size="sm" variant="secondary" onClick={() => void applyStatus("ignored")}>無視</Button>
              {(status !== "open" || data?.items.some(item => checked.has(item.id) && item.status !== "open")) && (
                <Button size="sm" variant="secondary" onClick={() => void applyStatus("open")}>未解決に戻す</Button>
              )}
            </>
          )}
          <Button size="sm" variant="secondary" busy={exporting} disabled={loading || Boolean(error)}
            onClick={() => void copyForAi(selectedIds)}>AI コピー</Button>
          <Button size="sm" variant="ghost" onClick={clearSelection}>解除</Button>
        </div>
      )}

      {(loading || !current) && !data ? (
        <div className="skel-stack" role="status" aria-busy="true">
          <span className="vh">エラー一覧を読み込んでいます</span>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} variant="row" />
          ))}
        </div>
      ) : data && data.items.length === 0 ? (
        isTrueEmpty ? (
          <div className="clip-card clip-empty-panel">
            <EmptyState
              title="まだエラーは届いていません。"
              icon={<Bug size={24} />}
              actions={
                <div className="clip-empty-cta">
                  <p className="clip-empty-note">ChatGPT / Claude / Gemini / コピーから ReleaseKit MCP で自動導入できます。</p>
                  <Link
                    className={buttonClass({ variant: "primary" })}
                    to={`/app/clip/projects/${project.id}/setup`}
                    aria-label="AI でワンクリック導入"
                    title="AI でワンクリック導入"
                  >
                    <Sparkle size={16} aria-hidden="true" />
                    AI でワンクリック導入
                  </Link>
                </div>
              }
            />
          </div>
        ) : (
          <div className="clip-empty">
            <p>条件に一致するエラーがありません。</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
            >
              絞り込みを解除
            </Button>
          </div>
        )
      ) : data ? (
        <div className={`clip-triage-layout${saving ? " is-optimistic" : ""}${activeTriageId ? " clip-triage-layout--open" : ""}`}>
          <ul ref={shortcuts.listRef} className="clip-table clip-issue-table" aria-label="エラー一覧">
            {data.items.map((issue: IssueSummary, index) => {
              const countText = issue.occurrenceCount.toLocaleString("ja-JP");
              const usersText = issue.affectedUsersCount.toLocaleString("ja-JP");
              const lastSeenText = formatRelativeTime(issue.lastSeenAt);
              const isSelected = activeTriageId === issue.id;
              return (
                <li
                  tabIndex={-1}
                  key={issue.id}
                  className={`clip-table__row clip-issue-row${isSelected ? " is-selected" : ""}`}
                >
                  <span className="clip-issue-status">
                    <input type="checkbox" onKeyDown={handleCheckboxKey} aria-label={`${issue.plainTitle || issue.title}を選択`}
                      checked={!saving && checked.has(issue.id)} disabled={saving}
                      onChange={event => toggleIssue(index, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)} />
                    <StatusDot state={issueDotState(issue.status)} label={ISSUE_STATUS_LABELS[issue.status]} />
                  </span>
                  <div className="clip-table__main clip-table__main--stack">
                    <Link to={`/app/clip/projects/${project.id}/issues/${issue.id}`}>
                      {issue.plainTitle || issue.title}
                    </Link>
                    <div className="clip-table__meta">
                      {issue.status === "open" && issue.regressedAt !== null && <Tag tone="danger">再発</Tag>}
                      {showEngineBadge && <Tag className="clip-issue-engine-badge">{ENGINE_LABELS[issue.engine]}</Tag>}
                      {(issue.crashCategory !== "managed_error" || Boolean(crashCategory)) && (
                        <Tag tone="outline">{CRASH_CATEGORY_LABELS[issue.crashCategory]}</Tag>
                      )}
                      {showEnvFilter && issue.environment && <Tag tone="outline">{issue.environment}</Tag>}
                      {issue.aiSummarySource === "ai" && <Tag>AI 要約</Tag>}
                      {issue.culprit && <span className="clip-table__sub">{issue.culprit}</span>}
                      {developerMode && issue.title && issue.title !== issue.plainTitle && (
                        <code className="clip-table__tech">{issue.title}</code>
                      )}
                      {issue.latestVersion && <span className="clip-num">{formatReleaseVersion(issue.latestVersion)}</span>}
                    </div>
                  </div>
                  <div className="clip-issue-stats">
                    <span className="stat-chip" title={`発生回数 ${countText}回`}>
                      <span className="stat-chip__icon" aria-hidden="true"><Lightning size={13} /></span>
                      <span className="stat-chip__val num" aria-hidden="true">{countText}</span>
                      <span className="vh">発生回数 {countText}回</span>
                    </span>
                    <span className="stat-chip" title={`影響端末 ${usersText}台`}>
                      <span className="stat-chip__icon" aria-hidden="true"><Devices size={13} /></span>
                      <span className="stat-chip__val num" aria-hidden="true">{usersText}</span>
                      <span className="vh">影響端末 {usersText}台</span>
                    </span>
                    <span className="stat-chip clip-stat-time" title={`最終発生 ${lastSeenText}`}>
                      <span className="stat-chip__icon" aria-hidden="true"><Clock size={13} /></span>
                      <span className="stat-chip__val" aria-hidden="true">{lastSeenText}</span>
                      <span className="vh">最終発生 {lastSeenText}</span>
                    </span>
                    {isDesktopTriage && (
                      <button
                        type="button"
                        className={`icon-btn clip-triage-toggle${isSelected ? " is-active" : ""}`}
                        aria-pressed={isSelected}
                        aria-label={`${issue.plainTitle || issue.title}を詳細ペインで表示`}
                        title="右ペインで詳細を表示"
                        onClick={() => selectTriageIssue(isSelected ? null : issue.id)}
                      >
                        <SidebarSimple size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {activeTriageId && (
            <aside className="clip-triage-pane" aria-label="エラー詳細ペイン">
              <IssueDetailView
                project={project}
                developerMode={developerMode}
                issueIdProp={activeTriageId}
                listStatus={data.items.find(item => item.id === activeTriageId)?.status}
                bulkSaving={saving}
                embedded
                onStatusChanged={handleTriageStatusChanged}
                onDeleted={handleTriageDeleted}
                onClose={() => selectTriageIssue(null)}
              />
            </aside>
          )}
        </div>
      ) : null}
    </>
  );
}
