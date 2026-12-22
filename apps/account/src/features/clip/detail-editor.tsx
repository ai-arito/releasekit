import { useEffect, useRef, useState } from "react";
import { ArrowCounterClockwise, CheckCircle, EyeSlash } from "@phosphor-icons/react";
import { SavingIndicator, Skeleton, Tag, StatusDot } from "@service-arito/ui";
import { Link } from "react-router-dom";
import {
  ISSUE_STATUS_LABELS, type FeedbackReportDetail, type IssueDetail, type IssueStatus,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { Button, PageFetchError } from "./components/ui";
import type { DetailSource, Report } from "./lib/api";

export function useDetailEditor<Detail extends IssueDetail | FeedbackReportDetail, Row extends Report>(
  source: DetailSource<Detail, Row>, projectId: string, id: string | undefined,
  onStatusChanged?: (id: string, next: IssueStatus) => void, listStatus?: IssueStatus,
) {
  const { showToast } = useToast();
  const initial = id ? source.peek(projectId, id) : null;
  const [detail, setDetail] = useState(initial);
  const [note, setNote] = useState(initial ? source.row(initial).note : "");
  const dirty = useRef(false);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const savingStatus = busyAction === "resolved" || busyAction === "open" || busyAction === "ignored";
  const isIssue = source.isIssue;
  const [selectedEventId, setSelectedEventId] = useState<string | null>(
    initial && "events" in initial ? initial.events[0]?.id ?? null : null,
  );

  useEffect(() => { dirty.current = false; }, [projectId, id]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    function receive(data: Detail) {
      if (signal.aborted) return;
      setDetail(data);
      if ("events" in data) {
        setSelectedEventId(cur => cur && data.events.some(event => event.id === cur) ? cur : data.events[0]?.id ?? null);
      }
      if (!dirty.current) setNote(source.row(data).note);
    }
    const cached = attempt === 0 ? source.peek(projectId, id) : null;
    if (cached) receive(cached);
    else if (isIssue) {
      setDetail(null);
      setSelectedEventId(null);
      setNote("");
    }
    setLoading(!cached);
    setError(null);
    void source.load(projectId, id, signal).then(receive).catch(err => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : source.name + "詳細を取得できませんでした。");
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [source, projectId, id, attempt, listStatus, isIssue]);

  async function save(changes: { status: IssueStatus } | { note: string }) {
    const status = "status" in changes ? changes.status : null;
    if (!id || !detail || (status && savingStatus)) return;
    const optimistic = source.update(detail, { ...source.row(detail), ...changes });
    setBusyAction(status ?? "note");
    setDetail(optimistic);
    try {
      const updated = await source.patch(projectId, id, changes);
      const next = source.update(optimistic, updated);
      if (!status) dirty.current = false;
      setDetail(next);
      source.cache(projectId, id, next);
      if (status && !isIssue) onStatusChanged?.(id, updated.status);
      showToast(status ? `「${ISSUE_STATUS_LABELS[status]}」に変更しました` : "メモを保存しました");
      if (status && isIssue) onStatusChanged?.(id, status);
    } catch (err) {
      setDetail(detail);
      const fallback = status ? "ステータスを変更できませんでした" : "メモを保存できませんでした";
      showToast(err instanceof Error ? err.message : fallback, "danger");
    } finally {
      setBusyAction(null);
    }
  }

  const pending = loading && !detail;
  const fallback = pending ? (
    <div className="skel-stack" role="status" aria-busy="true">
      <span className="vh">{source.name}詳細を読み込んでいます</span>
      <Skeleton variant="heading" width="55%" />
      <Skeleton variant="card" />
      {isIssue && <Skeleton variant="card" />}
    </div>
  ) : <PageFetchError message={error ?? source.name + "が見つかりません。"} onRetry={() => setAttempt(n => n + 1)} />;

  function noteForm(canManage: boolean) {
    const saving = busyAction === "note";
    return (
      <form className={`clip-card${saving ? " is-optimistic" : ""}`} onSubmit={e => { e.preventDefault(); void save({ note }); }}>
        <textarea aria-label={isIssue ? "調査メモ" : "対応メモ"} placeholder={isIssue ? "原因や修正方針を記録" : "確認状況や修正方針を記録"}
          value={note} disabled={!canManage} onChange={e => { dirty.current = true; setNote(e.target.value); }} />
        {canManage && (
          <div className="clip-actions">
            <Button variant="secondary" size="sm" type="submit" busy={saving}>メモを保存</Button>
            {saving && <SavingIndicator />}
          </div>
        )}
      </form>
    );
  }

  function statusButtons(current: IssueStatus, disabled?: boolean) {
    return actions.map(([status, label, Icon]) => status === current ? null : (
      <Button key={status} variant={status === "resolved" || (isIssue && status === "open") ? "primary" : "secondary"}
        size="sm" disabled={disabled} busy={busyAction === status} onClick={() => void save({ status })}>
        <Icon size={15} aria-hidden="true" />
        {label}
      </Button>
    ));
  }

  return { detail: pending || error ? null : detail, setDetail, selectedEventId, setSelectedEventId, fallback,
    busyAction, setBusyAction, savingStatus, noteForm, statusButtons };
}

const actions = [
  ["resolved", "解決済みにする", CheckCircle],
  ["open", "未解決に戻す", ArrowCounterClockwise],
  ["ignored", "無視", EyeSlash],
] as const;

export function DetailStatus({ status }: { status: IssueStatus }) {
  const state = status === "open" ? "danger" : status === "resolved" ? "ok" : "empty";
  return <span className="clip-state"><StatusDot state={state} size="sm" />{ISSUE_STATUS_LABELS[status]}</span>;
}

function contextText(value: unknown) {
  if (value == null) return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function DetailMetadata({ tags, contexts, issueProject }: {
  tags: [string, string][];
  contexts: [string, unknown][];
  issueProject?: string;
}) {
  return <>
    {tags.length > 0 && <>
      <h2>タグ</h2>
      <div className="clip-card">
        <ul className="clip-tag-list">
          {tags.map(([key, value]) => {
            const tag = <Tag tone="outline">
              <span>{key}</span>
              <span aria-hidden="true">: </span>
              <code className="clip-num">{value}</code>
            </Tag>;
            return <li key={key} title={`${key}: ${value}`}>
              {issueProject ? (
                <Link className="clip-tag-link" to={`/app/clip/projects/${issueProject}/issues?tag=${encodeURIComponent(key + ":" + value)}`}>
                  {tag}
                </Link>
              ) : tag}
            </li>;
          })}
        </ul>
      </div>
    </>}
    {contexts.length > 0 && <>
      <h2>{issueProject ? "カスタムコンテキスト" : "コンテキスト"}</h2>
      <div className="clip-card clip-custom-ctx-list">
        {contexts.map(([name, value]) => (
          <div key={name} className="clip-custom-ctx-group">
            <h3><code>{name}</code></h3>
            {value !== null && typeof value === "object" && !Array.isArray(value) ? (
              <dl className="clip-kv">
                {Object.entries(value).map(([key, item]) => (
                  <div key={key}>
                    <dt><code>{key}</code></dt>
                    <dd className="clip-num">{contextText(item)}</dd>
                  </div>
                ))}
              </dl>
            ) : <p className="clip-num">{contextText(value)}</p>}
          </div>
        ))}
      </div>
    </>}
  </>;
}
