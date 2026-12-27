import { useRowSelection } from "../shared/selection";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowSquareOut,
  ArrowsDownUp,
  Bug,
  CaretDown,
  CaretUp,
  Clock,
  Copy,
  Cpu,
  Devices,
  Lightning,
  Pulse,
  SidebarSimple,
  Sparkle,
  WarningCircle,
} from "@phosphor-icons/react";
import { Modal, useListKeyboardShortcuts, buttonClass, StatusDot, Tag } from "@service-arito/ui";
import {
  CRASH_CATEGORIES,
  CRASH_CATEGORY_LABELS,
  ENGINES,
  ENGINE_LABELS,
  formatReleaseVersion,
  selectDisplayRelease,
  type IssueSort,
  type IssueStatus,
  type IssueSummary,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { Sparkline } from "./components/sparkline";
import { Button, PageFetchError } from "./components/ui";
import { IssueDetailView } from "./issue-detail-view";
import {
  bulkUpdateIssuesApi,
  mergeIssuesApi,
  fetchAiExport,
  fetchIssues,
  fetchReleaseHealth,
  peekIssues,
  peekReleaseHealth,
  type IssueListResponse,
} from "./lib/api";
import { formatRelativeTime } from "./lib/format";
import { environmentFilter, reportCount, FilterSelect, ListSkeleton, ListStatus, ListToolbar, EmptyReports, StatChip, refreshList, useDesktopTriage, useListFilters } from "./list-controls";
import type { DomainProject } from "./lib/session";

const ISSUE_FILTER_KEYS = ["status", "engine", "env", "cat", "sort", "ver", "os", "gpu", "tag", "q"] as const;

const SORT_OPTIONS: readonly [IssueSort, string][] = [
  ["last_seen", "最新発生順"],
  ["occurrences", "発生回数順"],
  ["users", "影響端末順"],
  ["first_seen", "初回発生順"],
];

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

// An in-flight clipboard write survives navigation and cannot be cancelled.
let clipboardReady = Promise.resolve();

export function IssuesView({ project, developerMode = false }: { project: DomainProject; developerMode?: boolean }) {
  const { status, environment, query, searchParams, updateParam, clearFilters } = useListFilters(ISSUE_FILTER_KEYS);
  const { showToast } = useToast();

  const engine = ENGINES.find(id => id === searchParams.get("engine")) ?? "";
  const crashCategory = CRASH_CATEGORIES.find(id => id === searchParams.get("cat")) ?? "";
  const sort = SORT_OPTIONS.find(([id]) => id === searchParams.get("sort"))?.[0] ?? "last_seen";
  const version = searchParams.get("ver") ?? "";
  const os = searchParams.get("os") ?? "";
  const gpu = searchParams.get("gpu") ?? "";
  const tag = searchParams.get("tag") ?? "";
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
  } as const), [status, engine, environment, crashCategory, version, os, gpu, tag, query, sort]);

  const [draft, setDraft] = useState({ q: query, ver: version, os, gpu, tag });
  function edit(key: keyof typeof draft, value: string) {
    setDraft(prev => ({ ...prev, [key]: value }));
  }
  const [showAdvanced, setShowAdvanced] = useState(Boolean(version || os || gpu || tag));
  const [result, setResult] = useState(() => ({
    projectId: project.id, filters: currentFilters, data: peekIssues(project.id, currentFilters),
  }));
  const current = result.projectId === project.id && result.filters === currentFilters;
  const [pending, setPending] = useState<{ projectId: string; ids: Set<string>; status: IssueStatus } | null>(null);
  const original = current ? result.data : null;
  const saving = pending?.projectId === project.id;
  const data = saving && original ? withStatus(original, pending.ids, pending.status, status) : original;
  const { checked, clear, allCheckbox, toggle: toggleIssue } = useRowSelection(original?.items ?? [], { pruneMissing: true });
  const selected = original?.items.filter(issue => checked.has(issue.id)) ?? [];
  const selectedIds = selected.map(issue => issue.id);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const canManage = project.permissions.includes("clip.manage");

  function clearSelection() {
    setMergeTarget(null);
    clear();
  }

  useLayoutEffect(clearSelection, [project.id, currentFilters]);
  function setData(data: IssueListResponse | null) {
    setResult({ projectId: project.id, filters: currentFilters, data });
  }
  const [comparing, setComparing] = useState(false);
  const [knownReleaseEnvs, setKnownReleaseEnvs] = useState<string[]>([]);
  const [releaseResult, setReleaseResult] = useState(() => ({
    projectId: project.id, environment, health: peekReleaseHealth(project.id, environment),
  }));
  const health = releaseResult.projectId === project.id && releaseResult.environment === environment
    ? releaseResult.health : peekReleaseHealth(project.id, environment);
  const releases = health?.releases ?? [];
  const projectTrend = health?.hourlyTrend ?? releases[0]?.hourlyTrend ?? [];
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !peekIssues(project.id, currentFilters));
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const isDesktopTriage = useDesktopTriage();

  useEffect(() => {
    setDraft({ q: query, ver: version, os, gpu, tag });
    if (version || os || gpu || tag) setShowAdvanced(true);
  }, [query, version, os, gpu, tag]);

  useEffect(() => {
    const controller = new AbortController();
    const cachedRel = peekReleaseHealth(project.id, environment);
    function apply(health: NonNullable<typeof cachedRel>) {
      if (controller.signal.aborted) return;
      setReleaseResult({ projectId: project.id, environment, health });
      if (!environment) setKnownReleaseEnvs([...new Set(health.releases.map(r => r.environment).filter(Boolean))]);
    }
    if (cachedRel) apply(cachedRel);
    void fetchReleaseHealth(project.id, environment || undefined, controller.signal).then(apply).catch(() => {});
    return () => controller.abort();
  }, [project.id, environment, attempt]);

  useEffect(() => {
    const cached = attempt === 0 ? peekIssues(project.id, currentFilters) : null;
    setData(cached);
    setLoading(!cached);
    return refreshList(signal => fetchIssues(project.id, currentFilters, signal), setData, setError, "エラー", setLoading);
  }, [project.id, currentFilters, attempt]);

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

  function handleMerged(id: string) {
    if (view.current.projectId !== project.id) return;
    clearSelection();
    setAttempt(n => n + 1);
    if (isDesktopTriage && view.current.searchParams === searchParams) selectTriageIssue(id);
  }

  async function mergeSelected() {
    if (!canManage || merging || !mergeTarget || !selectedIds.includes(mergeTarget)) return;
    setMerging(true);
    try {
      const { targetIssue } = await mergeIssuesApi(project.id, mergeTarget, selectedIds.filter(id => id !== mergeTarget));
      showToast("エラーを統合しました。");
      handleMerged(targetIssue.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "統合できませんでした。", "danger");
    } finally {
      setMerging(false);
    }
  }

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

  const totalAll = reportCount(data?.counts);
  const activeAdvancedCount = [version, os, gpu, tag].filter(Boolean).length;
  const hasActiveFacetFilter = activeAdvancedCount > 0;
  const isTrueEmpty = Boolean(
    data && totalAll === 0 && !query && !engine && !environment && !crashCategory && !hasActiveFacetFilter,
  );
  const advancedFields = [
    { key: "ver", label: "バージョン", example: "1.2.0", list: "clip-filter-versions", values: data?.versions },
    { key: "os", label: "OS ", example: "Windows 11", list: "clip-filter-os", values: data?.osList },
    { key: "gpu", label: "GPU ", example: "RTX 4070", list: "clip-filter-gpu", values: data?.gpuList },
    { key: "tag", label: "タグ", example: "key:value / 値", list: undefined, values: undefined },
  ] as const;
  const projectEngines = data?.engines ?? [...new Set((data?.items ?? []).map((item) => item.engine))];
  const projectEnvs = [...new Set([
    ...(data?.environments ?? (data?.items ?? []).map((item) => item.environment).filter(Boolean)),
    ...knownReleaseEnvs,
    ...(environment ? [environment] : []),
  ])];
  const projectCategories = data?.crashCategories ?? [...new Set((data?.items ?? []).map((item) => item.crashCategory))];
  const showEngineBadge = projectEngines.length >= 2;
  const showEngineFilter = showEngineBadge || Boolean(engine);
  const envFilter = environmentFilter(projectEnvs, environment, updateParam);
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
      {canManage && selectedIds.length >= 2 && mergeTarget && (
        <Modal open title="エラーを統合" onClose={() => { if (!merging) setMergeTarget(null); }}>
          <div className="clip-modal-stack form-stack">
            <p>今後の再発も統合先にまとまります。この操作は元に戻せません。</p>
            <fieldset className="clip-merge-choices" disabled={merging}>
              <legend>統合先（残すエラー）</legend>
              {selected.map(item => (
                <label key={item.id}>
                  <input type="radio" name="merge-target" checked={mergeTarget === item.id} onChange={() => setMergeTarget(item.id)} />
                  <span>{item.plainTitle || item.title}（{item.occurrenceCount}回）</span>
                </label>
              ))}
            </fieldset>
            <div className="clip-modal-actions form-actions">
              <Button variant="secondary" disabled={merging} onClick={() => setMergeTarget(null)}>キャンセル</Button>
              <Button variant="primary" busy={merging} disabled={!selectedIds.includes(mergeTarget)} onClick={() => void mergeSelected()}>
                {selectedIds.length}件を統合する
              </Button>
            </div>
          </div>
        </Modal>
      )}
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
            {[
              ["正常稼働率", latestRelease.crashFreeRate.toFixed(1) + "%"],
              ["セッション", latestRelease.sessionsTotal.toLocaleString("ja-JP")],
              ["クラッシュ", latestRelease.sessionsCrashed.toLocaleString("ja-JP")],
            ].map(([name, value]) => (
              <div key={name}><dt>{name}</dt><dd className="clip-num">{value}</dd></div>
            ))}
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
          {releases.length >= 2 && <>
            <Button size="sm" variant="secondary" aria-expanded={comparing} aria-controls="clip-release-comparison"
              onClick={() => setComparing(open => !open)}>
              {comparing ? <CaretUp size={14} aria-hidden="true" /> : <CaretDown size={14} aria-hidden="true" />}
              バージョン比較（{releases.length}件）
            </Button>
            <ul id="clip-release-comparison" className="clip-comparison" hidden={!comparing}>
              {releases.map(rel => (
                <li key={rel.id}>
                  <div>
                    <button type="button" className="link clip-num" onClick={() => updateParam({ ver: rel.version })}>
                      {formatReleaseVersion(rel.version)}
                    </button>
                    <Tag tone="outline">{rel.environment}</Tag>
                  </div>
                  <dl>
                    <div><dt>正常稼働率</dt><dd>{rel.crashFreeRate.toFixed(1)}%</dd></div>
                    <div><dt>セッション</dt><dd>{rel.sessionsTotal.toLocaleString("ja-JP")}</dd></div>
                    <div><dt>クラッシュ</dt><dd>{rel.sessionsCrashed.toLocaleString("ja-JP")}</dd></div>
                    <div><dt>未解決</dt><dd>{rel.openIssues.toLocaleString("ja-JP")}</dd></div>
                    <div><dt>再発</dt><dd>{rel.regressedIssues.toLocaleString("ja-JP")}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          </>}
        </section>
      )}

      {!isTrueEmpty && (
        <ListToolbar label="エラー" status={status} counts={data?.counts} updateParam={updateParam}
          searchRef={searchRef} placeholder="エラー・発生箇所を検索" draft={draft} onSearch={q => edit("q", q)}>
          {showEngineFilter && <FilterSelect icon={Cpu} label="エンジン" all="すべてのエンジン" value={engine}
            onChange={engine => updateParam({ engine })} options={ENGINES.map(id => [id, ENGINE_LABELS[id]] as const)} />}
          {envFilter}
          {showCategoryFilter && <FilterSelect icon={WarningCircle} label="クラッシュ分類" all="すべての分類" value={crashCategory}
            onChange={cat => updateParam({ cat })} options={CRASH_CATEGORIES.map(cat => [cat, CRASH_CATEGORY_LABELS[cat]] as const)} />}
          <FilterSelect icon={ArrowsDownUp} label="並び順" value={sort} onChange={sort => updateParam({ sort })}
            options={SORT_OPTIONS} />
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
              {advancedFields.map(({ key, label, example, list, values }) => (
                <Fragment key={key}>
                  <input type="text" list={list} aria-label={label + "で絞り込み"}
                    placeholder={label.trim() + " (例: " + example + ")"}
                    value={draft[key]} onChange={event => edit(key, event.target.value)} />
                  {list && <datalist id={list}>
                    {values?.map(value => <option key={value} value={value} />)}
                  </datalist>}
                </Fragment>
              ))}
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
        </ListToolbar>
      )}

      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}

      {data && data.items.length > 0 && (
        <label className="clip-select-all">
          <input type="checkbox" onKeyDown={handleCheckboxKey} disabled={saving} {...allCheckbox(saving ? 0 : checked.size)} />
          すべて選択
        </label>
      )}
      {selectedIds.length > 0 && !saving && (
        <div className="clip-bulk" role="group" aria-label="一括操作">
          <strong aria-live="polite">{selectedIds.length}件選択</strong>
          {canManage && (
            <>
              {selectedIds.length >= 2 && (
                <Button size="sm" variant="secondary" onClick={() => setMergeTarget(selected.reduce((best, item) =>
                  item.occurrenceCount > best.occurrenceCount ||
                  (item.occurrenceCount === best.occurrenceCount && item.lastSeenAt > best.lastSeenAt) ? item : best
                ).id)}>統合</Button>
              )}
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
        <ListSkeleton label="エラー" />
      ) : data && data.items.length === 0 ? (
        <EmptyReports label="エラー" icon={Bug} filtered={!isTrueEmpty} clear={clearFilters}>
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
        </EmptyReports>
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
                    <ListStatus status={issue.status} />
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
                      {envFilter && issue.environment && <Tag tone="outline">{issue.environment}</Tag>}
                      {issue.aiSummarySource === "ai" && <Tag>AI 要約</Tag>}
                      {issue.culprit && <span className="clip-table__sub">{issue.culprit}</span>}
                      {developerMode && issue.title && issue.title !== issue.plainTitle && (
                        <code className="clip-table__tech">{issue.title}</code>
                      )}
                      {issue.latestVersion && <span className="clip-num">{formatReleaseVersion(issue.latestVersion)}</span>}
                    </div>
                  </div>
                  <div className="clip-issue-stats">
                    <StatChip icon={Lightning} label="発生回数" text={countText} unit="回" />
                    <StatChip icon={Devices} label="影響端末" text={usersText} unit="台" />
                    <StatChip icon={Clock} label="最終発生" text={lastSeenText} />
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
                onMerged={handleMerged}
                onClose={() => selectTriageIssue(null)}
              />
            </aside>
          )}
        </div>
      ) : null}
    </>
  );
}
