import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Field, Modal, Textarea, useUnsavedChanges } from '@service-arito/ui';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { api, ApiClientError, errorMessage, jsonBody } from '../lib/api';
import { notePath, NOTE_BODY_MAX_LENGTH, type NoteTarget } from '../lib/notes';
import type { Note } from '../lib/types';
import { useOperationScope } from './banner-operations';
import { Notice } from './notice';
import { ReauthNotice, RetryNotice } from './reauth';

export function NoteDialog({ target, note, writable, expired, retry, onClose, onSaved }: {
  target: NoteTarget;
  note: Note | null;
  writable: boolean;
  expired: boolean;
  retry: () => void;
  onClose: () => void;
  onSaved: (note: Note | null) => void;
}) {
  const [original, setOriginal] = useState(note);
  const [body, setBody] = useState(note?.body ?? '');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const scope = useOperationScope(target.scope + ':' + target.id + ':' + writable);
  const [pendingSave, setPendingSave] = useState<'save' | 'delete' | null>(null);
  const formId = useId();
  const path = notePath(target);
  useLayoutEffect(() => { busyRef.current = false; setBusy(false); }, [scope]);
  useEffect(() => {
    if (!pendingSave || !writable) return;
    const remove = pendingSave === 'delete';
    setPendingSave(null);
    void save(null, remove);
  }, [pendingSave, writable]);
  const changed = body !== (original?.body ?? '');
  const close = useUnsavedChanges(changed || busy);
  async function reload() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); const ticket = scope.begin();
    try {
      const latest = await api<Note | null>(path, { signal: ticket.signal });
      if (!ticket.current()) return;
      setOriginal(latest); setBody(latest?.body ?? ''); setConflict(false); setError(null);
    } catch (caught) { if (ticket.current()) setError(errorMessage(caught)); }
    finally { if (ticket.current()) { busyRef.current = false; setBusy(false); } }
  }
  async function save(event: FormEvent | null, remove = false) {
    event?.preventDefault();
    if (busyRef.current || !writable || conflict) return;
    const value = remove ? '' : body;
    if ([...value.trim()].length > NOTE_BODY_MAX_LENGTH) {
      setError(`メモは${NOTE_BODY_MAX_LENGTH}文字以内で入力してください。`); return;
    }
    busyRef.current = true; setBusy(true); setError(null); const ticket = scope.begin();
    try {
      const saved = await api<Note | null>(path, {
        method: 'PUT',
        signal: ticket.signal,
        ...jsonBody({ body: value, expectedUpdatedAt: original?.updatedAt ?? null }),
      });
      if (ticket.current()) onSaved(saved);
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 401) { setPendingSave(remove ? 'delete' : 'save'); return; }
      if (ticket.current()) {
        if (caught instanceof ApiClientError && caught.code === 'NOTE_CONFLICT') { setConflict(true); setError(null); }
        else setError(errorMessage(caught));
      }
    }
    finally { if (ticket.current()) { busyRef.current = false; setBusy(false); } }
  }
  const requestClose = () => { if (!busyRef.current) close(onClose); };
  const pendingImpact = pendingSave === 'delete'
    ? '再ログイン後、メモを削除します。'
    : '入力を保持し、再ログイン後に保存します。';
  return <Modal open title="メモ" description={target.name} onClose={requestClose} footer={<>
    {original && <span className="modal__foot-start"><Button variant="ghost" disabled={busy || !writable || conflict} onClick={() => void save(null, true)}>メモを削除</Button></span>}
    <Button variant="secondary" disabled={busy} onClick={requestClose}>キャンセル</Button>
    <Button type="submit" form={formId} busy={busy} disabled={!writable || conflict || !changed}>保存</Button>
  </>}>
    <form id={formId} className="dialog-form note-form" onSubmit={event => void save(event)}>
      {!writable && (expired ? <ReauthNotice impact={pendingImpact} /> : <RetryNotice onRetry={retry} />)}
      {error && <Notice>{error}</Notice>}
      {conflict && <Notice title="別の操作で更新されています" actions={<Button variant="secondary" size="sm" busy={busy} aria-describedby="note-conflict-impact" onClick={() => void reload()}>最新のメモを読み込む</Button>}><p className="banner-impact" id="note-conflict-impact"><ArrowsClockwise size={16} aria-hidden="true" /><span className="banner-impact__copy">再読み込みで入力内容を破棄します。</span></p></Notice>}
      <Field label="内容">
        <Textarea
          className="textarea"
          value={body}
          rows={8}
          maxLength={NOTE_BODY_MAX_LENGTH}
          disabled={busy}
          onChange={event => setBody(event.target.value)}
        />
      </Field>
    </form>
  </Modal>;
}
