import { useCopyWithToast, useDisclosure } from "../shared/hooks";
import { DetailRow } from "../shared/controls";
import { feedbackReports } from "./lib/api";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Copy, Trash } from "@phosphor-icons/react";
import { SavingIndicator, Tag } from "@service-arito/ui";
import {
  ENGINE_LABELS,
  formatReleaseVersion,
  type IssueStatus,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { Button, ConfirmAction } from "./components/ui";
import { DetailMetadata, DetailStatus, useDetailEditor } from "./detail-editor";
import { removeFeedbackReport } from "./lib/api";
import { formatDateTime } from "./lib/format";
import type { DomainProject } from "./lib/session";

type FeedbackDetailProps = {
  project: DomainProject;
  embedded?: boolean;
  feedbackIdProp?: string;
  listStatus?: IssueStatus;
  bulkSaving?: boolean;
  onStatusChanged?: (id: string, next: IssueStatus) => void;
  onDeleted?: (id: string) => void;
  onClose?: () => void;
};

export function FeedbackDetailView({
  project, embedded, feedbackIdProp, listStatus, bulkSaving, onStatusChanged, onDeleted, onClose,
}: FeedbackDetailProps) {
  const route = useParams();
  const feedbackId = feedbackIdProp ?? route.feedbackId;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const copyText = useCopyWithToast();
  const canManage = project.permissions.includes("clip.manage");

  const { detail, busyAction, setBusyAction, savingStatus, noteForm, statusButtons, fallback } =
    useDetailEditor(feedbackReports, project.id, feedbackId, onStatusChanged, listStatus);
  const deleteDialog = useDisclosure();

  async function confirmDelete() {
    if (!feedbackId || bulkSaving || busyAction) return;
    setBusyAction("delete");
    try {
      await removeFeedbackReport(project.id, feedbackId);
      showToast("フィードバックを削除しました");
      if (onDeleted) return onDeleted(feedbackId);
      navigate(`/app/clip/projects/${project.id}/feedback`, { replace: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "削除できませんでした", "danger");
      setBusyAction(null);
    }
  }

  const listPath = `/app/clip/projects/${project.id}/feedback`;
  const backbar = embedded ? (
    <div className="clip-inspector-top">
      <Link to={`${listPath}/${feedbackId}`}>詳細ページを開く</Link>
      <Button variant="ghost" size="sm" onClick={onClose}>閉じる</Button>
    </div>
  ) : (
    <div className="clip-backbar">
      <Link className="page-back" to={listPath}>
        <ArrowLeft size={16} aria-hidden="true" />
        フィードバック一覧
      </Link>
    </div>
  );

  if (!detail) return <>{backbar}{fallback}</>;

  const { feedback, linkedIssue } = detail;
  const tagEntries = Object.entries(feedback.tags);
  const contextEntries = Object.entries(feedback.contexts);
  const versionText = formatReleaseVersion(feedback.gameVersion);

  return (
    <>
      {backbar}

      <div className="clip-head">
        {embedded ? <h2 className="clip-inspector-title">フィードバック詳細</h2> : <h1>フィードバック詳細</h1>}
        <div className="clip-head__actions">
          {savingStatus && <SavingIndicator />}
          <Button
            variant="secondary"
            size="sm"
            aria-label="フィードバック内容を AI コピー"
            onClick={() => void copyText("フィードバック詳細", detail.markdown)}
          >
            <Copy size={15} aria-hidden="true" />
            AI コピー
          </Button>
          {canManage && statusButtons(feedback.status, bulkSaving || busyAction !== null)}
        </div>
        <div className="clip-head__meta">
          <DetailStatus status={feedback.status} />
          <Tag>{ENGINE_LABELS[feedback.engine]}</Tag>
          {feedback.environment && <Tag tone="outline">{feedback.environment}</Tag>}
          {versionText && <span className="clip-num">{versionText}</span>}
        </div>
      </div>

      <div className={embedded ? "clip-split clip-split--embedded" : "clip-split clip-split--original"}>
        <div className="clip-section">
          <h2>受信情報</h2>
          <div className="clip-card">
            <dl className="clip-kv">
              <DetailRow label="受信日時" className="clip-num">{formatDateTime(feedback.receivedAt)}</DetailRow>
              {([
                ["送信者", feedback.contactName],
                ["連絡先", feedback.contactEmail],
                ["関連イベント", feedback.associatedEventId],
              ] as const).map(([label, value]) => value && (
                <DetailRow key={label} label={label}>
                  <button type="button" className="clip-contact-copy" aria-label={`${label}をコピー`}
                    onClick={() => void copyText(label, value)}>
                    {value} <Copy size={14} aria-hidden="true" />
                  </button>
                </DetailRow>
              ))}
              {linkedIssue && (
                <DetailRow label="関連エラー">
                  <Link to={`/app/clip/projects/${project.id}/issues/${linkedIssue.id}`}>
                    {linkedIssue.plainTitle || linkedIssue.title}
                  </Link>
                </DetailRow>
              )}
            </dl>
          </div>

          <h2>本文</h2>
          <div className="clip-card">
            <p className="clip-feedback-message">{feedback.message}</p>
          </div>

          <DetailMetadata tags={tagEntries} contexts={contextEntries} />
        </div>

        <div className="clip-section">
          <h2>対応メモ</h2>
          {noteForm(canManage)}
        </div>
      </div>

      {canManage && (
        <>
          <div className="clip-rule" />
          <div className="clip-danger">
            <Button
              variant="danger"
              size="sm"
              disabled={bulkSaving || busyAction !== null}
              aria-label="このフィードバックを削除"
              onClick={deleteDialog.show}
            >
              <Trash size={15} aria-hidden="true" />
              削除
            </Button>
          </div>
          <ConfirmAction {...deleteDialog.props} title="フィードバックを削除"
            busy={busyAction === "delete"} disabled={bulkSaving} onConfirm={confirmDelete}>
            このフィードバックを削除します。元に戻せません。
          </ConfirmAction>
        </>
      )}
    </>
  );
}
