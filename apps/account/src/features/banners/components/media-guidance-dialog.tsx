import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Modal, Segments, useUnsavedChanges } from '@service-arito/ui';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { api, ApiClientError, errorMessage, jsonBody } from '../lib/api';
import type { MediaGuidance, ManagedWork } from '../lib/types';
import type { BannerTarget } from '../lib/banner-context';
import { useOperationScope } from './banner-operations';
import { Notice } from './notice';
import { ReauthNotice, RetryNotice } from './reauth';

export function MediaGuidanceDialog({ target, writable, expired, retry, onClose, onSaved }: {
  target: BannerTarget; writable: boolean; expired: boolean; retry: () => void; onClose: () => void;
  onSaved: (guidance: MediaGuidance | null) => void;
}) {
  const [original, setOriginal] = useState(target.mediaGuidance);
  const [mode, setMode] = useState<'pixels' | 'ratio'>(original?.mode ?? 'pixels');
  const [width, setWidth] = useState(original ? String(original.width) : '');
  const [height, setHeight] = useState(original ? String(original.height) : '');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false); const busyRef = useRef(false);
  const scope = useOperationScope(target.id + ':' + writable);
  const [pendingSave, setPendingSave] = useState<'save' | 'clear' | null>(null);
  const formId = useId();
  useLayoutEffect(() => { busyRef.current = false; setBusy(false); }, [scope]);
  useEffect(() => {
    if (!pendingSave || !writable) return;
    const clear = pendingSave === 'clear';
    setPendingSave(null);
    void save(null, clear);
  }, [pendingSave, writable]);
  const changed = mode !== (original?.mode ?? 'pixels') || width !== (original ? String(original.width) : '') || height !== (original ? String(original.height) : '');
  const close = useUnsavedChanges(changed || busy);
  async function reload() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); const ticket = scope.begin();
    try {
      const works = await api<ManagedWork[]>('/works', { signal: ticket.signal });
      if (!ticket.current()) return;
      const work = works.find(work => work.id === target.id);
      if (!work) throw new Error('この作品を利用できません。画面を閉じて権限を確認してください。');
      const next = work.mediaGuidance;
      setOriginal(next); setMode(next?.mode ?? 'pixels'); setWidth(next ? String(next.width) : ''); setHeight(next ? String(next.height) : ''); setConflict(false); setError(null);
    } catch (caught) { if (ticket.current()) setError(errorMessage(caught)); }
    finally { if (ticket.current()) { busyRef.current = false; setBusy(false); } }
  }
  async function save(event: FormEvent | null, clear = false) {
    event?.preventDefault();
    if (busyRef.current || !writable || conflict) return;
    if (!clear && (!/^\d+$/.test(width) || !/^\d+$/.test(height) || Number(width) < 1 || Number(height) < 1 || Number(width) > 10000 || Number(height) > 10000)) {
      setError('幅と高さは1から10000の整数で入力してください。'); return;
    }
    busyRef.current = true; setBusy(true); setError(null); const ticket = scope.begin();
    try {
      const guidance = await api<MediaGuidance | null>(`/works/${encodeURIComponent(target.id)}/media-guidance`, {
        method: 'PUT', signal: ticket.signal, ...jsonBody({guidance: clear ? null : {mode, width:Number(width), height:Number(height)}, expectedUpdatedAt:original?.updatedAt ?? null}),
      });
      if (ticket.current()) onSaved(guidance);
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) { setPendingSave(clear ? 'clear' : 'save'); return; }
      if (ticket.current()) {
        if (caught instanceof ApiClientError && caught.code === 'GUIDANCE_CONFLICT') { setConflict(true); setError(null); }
        else setError(errorMessage(caught));
      }
    }
    finally { if (ticket.current()) { busyRef.current = false; setBusy(false); } }
  }
  const requestClose = () => { if (!busyRef.current) close(onClose); };
  return <Modal open title="素材の推奨サイズ" description={target.name} onClose={requestClose} footer={<>
    {original && <span className="modal__foot-start"><Button variant="ghost" disabled={busy || !writable || conflict} onClick={() => void save(null, true)}>推奨設定を解除</Button></span>}
    <Button variant="secondary" disabled={busy} onClick={requestClose}>キャンセル</Button>
    <Button type="submit" form={formId} busy={busy} disabled={!writable || conflict || !changed}>保存</Button>
  </>}>
    <form id={formId} className="dialog-form guidance-form" onSubmit={event => void save(event)}>
      {!writable && (expired ? <ReauthNotice pendingAction={pendingSave} /> : <RetryNotice onRetry={retry} />)}
      {error && <Notice>{error}</Notice>}
      {conflict && <Notice title="別の操作で更新されています" actions={<Button variant="secondary" size="sm" busy={busy} aria-describedby="guidance-conflict-impact" onClick={() => void reload()}>最新の設定を読み込む</Button>}><p className="banner-impact" id="guidance-conflict-impact"><ArrowsClockwise size={16} aria-hidden="true" /><span className="banner-impact__copy">再読み込みで入力内容を破棄します。</span></p></Notice>}
      <Segments label="推奨サイズの種類" block value={mode} disabled={busy} options={[{ id: 'pixels', label: 'ピクセル寸法' }, { id: 'ratio', label: '比率' }]} onChange={value => setMode(value as 'pixels' | 'ratio')} />
      <div className="grid-2">
        <div className="field"><label className="field__label" htmlFor="guidance-width">幅{mode === 'pixels' ? '（px）' : '（比）'}</label><input id="guidance-width" className="input" type="number" min="1" max="10000" step="1" required value={width} disabled={busy} onChange={event => setWidth(event.target.value)} /></div>
        <div className="field"><label className="field__label" htmlFor="guidance-height">高さ{mode === 'pixels' ? '（px）' : '（比）'}</label><input id="guidance-height" className="input" type="number" min="1" max="10000" step="1" required value={height} disabled={busy} onChange={event => setHeight(event.target.value)} /></div>
      </div>
    </form>
  </Modal>;
}
