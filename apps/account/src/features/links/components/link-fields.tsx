import { Input } from "@service-arito/ui";
import { useId, useState } from "react";
import type { ManagedLink, Session } from "../lib/types";
import { CopyDestination } from "../../shared/inspector";
import { WorkSelect } from "./work-select";

type Work = Session["circles"][number]["works"][number];

function initialDraft(link?: ManagedLink, work?: Work | null) {
  return {
    destinationUrl: link?.destinationUrl ?? "",
    memo: link?.memo ?? "",
    workId: link?.work?.id ?? work?.id ?? "",
    forwardQuery: link?.forwardQuery ?? false,
  };
}

export function useLinkDraft(clear: () => void, link?: ManagedLink, work?: Work | null) {
  const [value, setValue] = useState(() => initialDraft(link, work));
  function change(patch: Partial<typeof value>) {
    setValue(current => ({ ...current, ...patch }));
    clear();
  }
  const original = initialDraft(link, work);
  const { destinationUrl, memo, workId, forwardQuery } = value;
  const dirty = destinationUrl !== original.destinationUrl || memo !== original.memo
    || workId !== original.workId || forwardQuery !== original.forwardQuery;
  const payload = {
    ...(destinationUrl.trim() !== original.destinationUrl ? { destinationUrl: destinationUrl.trim() } : {}),
    ...(forwardQuery !== original.forwardQuery ? { forwardQuery } : {}),
    ...(memo.trim() !== original.memo ? { memo: memo.trim() } : {}),
    ...(workId !== original.workId ? { workId: workId || null } : {}),
  };
  const redirectChanged = "destinationUrl" in payload || "forwardQuery" in payload;
  return { value, change, dirty, payload, redirectChanged, reset: () => change(original) };
}

export function LinkFields({ draft, works, link, disabled, inspector = false }: {
  draft: ReturnType<typeof useLinkDraft>;
  works: Work[];
  link?: ManagedLink;
  disabled: boolean;
  inspector?: boolean;
}) {
  const destId = useId();
  const destinationLabel = <label className="field__label" htmlFor={destId}>リンク先 URL</label>;
  const memoId = useId();
  const { destinationUrl, memo, workId } = draft.value;
  const unknownWork = link?.work && !works.some(item => item.id === link.work?.id);
  const selected = works.find(item => item.id === workId);
  return <>
    <div className="field">
      {inspector ? <div className="button-row">
        {destinationLabel}
        <CopyDestination label="リンク先 URL" url={destinationUrl.trim()} />
      </div> : destinationLabel}
      <Input id={destId} className="input" name={inspector ? undefined : "destinationUrl"}
        type="text" inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus={!inspector}
        required maxLength={2_048} placeholder={link ? undefined : "https://"} disabled={disabled}
        value={destinationUrl} onChange={event => draft.change({ destinationUrl: event.target.value })} />
    </div>
    <div className="field">
      <label className="field__label" htmlFor={memoId}>メモ <span className="field__opt">任意</span></label>
      <Input id={memoId} className="input" name={inspector ? undefined : "memo"} maxLength={200}
        placeholder={inspector ? "ストアページ・告知先など" : `例: ${selected?.name ?? "作品名"}：Steam ストアページ`}
        value={memo} disabled={disabled} onChange={event => draft.change({ memo: event.target.value })} />
    </div>
    {works.length > 0 && <div className="field">
      <span className="field__label" aria-hidden={inspector ? undefined : true}>作品</span>
      <WorkSelect works={works} unknownWork={unknownWork ? link?.work?.id : undefined} name={inspector ? undefined : "workId"}
        value={workId} disabled={disabled} onChange={workId => draft.change({ workId })} />
    </div>}
  </>;
}
