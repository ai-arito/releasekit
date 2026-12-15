import { useEffect, useState } from "react";
import { Button, IconButton } from "@service-arito/ui";
import { NotePencil, PencilSimple, Plus } from "@phosphor-icons/react";
import { api, ApiClientError, errorMessage } from "../lib/api";
import { notePath, type NoteTarget } from "../lib/notes";
import type { Note } from "../lib/types";
import { useToast } from "../../../context/toast-context";
import { NoteDialog } from "./note-dialog";
import { Notice } from "./notice";

export function NoteSection({ target, label, writable, expired, retry }: {
  target: NoteTarget;
  label: string;
  writable: boolean;
  expired: boolean;
  retry: () => void;
}) {
  const { showToast } = useToast();
  const [note, setNote] = useState<Note | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const path = notePath(target);
  useEffect(() => {
    const controller = new AbortController();
    setNote(undefined);
    setError(null);
    api<Note | null>(path, { signal: controller.signal }).then(
      value => { if (!controller.signal.aborted) setNote(value); },
      caught => {
        if (controller.signal.aborted) return;
        if (caught instanceof ApiClientError && caught.status === 401) return;
        setError(errorMessage(caught));
      },
    );
    return () => controller.abort();
  }, [path, writable, attempt]);
  if (error) return <Notice actions={<Button variant="secondary" size="sm" onClick={() => setAttempt(value => value + 1)}>再試行</Button>}>{error}</Notice>;
  if (note === undefined || (!note && !writable)) return null;
  return <>
    {note ? (
      <section className="note" aria-label={label}>
        <div className="note__head">
          <NotePencil size={20} aria-hidden="true" />
          <span className="note__label">{label}</span>
          {writable && <IconButton label="メモを編集" title="編集" onClick={() => setOpen(true)}>
            <PencilSimple size={20} aria-hidden="true" />
          </IconButton>}
        </div>
        <p className="note__body">{note.body}</p>
      </section>
    ) : (
      <button type="button" className="note-chip" aria-label={`${label}を追加`} onClick={() => setOpen(true)}>
        <Plus size={14} aria-hidden="true" />
        <span>{label}</span>
      </button>
    )}
    {open && <NoteDialog
      target={target}
      note={note}
      writable={writable}
      expired={expired}
      retry={retry}
      onClose={() => setOpen(false)}
      onSaved={saved => {
        setNote(saved);
        setOpen(false);
        showToast(saved ? "保存しました。" : "メモを削除しました。");
      }}
    />}
  </>;
}
