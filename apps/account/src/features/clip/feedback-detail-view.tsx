import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowCounterClockwise, ArrowLeft, CheckCircle, Copy, EyeSlash, Trash } from "@phosphor-icons/react";
import { Modal, SavingIndicator, Skeleton, StatusDot, Tag, type StatusDotState } from "@service-arito/ui";
import {
  ENGINE_LABELS,
  ISSUE_STATUS_LABELS,
  formatFeedbackForAi,
  formatReleaseVersion,
  type FeedbackReportDetail,
  type IssueStatus,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { Button, Notice, PageFetchError } from "./components/ui";
import {
  fetchFeedbackDetail,
  patchFeedbackReport,
  peekFeedbackDetail,
  removeFeedbackReport,
  writeFeedbackDetailCache,
} from "./lib/api";
import { formatDateTime } from "./lib/format";
import type { DomainProject } from "./lib/session";

function feedbackDotState(status: IssueStatus): StatusDotState {
  if (status === "open") return "danger";
  if (status === "resolved") return "ok";
  return "empty";
}

export function FeedbackDetailView({ project }: { project: DomainProject }) {
  const { feedbackId } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const canManage = project.permissions.includes("clip.manage");

  const cachedInitial = feedbackId ? peekFeedbackDetail(project.id, feedbackId) : null;
  const [detail, setDetail] = useState<FeedbackReportDetail | null>(cachedInitial);
  const [note, setNote] = useState(cachedInitial?.feedback.note ?? "");
  const noteDirtyRef = useRef(false);
  const [loading, setLoading] = useState(!cachedInitial);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    noteDirtyRef.current = false;
  }, [project.id, feedbackId]);

  useEffect(() => {
    if (!feedbackId) return;
    const controller = new AbortController();
    const cached = attempt === 0 ? peekFeedbackDetail(project.id, feedbackId) : null;
    if (cached) {
      setDetail(cached);
      if (!noteDirtyRef.current) setNote(cached.feedback.note);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    void fetchFeedbackDetail(project.id, feedbackId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDetail(res);
        if (!noteDirtyRef.current) setNote(res.feedback.note);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "フィードバック詳細を取得できませんでした。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [project.id, feedbackId, attempt]);

  const savingStatus = busyAction === "resolved" || busyAction === "open" || busyAction === "ignored";

  async function changeStatus(nextStatus: IssueStatus) {
    if (!feedbackId || !detail || savingStatus) return;
    const previous = detail;
    const nextFeedback = { ...detail.feedback, status: nextStatus };
    const optimistic: FeedbackReportDetail = {
      ...detail,
      feedback: nextFeedback,
      markdown: formatFeedbackForAi(nextFeedback, detail.linkedIssue),
    };
    setBusyAction(nextStatus);
    setDetail(optimistic);
    try {
      const updated = await patchFeedbackReport(project.id, feedbackId, { status: nextStatus });
      const nextDetail: FeedbackReportDetail = {
        ...optimistic,
        feedback: updated,
        markdown: formatFeedbackForAi(updated, optimistic.linkedIssue),
      };
      setDetail(nextDetail);
      writeFeedbackDetailCache(project.id, feedbackId, nextDetail);
      showToast(`「${ISSUE_STATUS_LABELS[nextStatus]}」に変更しました`);
    } catch (err) {
      setDetail(previous);
      showToast(err instanceof Error ? err.message : "ステータスを変更できませんでした", "danger");
    } finally {
      setBusyAction(null);
    }
  }

  async function saveNote(event: FormEvent) {
    event.preventDefault();
    if (!feedbackId || !detail) return;
    const previous = detail;
    const nextFeedback = { ...detail.feedback, note };
    const optimistic: FeedbackReportDetail = {
      ...detail,
      feedback: nextFeedback,
      markdown: formatFeedbackForAi(nextFeedback, detail.linkedIssue),
    };
    setBusyAction("note");
    setDetail(optimistic);
    try {
      const updated = await patchFeedbackReport(project.id, feedbackId, { note });
      const nextDetail: FeedbackReportDetail = {
        ...optimistic,
        feedback: updated,
        markdown: formatFeedbackForAi(updated, optimistic.linkedIssue),
      };
      noteDirtyRef.current = false;
      setDetail(nextDetail);
      writeFeedbackDetailCache(project.id, feedbackId, nextDetail);
      showToast("メモを保存しました");
    } catch (err) {
      setDetail(previous);
      showToast(err instanceof Error ? err.message : "メモを保存できませんでした", "danger");
    } finally {
      setBusyAction(null);
    }
  }

  async function confirmDelete() {
    if (!feedbackId) return;
    setBusyAction("delete");
    try {
      await removeFeedbackReport(project.id, feedbackId);
      showToast("フィードバックを削除しました");
      navigate(`/app/clip/projects/${project.id}/feedback`, { replace: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "削除できませんでした", "danger");
      setBusyAction(null);
    }
  }

  async function copyAiMarkdown() {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.markdown);
      showToast("フィードバック詳細をコピーしました");
    } catch {
      showToast("コピーできませんでした", "danger");
    }
  }

  if (loading && !detail) {
    return (
      <>
        <div className="clip-backbar">
          <Link className="page-back" to={`/app/clip/projects/${project.id}/feedback`}>
            <ArrowLeft size={16} aria-hidden="true" />
            フィードバック一覧
          </Link>
        </div>
        <div className="skel-stack" role="status" aria-busy="true">
          <span className="vh">フィードバック詳細を読み込んでいます</span>
          <Skeleton variant="heading" width="55%" />
          <Skeleton variant="card" />
        </div>
      </>
    );
  }

  if (error || !detail) {
    return (
      <>
        <div className="clip-backbar">
          <Link className="page-back" to={`/app/clip/projects/${project.id}/feedback`}>
            <ArrowLeft size={16} aria-hidden="true" />
            フィードバック一覧
          </Link>
        </div>
        <PageFetchError message={error ?? "フィードバックが見つかりません。"} onRetry={() => setAttempt((n) => n + 1)} />
      </>
    );
  }

  const { feedback, linkedIssue } = detail;
  const tagEntries = Object.entries(feedback.tags);
  const contextEntries = Object.entries(feedback.contexts);
  const versionText = formatReleaseVersion(feedback.gameVersion);

  return (
    <>
      <div className="clip-backbar">
        <Link className="page-back" to={`/app/clip/projects/${project.id}/feedback`}>
          <ArrowLeft size={16} aria-hidden="true" />
          フィードバック一覧
        </Link>
      </div>

      <div className="clip-head">
        <h1>フィードバック詳細</h1>
        <div className="clip-head__actions">
          {savingStatus && <SavingIndicator />}
          <Button
            variant="secondary"
            size="sm"
            aria-label="フィードバック内容を AI コピー"
            onClick={() => void copyAiMarkdown()}
          >
            <Copy size={15} aria-hidden="true" />
            AI コピー
          </Button>
          {canManage && feedback.status !== "resolved" && (
            <Button
              variant="primary"
              size="sm"
              disabled={savingStatus}
              busy={busyAction === "resolved"}
              onClick={() => void changeStatus("resolved")}
            >
              <CheckCircle size={15} aria-hidden="true" />
              解決済みにする
            </Button>
          )}
          {canManage && feedback.status !== "open" && (
            <Button
              variant={feedback.status === "resolved" ? "primary" : "secondary"}
              size="sm"
              disabled={savingStatus}
              busy={busyAction === "open"}
              onClick={() => void changeStatus("open")}
            >
              <ArrowCounterClockwise size={15} aria-hidden="true" />
              未解決に戻す
            </Button>
          )}
          {canManage && feedback.status !== "ignored" && (
            <Button
              variant="secondary"
              size="sm"
              disabled={savingStatus}
              busy={busyAction === "ignored"}
              onClick={() => void changeStatus("ignored")}
            >
              <EyeSlash size={15} aria-hidden="true" />
              無視
            </Button>
          )}
        </div>
        <div className="clip-head__meta">
          <span className="clip-state">
            <StatusDot state={feedbackDotState(feedback.status)} size="sm" />
            {ISSUE_STATUS_LABELS[feedback.status]}
          </span>
          <Tag>{ENGINE_LABELS[feedback.engine]}</Tag>
          {feedback.environment && <Tag tone="outline">{feedback.environment}</Tag>}
          {versionText && <span className="clip-num">{versionText}</span>}
        </div>
      </div>

      <div className="clip-split clip-split--original">
        <div className="clip-section">
          <h2>本文</h2>
          <div className="clip-card">
            <p className="clip-feedback-message">{feedback.message}</p>
          </div>

          <h2>受信情報</h2>
          <div className="clip-card">
            <dl className="clip-kv">
              <div>
                <dt>受信日時</dt>
                <dd className="clip-num">{formatDateTime(feedback.receivedAt)}</dd>
              </div>
              {feedback.contactName && (
                <div>
                  <dt>送信者</dt>
                  <dd>{feedback.contactName}</dd>
                </div>
              )}
              {feedback.contactEmail && (
                <div>
                  <dt>連絡先</dt>
                  <dd><code>{feedback.contactEmail}</code></dd>
                </div>
              )}
              {feedback.associatedEventId && (
                <div>
                  <dt>関連イベント</dt>
                  <dd><code className="clip-num">{feedback.associatedEventId}</code></dd>
                </div>
              )}
              {linkedIssue && (
                <div>
                  <dt>関連エラー</dt>
                  <dd>
                    <Link to={`/app/clip/projects/${project.id}/issues/${linkedIssue.id}`}>
                      {linkedIssue.plainTitle || linkedIssue.title}
                    </Link>
                  </dd>
                </div>
              )}
            </dl>
          </div>

          {tagEntries.length > 0 && (
            <>
              <h2>タグ</h2>
              <div className="clip-card">
                <ul className="clip-tag-list">
                  {tagEntries.map(([tagKey, tagValue]) => (
                    <li key={tagKey} title={`${tagKey}: ${tagValue}`}>
                      <Tag tone="outline">
                        <span>{tagKey}</span>
                        <span aria-hidden="true">: </span>
                        <code className="clip-num">{tagValue}</code>
                      </Tag>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}

          {contextEntries.length > 0 && (
            <>
              <h2>コンテキスト</h2>
              <div className="clip-card clip-custom-ctx-list">
                {contextEntries.map(([ctxName, ctxValue]) => {
                  const isRecord = Boolean(ctxValue && typeof ctxValue === "object" && !Array.isArray(ctxValue));
                  return (
                    <div key={ctxName} className="clip-custom-ctx-group">
                      <h3><code>{ctxName}</code></h3>
                      {isRecord ? (
                        <dl className="clip-kv">
                          {Object.entries(ctxValue as Record<string, unknown>).map(([k, v]) => (
                            <div key={k}>
                              <dt><code>{k}</code></dt>
                              <dd className="clip-num">
                                {v === null || v === undefined
                                  ? "—"
                                  : typeof v === "object"
                                    ? JSON.stringify(v)
                                    : String(v)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="clip-num">
                          {ctxValue === null || ctxValue === undefined
                            ? "—"
                            : typeof ctxValue === "object"
                              ? JSON.stringify(ctxValue)
                              : String(ctxValue)}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="clip-section">
          <h2>対応メモ</h2>
          <form className={`clip-card${busyAction === "note" ? " is-optimistic" : ""}`} onSubmit={(e) => void saveNote(e)}>
            <textarea
              aria-label="対応メモ"
              placeholder="確認状況や修正方針を記録"
              value={note}
              disabled={!canManage}
              onChange={(e) => {
                noteDirtyRef.current = true;
                setNote(e.target.value);
              }}
            />
            {canManage && (
              <div className="clip-actions">
                <Button variant="secondary" size="sm" type="submit" busy={busyAction === "note"}>
                  メモを保存
                </Button>
                {busyAction === "note" && <SavingIndicator />}
              </div>
            )}
          </form>
        </div>
      </div>

      {canManage && (
        <>
          <div className="clip-rule" />
          <div className="clip-danger">
            <Button
              variant="danger"
              size="sm"
              aria-label="このフィードバックを削除"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash size={15} aria-hidden="true" />
              削除
            </Button>
          </div>
          <Modal open={deleteOpen} title="フィードバックを削除" onClose={() => setDeleteOpen(false)}>
            <div className="clip-modal-stack form-stack">
              <Notice tone="danger">このフィードバックを削除します。元に戻せません。</Notice>
              <div className="clip-modal-actions form-actions">
                <Button variant="secondary" onClick={() => setDeleteOpen(false)}>キャンセル</Button>
                <Button variant="danger-solid" busy={busyAction === "delete"} onClick={() => void confirmDelete()}>
                  削除する
                </Button>
              </div>
            </div>
          </Modal>
        </>
      )}
    </>
  );
}
