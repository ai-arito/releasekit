import { useRowSelection } from "../shared/selection";
import { useRef, useMemo, useEffect, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  SidebarSimple,
  ChatCircleText,
  Clock,
  User,
} from "@phosphor-icons/react";
import { Modal, useListKeyboardShortcuts, Tag } from "@service-arito/ui";
import {
  formatReleaseVersion,
  type FeedbackListResponse,
  type FeedbackReportSummary,
  type IssueStatus,
} from "@service-arito/clip-core/browser";
import { Button, PageFetchError } from "./components/ui";
import { FeedbackDetailView } from "./feedback-detail-view";
import { bulkUpdateFeedbackApi, bulkDeleteFeedbackApi, fetchFeedbackList, peekFeedbackList } from "./lib/api";
import { formatRelativeTime } from "./lib/format";
import { environmentFilter, reportCount, ListSkeleton, ListStatus, ListToolbar, EmptyReports, StatChip, refreshList, useDesktopTriage, useListFilters } from "./list-controls";
import type { DomainProject } from "./lib/session";

const FEEDBACK_FILTER_KEYS = ["status", "env", "q"] as const;

function previewMessage(msg: string): string {
  const single = msg.replace(/\s+/gu, " ").trim();
  return single.length > 140 ? `${single.slice(0, 139)}…` : single;
}

