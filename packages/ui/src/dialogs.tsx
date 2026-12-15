import { BRAND_NAME } from "@service-arito/brand";
import { Heading } from '@astryxdesign/core/Heading';
import { Field, Input, Textarea } from './forms.js';
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Camera, Trash, WarningCircle } from "@phosphor-icons/react";
import type { LogoutScope } from "@service-arito/brand/contracts";
import { Modal } from "./modal.js";
import { Button, Notice } from "./primitives.js";
import { Tag, type TagTone } from "./content.js";
import { useToast } from "./toast.js";
export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  confirmLabel: string;
  danger?: boolean;
  requiredName?: string;
  impacts?: readonly string[];
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
};
export function ConfirmDialog({
  open,
  title,
  confirmLabel,
  danger = false,
  requiredName,
  impacts,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);
  async function submit() {
    if (
      pending.current ||
      (requiredName !== undefined && name !== requiredName)
    )
      return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作できませんでした。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const formId = useId();
  return (
    <Modal
      open={open}
      title={title}
      size="confirm"
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </Button>
          <Button
            type="submit"
            form={formId}
            variant={danger ? "danger-solid" : "primary"}
            busy={busy}
            disabled={requiredName !== undefined && name !== requiredName}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {impacts && (
          <ul className="impacts">
            {impacts.map((t) => (
              <li key={t}>
                <WarningCircle size={16} aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
        )}
        {requiredName !== undefined && (
          <Field label={requiredName}>
            <Input
              id={inputId}
              className="input"
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-label={`${requiredName}を入力して確認`}
            />
          </Field>
        )}
        {error && (
          <Notice announce tone="danger">
            {error}
          </Notice>
        )}
      </form>
    </Modal>
  );
}
export type LogoutDialogProps = {
  open: boolean;
  onClose: () => void;
  logout: (scope: LogoutScope) => Promise<void>;
  scopes?: readonly [LogoutScope, ...LogoutScope[]];
};
export function LogoutDialog({
  open,
  onClose,
  logout,
}: LogoutDialogProps) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  async function submit() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await logout("all");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "ログアウトできませんでした。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const formId = useId();
  return (
    <Modal
      open={open}
      title="ログアウト"
      size="sm"
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" form={formId} busy={busy}>
            ログアウト
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="logout-dialog__message">このブラウザーのすべての {BRAND_NAME} サービスからログアウトします。</p>
        {error && (
          <Notice announce tone="danger">
            {error}
          </Notice>
        )}
      </form>
    </Modal>
  );
}
export type FeedbackSubmission = { message: string; screenshot: Blob | null };
export type FeedbackDialogProps = {
  open: boolean;
  onClose: () => void;
  onSubmit: (feedback: FeedbackSubmission) => Promise<void>;
  captureScreenshot?: () => Promise<Blob>;
  notice?: ReactNode;
};
export function FeedbackDialog({
  open,
  onClose,
  onSubmit,
  captureScreenshot,
  notice,
}: FeedbackDialogProps) {
  const [message, setMessage] = useState("");
  const [screenshot, setScreenshot] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const { showToast } = useToast();
  useEffect(() => {
    if (open) {
      setMessage("");
      setScreenshot(null);
      setError(null);
    }
    return () => {
      generation.current++;
    };
  }, [open]);
  useEffect(() => {
    if (!screenshot) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(screenshot);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [screenshot]);
  async function capture() {
    if (!captureScreenshot || pending.current) return;
    const current = generation.current;
    setError(null);
    setCapturing(true);
    pending.current = true;
    try {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const blob = await captureScreenshot();
      if (current === generation.current) setScreenshot(blob);
    } catch (e) {
      if (current === generation.current)
        setError(
          e instanceof Error
            ? e.message
            : "スクリーンショットを撮れませんでした。",
        );
    } finally {
      pending.current = false;
      setCapturing(false);
    }
  }
  async function submit() {
    if (pending.current || !message.trim()) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ message: message.trim(), screenshot });
      onClose();
      showToast("送信しました");
    } catch (e) {
      setError(e instanceof Error ? e.message : "送信できませんでした。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const formId = useId();
  const messageId = useId();
  return (
    <Modal
      open={open && !capturing}
      title="不具合の報告・ご意見"
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" form={formId} busy={busy} disabled={!message.trim()}>
            送信
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="内容">
          <Textarea
            id={messageId}
            className="textarea"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            required
            rows={5}
            disabled={busy}
          />
        </Field>
        {preview ? (
          <div className="feedback-preview">
            <img src={preview} alt="添付するスクリーンショット" />
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setScreenshot(null)}
            >
              <Trash size={16} aria-hidden="true" />
              削除
            </Button>
          </div>
        ) : (
          captureScreenshot && (
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void capture()}
              >
                <Camera size={16} aria-hidden="true" />
                スクリーンショットを追加
              </Button>
            </div>
          )
        )}
        {notice && <div className="legal-notice">{notice}</div>}
        {error && (
          <Notice announce tone="danger">
            {error}
          </Notice>
        )}
      </form>
    </Modal>
  );
}
export type ChangelogEntry = {
  version: string;
  date: string;
  type?: string;
  tone?: TagTone;
  title?: string;
  body: ReactNode;
};
export type ChangelogModalProps = {
  open: boolean;
  currentVersion: string;
  entries: readonly ChangelogEntry[];
  onClose: () => void;
  loading?: boolean;
  error?: ReactNode;
  empty?: boolean;
  onRetry?: () => void;
};
export function ChangelogModal({
  open,
  currentVersion,
  entries,
  onClose,
  loading = false,
  error,
  empty = entries.length === 0,
  onRetry,
}: ChangelogModalProps) {
  return (
    // 読み込み中と読み込み後で大きさが変わらないよう、高さを固定した形で開く（本文は中でスクロールする）。
    <Modal open={open} title="更新履歴" tall onClose={onClose}>
      <div className="changelog__current">現在のバージョン <Tag tone="accent">v{currentVersion}</Tag></div>
      {loading ? <div role="status" className="changelog__status">読み込み中</div> : error ? <Notice announce tone="danger" actions={onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>再試行</Button>}>{error}</Notice> : empty ? <div className="changelog__status">更新履歴なし</div> :
      <ol className="changelog">
        {entries.map((e) => (
          <li key={e.version}>
            <div className="changelog__meta">
              <strong>v{e.version}</strong>
              {e.version === currentVersion && (
                <Tag tone="accent">ご利用中</Tag>
              )}
              {e.type && <Tag tone={e.tone}>{e.type}</Tag>}
              <time>{e.date}</time>
            </div>
            {e.title && <Heading level={3}>{e.title}</Heading>}
            <div>{e.body}</div>
          </li>
        ))}
      </ol>
      }
    </Modal>
  );
}
