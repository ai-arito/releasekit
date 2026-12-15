import { WorkPages, WORK_PAGE_SIZE } from "../../components/work-pages";
import "./styles.css";
import { getService, type WorkContext } from "@service-arito/brand";
import type { SavedWorkContext, WorkContextSnapshot } from "@service-arito/brand/contracts";
import { parseContext, selectableCircles } from "@service-arito/li1-core/browser";
import {
  Avatar,
  Button,
  IconButton,
  Modal,
  Notice,
  PageHeading,
  PermissionNotice,
  Segments,
  Surface,
  useNavigationGuard,
  useSessionRevalidation,
  useToast,
} from "@service-arito/ui";
import {
  ArrowsDownUp,
  BookOpen,
  Books,
  CaretDown,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  Funnel,
  LinkSimple,
  MagnifyingGlass,
  X,
  XCircle,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { LoadingScreen } from "../../components/ui";
import { useAccount } from "../../context/account-context";
import { api as accountApi, jsonBody as accountJsonBody } from "../../lib/api";
import { CircleLinks } from "./components/circle-links";
import { ApiClientError, download, errorMessage } from "./lib/api";
import { loadCirclePage, PAGE_SIZE } from "./lib/dashboard-data";
import { embedGuidePath } from "./lib/guide-return";
import { LINK_SORTS, listPath, parseListView, type LinkSort, type ListView } from "./lib/list-view";
import type { CirclePage, Li1Permission } from "./lib/types";

const NO_WORK = "none";
const DEFAULT_VIEW: ListView = { sort: "created", query: "", withoutWork: false, source: "all" };
const SOURCE_OPTIONS = [
  { id: "all", label: "すべて" },
  { id: "manual", label: "手動" },
  ...(["banner", "logset"] as const).map(id => ({ id, label: getService(id).name })),
];

function roleLabel(role: "owner" | "admin" | "member"): string {
  return role === "owner" ? "オーナー" : role === "admin" ? "管理者" : "メンバー";
}

function missingPermissionAction(permissions: readonly Li1Permission[]): string | null {
  if (!permissions.includes("link.view")) return "リンクの閲覧";
  const missing: string[] = [];
  if (!permissions.includes("link.create")) missing.push("作成");
  if (!permissions.includes("link.update")) missing.push("編集");
  if (!permissions.includes("link.delete")) missing.push("削除");
  return missing.length > 0 ? `リンクの${missing.join("・")}` : null;
}

export function LinksPage() {
  const location = useLocation();
  const parsed = parseContext(location.search);
  const view = parseListView(location.search, parsed);
  const context = view ? parsed : null;
  return <LinksWorkspace context={context} view={view ?? DEFAULT_VIEW} />;
}

function LinksWorkspace({ context, view }: { context: WorkContext | null; view: ListView }) {
  const navigate = useNavigate();
  const guard = useNavigationGuard();
  const { showToast } = useToast();
  const { refresh: refreshAccount } = useAccount();

  const filterKey = JSON.stringify([
    context?.circleId ?? null,
    context?.workId ?? null,
    context?.source ?? null,
    view.source,
    view.withoutWork,
    view.sort,
    view.query,
  ]);
  const [page, setPage] = useState({ filterKey, offset: 0 });
  useEffect(() => {
    setPage(current => (current.filterKey === filterKey ? current : { filterKey, offset: 0 }));
  }, [filterKey]);
  const offset = page.filterKey === filterKey ? page.offset : 0;
  const setOffset = (value: number) => setPage({ filterKey, offset: value });

  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; offset: number; data: CirclePage } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(view.query);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const written = useRef(view.query);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (view.query === written.current) return;
    written.current = view.query;
    setQuery(view.query);
  }, [view.query]);

  const data = snapshot?.data;
  const circles = selectableCircles(data?.session.circles ?? []);
  const circle = data?.session.circles.find(item => item.id === data.circleId) ?? null;
  const work = circle?.works.find(item => item.id === data?.workId) ?? null;
  const navigationContext: WorkContext = circle
    ? { circleId: circle.id, ...(work ? { workId: work.id } : {}), source: "account" }
    : {};
  const filterContext = context && (context.circleId !== undefined || context.workId !== undefined)
    ? context
    : navigationContext;

  useEffect(() => {
    const next = query.trim();
    if (!context || next === view.query) return;
    const timer = setTimeout(() => {
      written.current = next;
      navigate(listPath(filterContext, { ...view, query: next }), { replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [
    query,
    view.query,
    view.sort,
    view.withoutWork,
    view.source,
    filterContext.circleId,
    filterContext.workId,
    filterContext.source,
    context,
    navigate,
  ]);

  const requestKey = JSON.stringify([filterKey, offset, revision]);
  const currentKey = useRef(requestKey);
  currentKey.current = requestKey;

  const changed = useCallback(() => {
    if (mounted.current) setRevision(value => value + 1);
  }, []);
  const patchSnapshot = useCallback((updater: (current: CirclePage) => CirclePage) => {
    if (!mounted.current) return;
    setSnapshot(current => (current ? { ...current, data: updater(current.data) } : current));
  }, []);
  const authenticationFailed = useCallback((caught: unknown) => {
    if (!mounted.current) return;
    if (caught instanceof ApiClientError && caught.status === 401) {
      void refreshAccount();
    }
    if (caught instanceof ApiClientError && caught.status === 403) changed();
  }, [changed, refreshAccount]);

  const refresh = useSessionRevalidation(
    async signal => {
      setLoading(true);
      return { key: requestKey, offset, data: await loadCirclePage(context, view, offset, signal) };
    },
    result => {
      if (result.key !== currentKey.current) return;
      setSnapshot(result);
      setLoading(false);
      setError(null);
    },
    caught => {
      setLoading(false);
      if (caught instanceof ApiClientError && caught.status === 401) {
        void refreshAccount();
        return;
      }
      setError(errorMessage(caught));
    },
    requestKey,
  );

  const ready = snapshot?.key === requestKey && !loading && !error;
  const requestedWorkId = context?.workId ?? (context?.circleId === undefined ? work?.id : undefined);
  const requestedWork = circle?.works.find(item => item.id === requestedWorkId) ?? null;
  const keptView = { ...view, query: query.trim() };

  async function selectCircle(circleId: string) {
    try {
      const current = await accountApi<WorkContextSnapshot>("/account/work-context").catch(() => null);
      if (current) {
        const nextContext: SavedWorkContext = { circleId, workId: null };
        await accountApi<WorkContextSnapshot>("/account/work-context", {
          method: "PUT",
          ...accountJsonBody({ context: nextContext, expectedRevision: current.revision }),
        }).catch(() => undefined);
      }
      navigate(listPath({ circleId, source: "account" }, { ...keptView, withoutWork: false }));
    } catch (caught) {
      showToast(errorMessage(caught), "info");
    }
  }

  const [pickerOpen, setPickerOpen] = useState(false);
  function selectWork(id: string) {
    setPickerOpen(false);
    if (!circle) return;
    guard.confirm(() =>
      navigate(
        listPath(
          { circleId: circle.id, ...(id && id !== NO_WORK ? { workId: id } : {}), source: "account" },
          { ...keptView, withoutWork: id === NO_WORK },
        ),
      ),
    );
  }

  function selectSort(sort: LinkSort) {
    if (context) navigate(listPath(filterContext, { ...keptView, sort }));
  }

  async function exportCsv(target: { id: string; name: string }) {
    setExporting(true);
    setExportError(null);
    try {
      const date = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }).replaceAll("-", "");
      await download(`/links/export?circleId=${encodeURIComponent(target.id)}`, `li1-${target.name}-${date}.csv`);
    } catch (caught) {
      if (mounted.current) {
        setExportError(errorMessage(caught));
        authenticationFailed(caught);
      }
    } finally {
      if (mounted.current) setExporting(false);
    }
  }

  if (!data) {
    if (error) {
      return (
        <Notice
          tone="danger"
          announce
          actions={<Button variant="secondary" size="sm" busy={loading} onClick={() => void refresh()}>再試行</Button>}
        >
          {error}
        </Notice>
      );
    }
    return <LoadingScreen label="リンクを読み込んでいます" />;
  }

  const links = circle && data.circleId === circle.id ? data.links : null;
  const displayedOffset = ready ? offset : snapshot.offset;
  const viewable = circle?.permissions.includes("link.view") ?? false;
  const missingAction = circle ? missingPermissionAction(circle.permissions) : null;
  const permissionNotice = circle && missingAction
    ? <PermissionNotice missingAction={missingAction} circleName={circle.name} roleLabel={roleLabel(circle.role)} manageHref={`/app/circles/${circle.id}`} />
    : null;
  const sortEntries = Object.entries(LINK_SORTS).filter(([value]) => !requestedWork || value !== "work" || view.sort === "work");

  return (
    <div className="li1-page">
      {error && (
        <Notice
          tone="danger"
          announce
          actions={<Button variant="secondary" size="sm" busy={loading} onClick={() => void refresh()}>再試行</Button>}
        >
          {error}
        </Notice>
      )}
      {!context && <Notice tone="danger">作業対象を確認してください</Notice>}
      {exportError && <Notice tone="danger">{exportError}</Notice>}
      {circle && (
        <div className="li1-mobile-context" aria-label="現在の作業対象">
          <Avatar name={work ? work.name : circle.name} src={work ? work.iconUrl : circle.iconUrl} size="sm" square />
          <span className="li1-mobile-context__text">
            <span className="li1-mobile-context__circle">{circle.name}</span>
            {work && <span className="li1-mobile-context__work"> / {work.name}</span>}
          </span>
          {work && <Button variant="ghost" size="sm" onClick={() => selectWork("")}>すべての作品</Button>}
        </div>
      )}
      {!circle ? (
        <>
          <PageHeading title="リンク" />
          <section className="circle-select" aria-labelledby="circle-select-title">
            <h2 id="circle-select-title" className="section-title">サークルを選択</h2>
            {circles.length > 0 ? (
              <Surface padding={0} className="panel panel--clip">
                {circles.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className="circle-select__option"
                    onClick={() => void selectCircle(item.id)}
                  >
                    <Avatar name={item.name} src={item.iconUrl} size="md" square />
                    <span className="circle-select__name">{item.name}</span>
                    <CaretRight size={16} aria-hidden="true" />
                  </button>
                ))}
              </Surface>
            ) : (
              <Notice tone="info">利用できるサークルがありません</Notice>
            )}
          </section>
        </>
      ) : (
        <CircleLinks
          selectionKey={JSON.stringify([filterKey, offset])}
          searchRef={searchRef}
          key={`${circle.id}:${context?.workId ?? ""}:${work?.id ?? ""}`}
          circle={circle}
          work={work}
          links={links}
          ready={ready}
          refetching={loading && links !== null}
          query={view.query}
          draftQuery={query.trim()}
          source={view.source}
          revision={revision}
          aiSearch={data.aiSearch}
          onSearch={setQuery}
          permissionNotice={permissionNotice}
          onSelectWork={selectWork}
          withoutWork={view.withoutWork}
          headingActions={
            <>
              <Link
                className="icon-btn icon-btn--outlined csv-button"
                to={embedGuidePath(circle.id)}
                aria-label="埋め込みガイド"
                title="埋め込みガイド"
              >
                <BookOpen size={20} aria-hidden="true" />
              </Link>
              {viewable && (
                <IconButton
                  outlined
                  className="csv-button"
                  label="CSV で書き出す"
                  title="CSV で書き出す"
                  disabled={!ready || exporting}
                  aria-busy={exporting || undefined}
                  onClick={() => void exportCsv(circle)}
                >
                  {exporting ? <span className="spinner" aria-hidden="true" /> : <DownloadSimple size={20} aria-hidden="true" />}
                </IconButton>
              )}
            </>
          }
          filters={
            viewable && (
              <>
                <span className="link-source-segments">
                  <Segments
                    label="発行元"
                    options={SOURCE_OPTIONS}
                    value={view.source}
                    onChange={value => guard.confirm(() => navigate(listPath(filterContext, { ...keptView, source: value as ListView["source"] })))}
                  />
                </span>
                <span className="inline-select link-source-select">
                  <Funnel size={16} className="inline-select__icon" aria-hidden="true" />
                  <select
                    aria-label="発行元で絞り込む"
                    value={view.source}
                    onChange={event => guard.confirm(() => navigate(listPath(filterContext, { ...keptView, source: event.target.value as ListView["source"] })))}
                  >
                    {SOURCE_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                  <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
                </span>
              </>
            )
          }
          count={
            viewable && (
              <div className="li1-count-row">
                <span className="stat-chip" role="status" title={`リンク ${data.total} 件`}>
                  <span className="stat-chip__icon" aria-hidden="true"><LinkSimple size={14} /></span>
                  {ready
                    ? <><span className="stat-chip__val">{data.total}</span><span className="vh">件のリンク</span></>
                    : <><span className="vh">読み込み中</span><span className="stat-chip__val li1-count-reserve" aria-hidden="true">{data.total}</span></>}
                </span>
                {view.withoutWork && (
                  <button
                    type="button"
                    className="filter-chip"
                    aria-label="作品なしの絞り込みを解除"
                    title="絞り込みを解除"
                    onClick={() => selectWork("")}
                  >
                    <Books size={14} aria-hidden="true" />作品なし<X size={14} aria-hidden="true" />
                  </button>
                )}
                {requestedWork && (
                  <Button variant="ghost" size="sm" aria-label="すべての作品を表示" title="すべての作品を表示" onClick={() => selectWork("")}>
                    すべて
                  </Button>
                )}
                <div className="list-controls">
                  {!requestedWork && circle.works.length > 0 && (
                    circle.works.length > WORK_PAGE_SIZE ? <>
                      <Button size="sm" variant="ghost" onClick={() => setPickerOpen(true)}>
                        <Books size={16} aria-hidden="true" />{view.withoutWork ? "作品なし" : "作品で絞り込む"}
                      </Button>
                      {pickerOpen && <Modal open title="作品で絞り込む" onClose={() => setPickerOpen(false)}>
                        <Button variant="ghost" onClick={() => selectWork("")}>すべての作品</Button>
                        <Button variant="ghost" onClick={() => selectWork(NO_WORK)}>作品なし</Button>
                        <WorkPages key={circle.id} works={circle.works}>{page => page.map(item => (
                          <div key={item.id}><Button variant="ghost" onClick={() => selectWork(item.id)}>{item.name}</Button></div>
                        ))}</WorkPages>
                      </Modal>}
                    </> :
                    <span className="inline-select li1-inline-select">
                      <Books size={16} className="inline-select__icon" aria-hidden="true" />
                      <select aria-label="作品で絞り込む" value={view.withoutWork ? NO_WORK : ""} onChange={event => selectWork(event.target.value)}>
                        <option value="">すべての作品</option>
                        <option value={NO_WORK}>作品なし</option>
                        {circle.works.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                      </select>
                      <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
                    </span>
                  )}
                  <span className="inline-select li1-inline-select">
                    <ArrowsDownUp size={16} className="inline-select__icon" aria-hidden="true" />
                    <select aria-label="並び順" value={view.sort} onChange={event => selectSort(event.target.value as LinkSort)}>
                      {sortEntries.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
                  </span>
                </div>
              </div>
            )
          }
          search={
            viewable && (
              <div className="inline-search li1-search">
                <MagnifyingGlass size={16} aria-hidden="true" />
                <input
                  className="input"
                  ref={searchRef}
                  type="search"
                  maxLength={200}
                  aria-label="リンクを検索"
                  placeholder="検索..."
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                />
                {query && (
                  <IconButton className="li1-search__clear" label="検索語を消す" title="検索語を消す" onClick={() => setQuery("")}>
                    <XCircle size={16} aria-hidden="true" />
                  </IconButton>
                )}
              </div>
            )
          }
          pagination={
            (displayedOffset > 0 || data.hasNext) && (
              <nav className="pagination" aria-label="リンクのページ" aria-busy={!ready || undefined}>
                <IconButton label="前のページ" disabled={!ready || offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                  <CaretLeft size={20} aria-hidden="true" />
                </IconButton>
                <span aria-current="page">{displayedOffset / PAGE_SIZE + 1}</span>
                <IconButton label="次のページ" disabled={!ready || !data.hasNext} onClick={() => setOffset(offset + PAGE_SIZE)}>
                  <CaretRight size={20} aria-hidden="true" />
                </IconButton>
              </nav>
            )
          }
          onChanged={changed}
          onPatchSnapshot={patchSnapshot}
          onAuthenticationFailed={authenticationFailed}
        />
      )}
    </div>
  );
}

export default LinksPage;
