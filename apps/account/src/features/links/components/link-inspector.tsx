import { WorkSelect } from "./work-select";
import { Button, Checkbox, IconButton, Input, Segments, Surface, Tag } from "@service-arito/ui";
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
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { api, errorMessage, jsonBody } from "../lib/api";
import { tokyoDateTime } from "../lib/tokyo-time";
import type { ManagedLink, Session, UpdatedLink } from "../lib/types";
import { Notice } from "./notice";
import { QrCodePanel } from "./qr-code";

type Work = Session["circles"][number]["works"][number];
export type LinkInspectorTab = "edit" | "qr" | "history";

const displayUrl = (url: string) => url.replace(/^https?:\/\//u, "");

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
  const [destination, setDestination] = useState(link.destinationUrl);
  const [memo, setMemo] = useState(link.memo);
  const [workId, setWorkId] = useState(link.work?.id ?? "");
  const [forwardQuery, setForwardQuery] = useState(link.forwardQuery);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const destId = useId();
  const memoId = useId();

  useEffect(() => {
    setDestination(link.destinationUrl);
    setMemo(link.memo);
    setWorkId(link.work?.id ?? "");
    setForwardQuery(link.forwardQuery);
    setError(null);
  }, [link.id, link.updatedAt]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_600);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyFixedUrl() {
    try {
      await navigator.clipboard.writeText(link.fixedUrl);
      setCopied(true);
    } catch {
      setError("固定 URL をコピーできませんでした。");
    }
  }

  const dirty =
    destination.trim() !== link.destinationUrl
    || memo.trim() !== link.memo
    || workId !== (link.work?.id ?? "")
    || forwardQuery !== link.forwardQuery;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || !editable || !dirty || busy) return;
    const nextMemo = memo.trim();
    const nextDestination = destination.trim();
    const payload = {
      ...(nextDestination !== link.destinationUrl ? { destinationUrl: nextDestination } : {}),
      ...(forwardQuery !== link.forwardQuery ? { forwardQuery } : {}),
      ...(nextMemo !== link.memo ? { memo: nextMemo } : {}),
      ...(workId !== (link.work?.id ?? "") ? { workId: workId || null } : {}),
    };
    const redirectChanged = "destinationUrl" in payload || "forwardQuery" in payload;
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

  const unknownWork = link.work && !works.some((item) => item.id === link.work?.id);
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
            onClick={() => void copyFixedUrl()}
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

      <div className="link-inspector__tabs">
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
            <div className="field">
              <label className="field__label" htmlFor={destId}>リンク先 URL</label>
              <Input
                id={destId}
                className="input"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={2_048}
                value={destination}
                disabled={!editable || busy}
                onChange={(event) => { setDestination(event.target.value); setError(null); }}
              />
            </div>
            <div className="field">
              <label className="field__label" htmlFor={memoId}>
                メモ <span className="field__opt">任意</span>
              </label>
              <Input
                id={memoId}
                className="input"
                maxLength={200}
                value={memo}
                disabled={!editable || busy}
                placeholder="ストアページ・告知先など"
                onChange={(event) => { setMemo(event.target.value); setError(null); }}
              />
            </div>
            {works.length > 0 && (
              <div className="field">
                <span className="field__label">作品</span>
                <WorkSelect
                  works={works}
                  unknownWork={unknownWork ? link.work!.id : undefined}
                  value={workId}
                  disabled={!editable || busy}
                  onChange={(value) => { setWorkId(value); setError(null); }}
                />
              </div>
            )}
            <Checkbox
              checked={forwardQuery}
              disabled={!editable || busy}
              onChange={(event) => { setForwardQuery(event.target.checked); setError(null); }}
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