export function FeedbackView({ project }: { project: DomainProject }) {
  const { status, environment, query, searchParams, updateParam, clearFilters } = useListFilters(FEEDBACK_FILTER_KEYS, "feedback");

  const filters = useMemo(() => ({ status, environment, query, limit: 50, offset: 0 }), [status, environment, query]);
  const [draftQuery, setDraftQuery] = useState(query);
  const [data, setData] = useState<FeedbackListResponse | null>(
    () => peekFeedbackList(project.id, filters),
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !peekFeedbackList(project.id, filters));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setDraftQuery(query);
  }, [query]);

  useEffect(() => {
    const cached = attempt === 0 ? peekFeedbackList(project.id, filters) : null;
    if (cached) setData(cached);
    setLoading(!cached);
    return refreshList(signal => fetchFeedbackList(project.id, filters, signal), setData, setError, "フィードバック", setLoading);
  }, [project.id, filters, attempt]);

  const totalAll = reportCount(data?.counts);
  const isTrueEmpty = Boolean(data && totalAll === 0 && !query && !environment);
  const environments = data?.environments ?? [];
  const envFilter = environmentFilter(environments, environment, updateParam);

  const navigate = useNavigate();
  const canManage = project.permissions.includes("clip.manage");
  const desktop = useDesktopTriage();
  const search = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const items = data?.items ?? [];
  const { checked, clear, allCheckbox, toggle } = useRowSelection(items, { anchorByIndex: true });
  const selected = items.filter(item => checked.has(item.id));
  const activeId = desktop ? searchParams.get("feedback") : null;

  function clearSelection() {
    clear();
    setConfirming(false);
  }

  useEffect(clearSelection, [project.id, status, environment, query, canManage]);


  function refresh(ids: string[], next?: IssueStatus) {
    if (activeId && ids.includes(activeId) && (!next || (status !== "all" && status !== next))) {
      const index = items.findIndex(item => item.id === activeId);
      const remaining = [...items.slice(index + 1), ...items.slice(0, index)].find(item => !ids.includes(item.id));
      updateParam({ feedback: remaining?.id ?? "" });
    }
    clearSelection();
    setAttempt(n => n + 1);
  }

  async function applyBulk(next?: IssueStatus) {
    if (!canManage || saving || !selected.length) return;
    const ids = selected.map(item => item.id);
    setSaving(true);
    try {
      if (next) {
        const result = await bulkUpdateFeedbackApi(project.id, ids, next);
        refresh(result.updatedIds, result.status);
      } else {
        const result = await bulkDeleteFeedbackApi(project.id, ids);
        refresh(result.deletedIds);
      }
    } catch (err) {
      setConfirming(false);
      setError(err instanceof Error ? err.message : "一括操作に失敗しました。");
    } finally {
      setSaving(false);
    }
  }

  const shortcuts = useListKeyboardShortcuts({
    items, disabled: saving || confirming,
    onFocusSearch: isTrueEmpty ? undefined : () => search.current?.focus(),
    onEscape: clearSelection,
    onOpen: index => {
      const item = items[index];
      if (!item) return;
      if (desktop) updateParam({ feedback: activeId === item.id ? "" : item.id });
      else navigate(`/app/clip/projects/${project.id}/feedback/${item.id}`);
    },
  });

  return (
    <>
      {shortcuts.helpModal}
      <div className="clip-head">
        <h1>フィードバック</h1>
      </div>

      {!isTrueEmpty && (
        <ListToolbar label="フィードバック" status={status} counts={data?.counts} updateParam={updateParam}
          searchRef={search} placeholder="メッセージ・送信者・タグを検索" draft={{ q: draftQuery }} onSearch={setDraftQuery}>
          {envFilter}
        </ListToolbar>
      )}

      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}

      {loading && !data ? (
        <ListSkeleton label="フィードバック" />
      ) : data && data.items.length === 0 ? (
        <EmptyReports label="フィードバック" icon={ChatCircleText} filtered={!isTrueEmpty} clear={clearFilters}>
          <p className="clip-empty-note">
            ゲーム内のフォームから Sentry Feedback Envelope を送信するとここに届きます。
          </p>
        </EmptyReports>
      ) : data ? (
        <>
          {canManage && <label className="clip-select-all">
            <input type="checkbox" disabled={saving || loading} {...allCheckbox(selected.length)} />
            すべて選択
          </label>}
          {canManage && selected.length > 0 && <>
            <div className="clip-bulk" role="group" aria-label="一括操作">
              <strong>{selected.length}件選択</strong>
              <Button size="sm" disabled={saving} onClick={() => void applyBulk("resolved")}>解決済み</Button>
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => void applyBulk("ignored")}>無視</Button>
              {(status !== "open" || selected.some(item => item.status !== "open")) &&
                <Button size="sm" variant="secondary" disabled={saving} onClick={() => void applyBulk("open")}>未解決に戻す</Button>}
              <Button size="sm" variant="danger" disabled={saving} onClick={() => setConfirming(true)}>削除</Button>
              <Button size="sm" variant="ghost" disabled={saving} onClick={clearSelection}>解除</Button>
            </div>
            <Modal open={confirming} title="フィードバックを一括削除" onClose={() => setConfirming(false)}>
              <p>選択した{selected.length}件を削除します。元に戻せません。</p>
              <div className="clip-actions">
                <Button variant="secondary" disabled={saving} onClick={() => setConfirming(false)}>キャンセル</Button>
                <Button variant="danger-solid" busy={saving} onClick={() => void applyBulk()}>削除する</Button>
              </div>
            </Modal>
          </>}
          <div className={`clip-triage-layout${activeId ? " clip-triage-layout--open" : ""}`}>
            <ul ref={shortcuts.listRef} className="clip-table clip-issue-table" aria-label="フィードバック一覧">
              {data.items.map((item: FeedbackReportSummary, index) => {
                const receivedText = formatRelativeTime(item.receivedAt);
                const versionText = formatReleaseVersion(item.gameVersion);
                return (
                  <li key={item.id} tabIndex={-1} className={`clip-table__row clip-issue-row${activeId === item.id ? " is-selected" : ""}`}>
                    <span className="clip-issue-status">
                      {canManage && <input type="checkbox" aria-label={`${previewMessage(item.message)}を選択`}
                        checked={checked.has(item.id)} disabled={saving || loading}
                        onChange={event => toggle(index, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)} />}
                      <ListStatus status={item.status} />
                    </span>
                    <div className="clip-table__main clip-table__main--stack">
                      <Link to={`/app/clip/projects/${project.id}/feedback/${item.id}`}>
                        {previewMessage(item.message)}
                      </Link>
                      <div className="clip-table__meta">
                        {envFilter && item.environment && <Tag tone="outline">{item.environment}</Tag>}
                        {item.associatedEventId && <Tag>エラー関連付け</Tag>}
                        {versionText && <span className="clip-num">{versionText}</span>}
                        {item.contactName && (
                          <span className="clip-table__sender">
                            <User size={12} aria-hidden="true" style={{ display: "inline", verticalAlign: "-1px", marginRight: "4px" }} />
                            {item.contactName}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="clip-issue-stats">
                      <StatChip icon={Clock} label="受信" text={receivedText} />
                      {desktop && <button type="button" className="icon-btn clip-triage-toggle"
                        aria-label={`${previewMessage(item.message)}を詳細ペインで表示`} aria-pressed={activeId === item.id}
                        onClick={() => updateParam({ feedback: activeId === item.id ? "" : item.id })}>
                        <SidebarSimple size={16} aria-hidden="true" />
                      </button>}
                    </div>
                  </li>
                );
              })}
            </ul>
            {activeId && <aside className="clip-triage-pane" aria-label="フィードバック詳細ペイン">
              <FeedbackDetailView key={activeId} embedded project={project} feedbackIdProp={activeId}
                listStatus={items.find(item => item.id === activeId)?.status} bulkSaving={saving}
                onStatusChanged={(id, next) => refresh([id], next)} onDeleted={id => refresh([id])}
                onClose={() => updateParam({ feedback: "" })} />
            </aside>}
          </div>
        </>
      ) : null}
    </>
  );
}
