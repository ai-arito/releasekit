import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Input, Modal, useUnsavedChanges } from "@service-arito/ui";
import { Trash } from "@phosphor-icons/react";
import { ConflictNotice, fetchLatestBanner, isBannerConflict, useOperationScope, type BannerConflict } from "./banner-dialog";
import { MediaPreview } from "./media-preview";
import { Notice } from "./notice";
import { ReauthNotice, RetryNotice } from "./reauth";
import { api, ApiClientError, errorMessage } from "../lib/api";
import { displayUrl, localeLabel } from "../lib/format";
import type { BannerTarget } from "../lib/banner-context";
import type { ManagedBanner } from "../lib/types";

export function DeleteDialog({ target, context, writable, expired, retry, onClose, onDeleted, onLatest }: {
  target: ManagedBanner | null;
  context: BannerTarget;
  writable: boolean; expired: boolean; retry: () => void;
  onClose: () => void;
  onDeleted: (bannerId: string) => void;
  onLatest: (bannerId: string, latest: ManagedBanner | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<BannerConflict | null>(null);
  const [retryAfterSignIn, setRetryAfterSignIn] = useState(false);
  const busyRef = useRef(false);
  const requests = useOperationScope((target?.id ?? 'none') + ':' + writable);
  useLayoutEffect(() => { busyRef.current = false; setBusy(false); }, [requests]);
  useUnsavedChanges(busy);
  useEffect(() => { setError(null); setConflict(null); setRetryAfterSignIn(false); }, [target]);
  function requestClose() { if (!busyRef.current) onClose(); }
  const defaultLocale = context.languages.find((language) => language.isDefault)?.locale;
  const primary = target ? target.variants.find((variant) => variant.locale === defaultLocale) ?? target.variants[0] : undefined;

  async function remove() {
    if (!target || !writable || busyRef.current || conflict || (target.name && name !== target.name)) return;
    busyRef.current = true;
    setBusy(true);
    const ticket = requests.begin();
    setError(null);
    try {
      const query = new URLSearchParams({ expectedUpdatedAt: String(target.updatedAt) });
      await api(`/banners/${target.id}?${query}`, { method: "DELETE", signal: ticket.signal });
      if (!ticket.current()) return;
      onDeleted(target.id);
      onClose();
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) { setRetryAfterSignIn(true); return; }
      if (!ticket.current()) return;
      if (isBannerConflict(caught)) setConflict("updated");
      else setError(errorMessage(caught));
    } finally {
      if (ticket.current()) { busyRef.current = false; setBusy(false); }
    }
  }

  async function reloadLatest() {
    if (!target || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const ticket = requests.begin();
    try {
      const latest = await fetchLatestBanner(context, target.id, ticket.signal);
      if (!ticket.current()) return;
      if (!latest) setConflict("deleted");
      onLatest(target.id, latest);
    } catch (caught) {
      if (ticket.current()) setError(errorMessage(caught));
    } finally {
      if (ticket.current()) { busyRef.current = false; setBusy(false); }
    }
  }

  useEffect(() => {
    if (!retryAfterSignIn || !writable) return;
    setRetryAfterSignIn(false);
    void remove();
  }, [retryAfterSignIn, writable]);

  const nameMismatch = Boolean(target?.name && name !== target.name);
  return (
    <Modal
      open={Boolean(target)}
      size="confirm"
      title={target?.name ? `${target.name}を削除しますか？` : "バナーを削除しますか？"}
      onClose={requestClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={requestClose}>キャンセル</Button>
          <Button variant="danger-solid" aria-describedby="banner-delete-impact" busy={busy} disabled={!writable || conflict !== null || nameMismatch} onClick={() => void remove()}>削除</Button>
        </>
      }
    >
      {!writable && (expired ? <ReauthNotice pendingAction={retryAfterSignIn ? "delete" : null} /> : <RetryNotice onRetry={retry} />)}
      {conflict && <ConflictNotice conflict={conflict} busy={busy} discardsInput={false} onReload={() => void reloadLatest()} />}
      {error && <Notice>{error}</Notice>}
      {target && primary && (
        <div className="delete-target">
          <div className="delete-target__media"><MediaPreview src={primary.previewUrl} mediaType={primary.mediaType} controls={false} /></div>
          <div className="delete-target__text">
            {target.name && <p className="delete-target__name" title={target.name}>{target.name}</p>}
            <p className="delete-target__destination" title={primary.destinationUrl}>{displayUrl(primary.destinationUrl)}</p>
            <ul className="locale-chips" aria-label="言語">{target.variants.map((variant) => <li key={variant.locale} title={localeLabel(variant.locale)}>{variant.locale}</li>)}</ul>
          </div>
        </div>
      )}
      <ul className="impacts"><li id="banner-delete-impact"><Trash size={16} aria-hidden="true" /><span>削除すると元に戻せません。公開 JSON からも消えます。</span></li></ul>
      {target?.name && (
        <div className="field">
          <label className="field__label" htmlFor="banner-delete-name">確認のため管理名を入力</label>
          <Input id="banner-delete-name" className="input" value={name} disabled={busy} autoComplete="off" onChange={event => setName(event.target.value)} />
        </div>
      )}
    </Modal>
  );
}
