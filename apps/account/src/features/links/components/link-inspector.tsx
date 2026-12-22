import { displayUrl } from "../lib/display-url";
import { useCopy } from "./manual-copy";
import { LinkFields, useLinkDraft } from "./link-fields";
import { Button, Checkbox, IconButton, Segments, Surface, Tag } from "@service-arito/ui";
import {
  ArrowSquareOut,
  CalendarBlank,
  Check,
  ClockCounterClockwise,
  Copy,
  Pause,
  Play,
  QrCode,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../lib/api";
import { errorMessage, jsonBody } from "../../../lib/api";
import { tokyoDateTime } from "../lib/tokyo-time";
import type { ManagedLink, Session, UpdatedLink } from "../lib/types";
import { Notice } from "./notice";
import { QrCodePanel } from "./lazy-qr";

type Work = Session["circles"][number]["works"][number];
export type LinkInspectorTab = "edit" | "qr" | "history";

export function LinkInspector({
  link,
  works,
  ready,
  editable,
  deletable,
  tab,
  onTabChange,
  onClose,
  onSchedule,
  onPause,
  onResume,
  onDelete,
  onSaved,
  onAuthenticationFailed,
  historyContent,
}: {
  link: ManagedLink;
  works: Work[];
  ready: boolean;
  editable: boolean;
  deletable: boolean;
  tab: LinkInspectorTab;
  onTabChange: (next: LinkInspectorTab) => void;
  onClose: () => void;
  onSchedule: () => void;
  onPause: () => void;
  onResume: () => void;
  onDelete: () => void;
  onSaved: (result: UpdatedLink, redirectChanged: boolean) => void;
  onAuthenticationFailed: (error: unknown) => void;
  historyContent: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { copied, copy } = useCopy(link.fixedUrl, () => setError("固定 URL をコピーできませんでした。"));
  const draft = useLinkDraft(() => setError(null), link);
  const { payload, redirectChanged } = draft;
  const dirty = Object.keys(payload).length > 0;
  useEffect(draft.reset, [link.id, link.updatedAt]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || !editable || !dirty || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<UpdatedLink>(`/links/${link.id}`, {
        method: "PATCH",
        ...jsonBody(payload),
      });
      onSaved(result, redirectChanged);
    } catch (caught) {
      setError(errorMessage(caught));
      onAuthenticationFailed(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Surface padding={0} className="panel link-inspector" aria-label="リンク詳細">
      <div className="link-inspector__head">
        <div className="link-inspector__title-wrap">
          <code className="link-inspector__fixed" title={link.fixedUrl}>
            {displayUrl(link.fixedUrl)}
          </code>
          {(link.suspended || link.paused || link.schedule) && (
            <div className="tags">
              {link.suspended && <Tag tone="danger">運営停止</Tag>}
              {link.paused && !link.suspended && <Tag tone="warning">一時停止中</Tag>}
              {link.schedule && (
                <Tag tone="outline">
                  <CalendarBlank size={12} aria-hidden="true" />
                  {tokyoDateTime(link.schedule.switched ? link.schedule.revertAt! : link.schedule.switchAt)}
                </Tag>
              )}
            </div>
          )}
        </div>
        <div className="link-inspector__head-actions">
          <IconButton
            label="インスペクタで固定 URL をコピー"
            title={copied ? "コピーしました" : "固定 URL をコピー"}
            onClick={() => void copy()}
          >
            {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          </IconButton>
          <a
            className="icon-btn"
            href={link.fixedUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="固定 URL を新しいタブで開く"
            title="開く"
          >
            <ArrowSquareOut size={16} aria-hidden="true" />
          </a>
          <IconButton label="詳細パネルを閉じる" title="閉じる" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      <div className="link-inspector__tabs" {...QrCodePanel.intent}>
        <Segments
          label="詳細表示"
          block
          value={tab}
          onChange={(value) => onTabChange(value as LinkInspectorTab)}
          options={[
            { id: "edit", label: editable ? "編集" : "詳細" },
            { id: "qr", label: "QR", icon: <QrCode size={15} aria-hidden="true" /> },
            { id: "history", label: "履歴", icon: <ClockCounterClockwise size={15} aria-hidden="true" /> },
          ]}
        />
      </div>

      <div className="link-inspector__body">
        {tab === "qr" ? (
          <QrCodePanel link={link} />
        ) : tab === "history" ? (
          historyContent
        ) : (
          <form className="link-inspector__form" onSubmit={(event) => void submit(event)}>
            <LinkFields inspector draft={draft} works={works} link={link} disabled={!editable || busy} />
            <Checkbox
              checked={draft.value.forwardQuery}
              disabled={!editable || busy}
              onChange={event => draft.change({ forwardQuery: event.target.checked })}
            >
              <span className="check__text">クエリを引き継ぐ</span>
            </Checkbox>
            {error && <Notice>{error}</Notice>}
            {editable && (
              <div className="link-inspector__save-row">
                <Button type="submit" size="sm" disabled={!ready || !dirty} busy={busy}>
                  保存
                </Button>
                <Button type="button" variant="secondary" size="sm" disabled={!ready || busy} onClick={onSchedule}>
                  <CalendarBlank size={15} aria-hidden="true" />
                  {link.schedule ? "予約を確認" : "切替予約"}
                </Button>
              </div>
            )}
            {(editable || deletable) && (
              <div className="link-inspector__util-row">
                {editable && (
                  link.paused ? (
                    <Button type="button" variant="ghost" size="sm" disabled={!ready || link.suspended || busy} onClick={onResume}>
                      <Play size={15} aria-hidden="true" />再開
                    </Button>
                  ) : (
                    <Button type="button" variant="ghost" size="sm" disabled={!ready || busy} onClick={onPause}>
                      <Pause size={15} aria-hidden="true" />一時停止
                    </Button>
                  )
                )}
                {deletable && (
                  <Button type="button" variant="danger" size="sm" disabled={!ready || busy} onClick={onDelete}>
                    <Trash size={15} aria-hidden="true" />削除
                  </Button>
                )}
              </div>
            )}
          </form>
        )}
      </div>
    </Surface>
  );
}
