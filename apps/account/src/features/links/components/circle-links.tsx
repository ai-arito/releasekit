import { WorkSelect } from "./work-select";
import { SUPPORT_EMAIL } from "@service-arito/brand/contracts";
import { contextSearch, getService, MOBILE_SHELL_QUERY } from "@service-arito/brand";
import { forwardedLocation } from "@service-arito/li1-core/browser";
import { Button, Checkbox, ConfirmDialog, EmptyState, IconButton, Input, Modal, Notice as SharedNotice, PageHeading, ServiceGlyph, Skeleton, Tag, useListKeyboardShortcuts, useNavigationGuard, useToast, useUnsavedChanges } from "@service-arito/ui";
import { ArrowCounterClockwise, ArrowRight, ArrowSquareOut, Books, CalendarBlank, Check, CheckCircle, ClockCounterClockwise, Copy, DotsThree, LinkBreak, MagnifyingGlass, Pause, PencilSimple, Play, Plus, QrCode, Trash, X } from "@phosphor-icons/react";
import { Link, useBlocker } from "react-router-dom";
import { cloneElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { api, errorMessage, jsonBody } from "../lib/api";
import { confirmBlockedEditorNavigation, shouldBlockDirtyEditPop } from "../lib/editor-navigation";
import type { ListView } from "../lib/list-view";
import { absoluteTime, relativeTime } from "../lib/time";
import { fromTokyoInput, toTokyoInput, tokyoDateTime } from "../lib/tokyo-time";
import type { CirclePage, LinkHistory, LinkHistoryEntry, LinkSchedule, ManagedLink, Session, UpdatedLink } from "../lib/types";
import { LinkAssist } from "./link-assist";
import { LinkInspector, type LinkInspectorTab } from "./link-inspector";
import { ManualCopy } from "./manual-copy";
import { Notice } from "./notice";
import { QrCodeDialog } from "./qr-code";

type Circle = Session["circles"][number];
type Work = Circle["works"][number];

type BulkAction = { action: "pause" | "resume" | "delete" } | { action: "set_work"; workId: string | null };
type BulkResult = { updatedLinks: ManagedLink[]; deletedIds: string[]; skippedIds: string[] };

type Props = {
  selectionKey: string;
  circle: Circle; work: Work | null; links: ManagedLink[] | null; ready: boolean; refetching: boolean;
  query: string; draftQuery: string; source: ListView["source"]; revision: number; aiSearch: boolean;
  headingActions: ReactNode; filters: ReactNode; count: ReactNode; pagination: ReactNode;
  searchRef: React.RefObject<HTMLInputElement | null>; search: ReactNode; permissionNotice: ReactNode;
  onSearch: (query: string) => void; onChanged: () => void;
  onPatchSnapshot: (updater: (current: CirclePage) => CirclePage) => void;
  onAuthenticationFailed: (error: unknown) => void;
  onSelectWork: (workId: string) => void;
  withoutWork: boolean;
};

function useMutation(onAuthenticationFailed: Props["onAuthenticationFailed"]) {
  const alive = useRef(true);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function run<T>(operation: () => Promise<T>, apply: (result: T) => void) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(null);
    try { const result = await operation(); if (alive.current) apply(result); }
    catch (caught) { if (alive.current) { setError(errorMessage(caught)); onAuthenticationFailed(caught); } }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  return { busy, error, run, clear: () => setError(null) };
}

function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_600);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    setFailed(false);
    try { await navigator.clipboard.writeText(text); setCopied(true); }
    catch { setFailed(true); }
  }
  return { copied, failed, copy };
}

const displayUrl = (url: string) => url.replace(/^https?:\/\//u, "");

const URL_TAIL = 40;
const NAME_TAIL = 6;

function urlParts(url: string): [string, string] {
  const text = displayUrl(url);
  const pathEnd = text.search(/[?#]/u) === -1 ? text.length : text.search(/[?#]/u);
  const slash = text.lastIndexOf("/", pathEnd - (text[pathEnd - 1] === "/" ? 2 : 1));
  const start = Math.max(slash > 0 ? slash : pathEnd, text.length - URL_TAIL);
  return [text.slice(0, start), text.slice(start)];
}

function MiddleTruncated({ parts: [head, tail] }: { parts: [string, string] }) {
  return <span className="truncate-middle"><span className="truncate-middle__head">{head}</span><span className="truncate-middle__tail">{tail}</span></span>;
}

const SUSPENDED_EXPLANATION = `リンク先が利用規約の禁止事項にあたるため、運営者がこの固定 URL の転送を止めています。編集しても再開しません。お問い合わせは ${SUPPORT_EMAIL} へ`;

const PUBLISH_DELAY = "公開 URL への反映は通常5分以内です";
const PAUSED_EFFECT = "固定 URL を開くと一時停止の案内（503）が表示されます";

type Undoable = { linkId: string; code: string; previous: string };

export function CircleLinks({
  circle, work, links, ready: pageReady, selectionKey, refetching, query, draftQuery, source, revision, aiSearch,
  headingActions, filters, count, pagination, searchRef, search, permissionNotice,
  onSearch, onChanged, onPatchSnapshot, onAuthenticationFailed, onSelectWork, withoutWork,
}: Props) {
  const { showToast } = useToast();
  const guard = useNavigationGuard();
  const closeCreate = () => guard.confirm(() => setCreating(false));
  const closeEdit = () => guard.confirm(() => setEditing(null));
  const closeSchedule = () => guard.confirm(() => setScheduling(null));
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ManagedLink | null>(null);
  const [deleting, setDeleting] = useState<ManagedLink | null>(null);
  const [created, setCreated] = useState<ManagedLink | null>(null);
  const [qr, setQr] = useState<ManagedLink | null>(null);
  const [undoable, setUndoable] = useState<Undoable | null>(null);
  const [history, setHistory] = useState<ManagedLink | null>(null);
  const [scheduling, setScheduling] = useState<ManagedLink | null>(null);
  const [pausing, setPausing] = useState<ManagedLink | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<LinkInspectorTab>("edit");
  const isMobile = useIsMobileShell();
  const can = (permission: string) => circle.permissions.some(value => value === permission);
  const viewable = can("link.view");
  const workIds = useMemo(() => new Set(circle.works.map(item => item.id)), [circle.works]);
  const selectable = viewable && (can("link.update") || can("link.delete"));
  const [checked, setChecked] = useState(new Set<string>());
  const anchor = useRef<string | null>(null);
  const [bulkDialog, setBulkDialog] = useState<"delete" | "work" | null>(null);
  const [bulkWork, setBulkWork] = useState("");
  const [pending, setPending] = useState<Map<string, ManagedLink | null> | null>(null);
  const ready = pageReady && !pending;
  const currentLinks = (links ?? []).filter(link => link.circle.id === circle.id);
  const visibleLinks = currentLinks.flatMap(link => pending?.has(link.id) ? pending.get(link.id) ?? [] : link);
  const selected = selectable ? currentLinks.filter(link => checked.has(link.id)) : [];
  const all = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = selected.length > 0 && selected.length < currentLinks.length;
  });
  function clearSelection() {
    setChecked(new Set());
    anchor.current = null;
    setBulkDialog(null);
  }
  useLayoutEffect(clearSelection, [selectionKey, selectable]);
  function toggle(index: number, shift: boolean, value: boolean) {
    const from = shift ? visibleLinks.findIndex(item => item.id === anchor.current) : -1;
    const start = from < 0 ? index : from;
    const next = new Set(checked);
    for (const item of visibleLinks.slice(Math.min(start, index), Math.max(start, index) + 1)) {
      if (value) next.add(item.id);
      else next.delete(item.id);
    }
    anchor.current = visibleLinks[index]!.id;
    setChecked(next);
  }
  function checkboxKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape") return;
    shortcuts.clearActive();
    clearSelection();
  }

  async function applyBulk(change: BulkAction) {
    if (!ready || !selected.length) return;
    const preview = new Map<string, ManagedLink | null>();
    const updatedAt = Date.now();
    for (const link of selected) {
      if (link.suspended || (change.action === "delete" && link.source !== "manual")) continue;
      if (change.action === "delete") preview.set(link.id, null);
      else if (change.action === "set_work") {
        preview.set(link.id, { ...link, updatedAt, work: circle.works.find(item => item.id === change.workId) ?? null });
      } else preview.set(link.id, { ...link, updatedAt, paused: change.action === "pause" });
    }
    setPending(preview);
    clearSelection();
    let applied = 0;
    try {
      for (let i = 0; i < selected.length; i += 50) {
        const linkIds = selected.slice(i, i + 50).map(link => link.id);
        const { updatedLinks, deletedIds } = await api<BulkResult>("/links/bulk", {
          method: "POST", ...jsonBody({ circleId: circle.id, linkIds, ...change }),
        });
        applied += updatedLinks.length + deletedIds.length;
        const updates = new Map(updatedLinks.map(link => [link.id, link]));
        onPatchSnapshot(current => {
          const kept = current.links.filter(link => !deletedIds.includes(link.id));
          return { ...current, links: kept.map(link => updates.get(link.id) ?? link),
            total: current.total - (current.links.length - kept.length) };
        });
        if (created && deletedIds.includes(created.id)) setCreated(null);
        if (undoable && deletedIds.includes(undoable.linkId)) setUndoable(null);
      }
      if (applied < selected.length) showToast(`${selected.length - applied}件は変更できませんでした。`, "danger");
      else showToast(`${applied}件を${change.action === "delete" ? "削除" : "更新"}しました。`);
    } catch (caught) {
      showToast((applied ? `${applied}件を処理しました。` : "") + errorMessage(caught), "danger");
      onAuthenticationFailed(caught);
    } finally {
      setPending(null);
      onChanged();
    }
  }
  const isTrueEmpty = viewable && links !== null && visibleLinks.length === 0 && !query && source === "all" && !withoutWork;
  const inspectedLink = !isMobile && inspectedId !== "__closed__"
    ? (visibleLinks.find(item => item.id === (inspectedId ?? created?.id)) ?? visibleLinks[0] ?? null)
    : null;
  function inspectLink(target: ManagedLink, nextTab: LinkInspectorTab = "edit") {
    setInspectedId(target.id);
    setInspectorTab(nextTab);
  }
  function resumeLink(target: ManagedLink) {
    if (!ready) return;
    const before = target;
    replaceLink({ ...target, paused: false });
    void api<ManagedLink>(`/links/${target.id}/pause`, { method: "PATCH", ...jsonBody({ paused: false }) })
      .then(updated => { replaceLink(updated); showToast("転送を再開しました。"); onChanged(); })
      .catch(caught => { replaceLink(before); showToast(errorMessage(caught), "danger"); onAuthenticationFailed(caught); });
  }
  useEffect(() => { if (!can("link.create")) setCreating(false); }, [circle]);
  useEffect(() => { if (!can("link.delete")) setDeleting(null); }, [circle]);
  useEffect(() => { if (!can("link.update")) { setEditing(null); setUndoable(null); setScheduling(null); setPausing(null); } }, [circle]);
  useEffect(() => { if (!viewable) setHistory(null); }, [circle]);

  function replaceLink(updated: ManagedLink) {
    onPatchSnapshot(current => ({
      ...current,
      links: current.links.map(item => item.id === updated.id ? updated : item),
    }));
  }

  function saved(result: UpdatedLink, meta: { redirectChanged: boolean; fromHistory?: boolean }) {
    setEditing(null); setHistory(null);
    replaceLink(result);
    if (meta.fromHistory) {
      showToast(`このリンク先に戻しました。${PUBLISH_DELAY}。`);
    } else if (result.previousDestinationUrl !== result.destinationUrl) {
      setUndoable({ linkId: result.id, code: result.code, previous: result.previousDestinationUrl });
      showToast(`リンク先を保存しました。${PUBLISH_DELAY}。`);
    } else if (meta.redirectChanged) {
      showToast(`保存しました。${PUBLISH_DELAY}。`);
    } else {
      showToast("保存しました。");
    }
    onChanged();
  }

  function openScheduleFromEdit(target: ManagedLink) {
    guard.confirm(() => {
      setEditing(null);
      setScheduling(target);
    });
  }

  const shortcuts = useListKeyboardShortcuts({
    items: visibleLinks,
    onEscape: clearSelection,
    disabled: !ready || !viewable,
    onFocusSearch: isTrueEmpty ? undefined : () => searchRef.current?.focus(),
    onCreate: can("link.create") ? () => setCreating(true) : undefined,
    onOpen: isMobile && !can("link.update") ? undefined : index => {
      const link = visibleLinks[index];
      if (!link) return;
      if (isMobile) setEditing(link);
      else guard.confirm(() => inspectLink(link));
    },
  });

  return <>
    {shortcuts.helpModal}
    {selected.length > 0 && <>
      <div className="links-bulk-bar" role="group" aria-label="一括操作">
        <strong>{selected.length}件選択</strong>
        {can("link.update") && <>
          <Button size="sm" variant="secondary" disabled={!ready} onClick={() => applyBulk({ action: "pause" })}>一時停止</Button>
          <Button size="sm" variant="secondary" disabled={!ready} onClick={() => applyBulk({ action: "resume" })}>再開</Button>
          <Button size="sm" variant="secondary" disabled={!ready} onClick={() => { setBulkWork(""); setBulkDialog("work"); }}>作品を変更</Button>
        </>}
        {can("link.delete") && <Button size="sm" variant="danger" disabled={!ready} onClick={() => setBulkDialog("delete")}>削除</Button>}
        <Button size="sm" variant="ghost" onClick={clearSelection}>解除</Button>
      </div>
      {bulkDialog === "work" && can("link.update") && <Modal open title="作品を変更" onClose={() => setBulkDialog(null)} footer={<>
        <Button variant="secondary" onClick={() => setBulkDialog(null)}>キャンセル</Button>
        <Button disabled={!ready} onClick={() => applyBulk({ action: "set_work", workId: bulkWork || null })}>適用</Button>
      </>}>
        <Field label="作品">
          <select value={bulkWork} onChange={event => setBulkWork(event.target.value)}>
            <option value="">作品未設定</option>
            {circle.works.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </Field>
      </Modal>}
      <ConfirmDialog open={bulkDialog === "delete" && can("link.delete")} title={`${selected.length}件のリンクを削除しますか？`}
        confirmLabel="削除" danger impacts={["削除は元に戻せません", PUBLISH_DELAY]}
        onClose={() => setBulkDialog(null)} onConfirm={() => applyBulk({ action: "delete" })} />
    </>}
    <PageHeading title="リンク" actions={!isTrueEmpty && (headingActions || can("link.create")) ? <>
      {headingActions}
      {can("link.create") && <Button disabled={!ready} aria-label="リンクを作成" title="リンクを作成" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />作成</Button>}
    </> : undefined} />
    {permissionNotice}
    {created && <CreatedNotice link={created} onQr={() => setQr(created)} onDismiss={() => setCreated(null)} />}
    {viewable && <section className={`li1-list${refetching ? " is-refetching" : ""}`} aria-busy={!ready || undefined}>
      {!isTrueEmpty && <>
        <div className="link-toolbar link-toolbar--single">
          {selectable && visibleLinks.length > 0 && <label className="links-select-all">
            <input type="checkbox" ref={all} checked={selected.length === visibleLinks.length} disabled={!ready}
              onKeyDown={checkboxKey} onChange={event => {
                anchor.current = null;
                setChecked(new Set(event.target.checked ? visibleLinks.map(link => link.id) : []));
              }} />
            すべて選択
          </label>}
          {search}{filters}{count}</div>
        {aiSearch && <LinkAssist key={`${circle.id}:${revision}`} circleId={circle.id} workId={work?.id ?? null} query={draftQuery} onShowInList={onSearch} onAuthenticationFailed={onAuthenticationFailed} />}
      </>}
      {links !== null && visibleLinks.length === 0
        ? <EmptyState title={query || source !== "all" ? "一致するリンクがありません" : work ? "この作品のリンクはまだありません" : withoutWork ? "作品を紐付けていないリンクはありません" : "リンクはまだありません"}
            icon={query || source !== "all" ? <MagnifyingGlass size={24} aria-hidden="true" /> : <LinkBreak size={24} aria-hidden="true" />}
            actions={isTrueEmpty && can("link.create") && <Button disabled={!ready} aria-label="リンクを作成" title="リンクを作成" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />作成</Button>} />
      : <div className={inspectedLink ? "li1-split" : undefined}>
        <div className="link-table" aria-busy={!ready}>
          {links === null ? <SkeletonRows />
            : <ul ref={shortcuts.listRef} className="link-table__rows" aria-label="リンク">{visibleLinks.map((link, index) => <LinkRow mobile={isMobile} key={`${link.id}:${link.updatedAt}`} link={link} ready={ready} showWork={!work}
              checkbox={selectable && <input className="link-check" type="checkbox" aria-label={`${link.fixedUrl}を選択`}
                checked={checked.has(link.id)} disabled={!ready} onKeyDown={checkboxKey}
                onChange={event => toggle(index, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey, event.target.checked)} />}
              selected={inspectedLink?.id === link.id}
              highlighted={link.id === created?.id} undoable={undoable?.linkId === link.id ? undoable : null}
              editable={can("link.update")} deletable={can("link.delete")}
              onSelect={() => inspectLink(link, inspectorTab)}
              onEdit={() => isMobile ? setEditing(link) : inspectLink(link, "edit")}
              onDelete={() => setDeleting(link)}
              onQr={() => isMobile ? setQr(link) : inspectLink(link, "qr")}
              onSelectWork={link.work && workIds.has(link.work.id) ? () => onSelectWork(link.work!.id) : null}
              onHistory={() => isMobile ? setHistory(link) : inspectLink(link, "history")}
              onSchedule={() => setScheduling(link)} onPause={() => setPausing(link)}
              onOptimisticPatch={replaceLink}
              onResumed={updated => { replaceLink(updated); showToast("転送を再開しました。"); onChanged(); }}
              onUndone={updated => { setUndoable(null); replaceLink(updated); showToast(`リンク先を元に戻しました。${PUBLISH_DELAY}。`); onChanged(); }}
              onUndoDismissed={() => setUndoable(null)} onAuthenticationFailed={onAuthenticationFailed} />)}</ul>}
        </div>
        {inspectedLink && (
          <LinkInspector
            key={inspectedLink.id}
            link={inspectedLink}
            works={circle.works}
            ready={ready}
            editable={can("link.update")}
            deletable={can("link.delete")}
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectedId("__closed__")}
            onSchedule={() => setScheduling(inspectedLink)}
            onPause={() => setPausing(inspectedLink)}
            onResume={() => resumeLink(inspectedLink)}
            onDelete={() => setDeleting(inspectedLink)}
            onSaved={(result, redirectChanged) => saved(result, { redirectChanged })}
            onAuthenticationFailed={onAuthenticationFailed}
            historyContent={
              <HistoryPanel
                key={inspectedLink.id + inspectedLink.updatedAt}
                link={inspectedLink}
                works={circle.works}
                restorable={can("link.update")}
                ready={ready}
                onAuthenticationFailed={onAuthenticationFailed}
                onRestored={result => saved(result, { redirectChanged: true, fromHistory: true })}
              />
            }
          />
        )}
      </div>}
      {!isTrueEmpty && pagination}
    </section>}
    {creating && can("link.create") && <CreateDialog circle={circle} work={work} ready={ready} onClose={closeCreate} onAuthenticationFailed={onAuthenticationFailed}
      onCreated={link => {
        setCreating(false);
        setCreated(link);
        setInspectedId(link.id);
        setInspectorTab("qr");
        onPatchSnapshot(current => ({
          ...current,
          links: [link, ...current.links.filter(item => item.id !== link.id)],
          total: current.total + 1,
        }));
        showToast("固定 URL を発行しました。");
        onChanged();
      }} />}
    {editing && can("link.update") && <EditDialog key={editing.id} link={editing} works={circle.works} ready={ready} onClose={closeEdit}
      onOpenSchedule={() => openScheduleFromEdit(editing)}
      onAuthenticationFailed={onAuthenticationFailed} onSaved={(result, redirectChanged) => saved(result, { redirectChanged })}
      onUnchanged={() => { setEditing(null); showToast("変更はありません。", "info"); }} />}
    <ConfirmDialog open={Boolean(deleting && can("link.delete"))} title="リンクを削除しますか？" confirmLabel="削除" danger requiredName={deleting?.code}
      impacts={deleting ? [deleting.fixedUrl, ...(deleting.memo ? [deleting.memo] : []), deleting.destinationUrl, "削除は元に戻せません", PUBLISH_DELAY] : []}
      onClose={() => setDeleting(null)} onConfirm={async () => {
        if (!deleting || !ready) throw new Error("一覧を更新してから再試行してください");
        const target = deleting;
        onPatchSnapshot(current => ({
          ...current,
          links: current.links.filter(item => item.id !== target.id),
          total: Math.max(0, current.total - 1),
        }));
        try {
          await api(`/links/${target.id}`, { method: "DELETE" });
          if (created?.id === target.id) setCreated(null);
          if (undoable?.linkId === target.id) setUndoable(null);
          if (qr?.id === target.id) setQr(null);
          showToast("リンクを削除しました。"); onChanged();
        } catch (caught) {
          onChanged();
          onAuthenticationFailed(caught);
          throw caught;
        }
      }} />
    {qr && <QrCodeDialog key={qr.id} link={qr} onClose={() => setQr(null)} />}
    <Modal open={history !== null && viewable} title="変更履歴" onClose={() => setHistory(null)}>
      {history && <HistoryPanel key={history.id} link={history} works={circle.works} restorable={can("link.update")} ready={ready}
        onAuthenticationFailed={onAuthenticationFailed} onRestored={result => saved(result, { redirectChanged: true, fromHistory: true })} />}
    </Modal>
    {scheduling && can("link.update") && <ScheduleDialog key={scheduling.id} link={scheduling} ready={ready} onClose={closeSchedule}
      onAuthenticationFailed={onAuthenticationFailed} onSaved={(updated, message) => { setScheduling(null); replaceLink(updated); showToast(message); onChanged(); }} />}
    {pausing && can("link.update") && <PauseDialog key={pausing.id} link={pausing} ready={ready} onClose={() => setPausing(null)}
      onAuthenticationFailed={onAuthenticationFailed} onPaused={updated => { setPausing(null); replaceLink(updated); showToast(`一時停止しました。${PUBLISH_DELAY}。`); onChanged(); }} />}
  </>;
}

function CreatedNotice({ link, onQr, onDismiss }: { link: ManagedLink; onQr: () => void; onDismiss: () => void }) {
  const { copied, failed, copy } = useCopy(link.fixedUrl);
  return <div className="result-panel" role="status">
    <CheckCircle size={20} className="result-panel__icon" aria-hidden="true" />
    <div className="result-panel__body">
      <span className="vh">固定 URL を発行しました。</span>
      <b>{displayUrl(link.fixedUrl)}</b>
      {failed && <><small className="copy-error">コピーできませんでした。</small><ManualCopy url={link.fixedUrl} /></>}
    </div>
    <div className="result-panel__actions">
      <Button variant="secondary" size="sm" aria-label="QR コードを表示" title="QR コードを表示" onClick={onQr}><QrCode size={16} aria-hidden="true" />QR</Button>
      <Button size="sm" aria-label={copied ? "固定 URL をコピー済" : "固定 URL をコピー"} title={copied ? "コピー済" : "固定 URL をコピー"} onClick={() => void copy()}>
        {copied ? <><Check size={16} aria-hidden="true" />コピー済</> : <><Copy size={16} aria-hidden="true" />コピー</>}
      </Button>
      <span className="vh" role="status" aria-live="polite">{copied ? "コピーしました" : ""}</span>
    </div>
    <IconButton label="閉じる" title="閉じる" onClick={onDismiss}><X size={20} aria-hidden="true" /></IconButton>
  </div>;
}

function SkeletonRows() {
  return <ul className="link-table__rows" aria-hidden="true">{[0, 1, 2, 3].map(index => <li key={index} className="link-row link-row--skeleton">
    <span className="link-row__status"><span className="vdot vdot--empty" /></span>
    <div className="link-row__main">
      <div className="link-row__route">
        <Skeleton variant="text" width={116} height={14} />
        <Skeleton variant="text" width="48%" height={14} />
      </div>
    </div>
    <div className="link-row__actions">{[0, 1, 2, 3].map(action => <span key={action} className="icon-btn" />)}</div>
  </li>)}</ul>;
}

function LinkRow({ checkbox, mobile, link, ready, showWork, selected, highlighted, undoable, editable, deletable, onSelect, onEdit, onDelete, onQr, onSelectWork, onHistory, onSchedule, onPause, onOptimisticPatch, onResumed, onUndone, onUndoDismissed, onAuthenticationFailed }: {
  checkbox: ReactNode; mobile: boolean; link: ManagedLink; ready: boolean; showWork: boolean; selected: boolean; highlighted: boolean; undoable: Undoable | null; editable: boolean; deletable: boolean;
  onSelect: () => void; onEdit: () => void; onDelete: () => void; onQr: () => void; onSelectWork: (() => void) | null;
  onHistory: () => void; onSchedule: () => void; onPause: () => void;
  onOptimisticPatch: (updated: ManagedLink) => void;
  onResumed: (updated: ManagedLink) => void; onUndone: (updated: UpdatedLink) => void; onUndoDismissed: () => void;
  onAuthenticationFailed: Props["onAuthenticationFailed"];
}) {
  const { copied, failed: copyFailed, copy } = useCopy(link.fixedUrl);
  const mutation = useMutation(onAuthenticationFailed);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (highlighted) row.current?.scrollIntoView({ block: "nearest" }); }, [highlighted]);
  function undo(previous: string) {
    if (!ready) return;
    const before = link;
    onOptimisticPatch({ ...link, destinationUrl: previous });
    void mutation.run(
      async () => {
        try { return await api<UpdatedLink>(`/links/${link.id}`, { method: "PATCH", ...jsonBody({ destinationUrl: previous }) }); }
        catch (caught) { onOptimisticPatch(before); throw caught; }
      },
      onUndone,
    );
  }
  function resume() {
    if (!ready) return;
    const before = link;
    onOptimisticPatch({ ...link, paused: false });
    void mutation.run(
      async () => {
        try { return await api<ManagedLink>(`/links/${link.id}/pause`, { method: "PATCH", ...jsonBody({ paused: false }) }); }
        catch (caught) { onOptimisticPatch(before); throw caught; }
      },
      onResumed,
    );
  }
  const error = mutation.error ?? (copyFailed ? "固定 URL をコピーできませんでした。" : null);
  const workName = link.work ? link.work.name ?? "閲覧できない作品" : null;
  const statusKind = link.suspended
    ? "danger"
    : link.paused
      ? "paused"
      : link.schedule
        ? "scheduled"
        : "active";
  const statusTitle = link.suspended
    ? "運営者が停止中"
    : link.paused
      ? `一時停止中（${PAUSED_EFFECT}）`
      : link.schedule
        ? `${scheduleSummary(link.schedule)}（日本時間）`
        : "転送中";
  const hasMeta = Boolean(
    link.memo ||
    link.source !== "manual" ||
    link.schedule ||
    (showWork && workName),
  );
  const shortLabel = displayUrl(link.fixedUrl);
  return <li tabIndex={-1} ref={row} className={`link-row${selected ? " is-selected" : ""}${highlighted ? " link-row--new" : ""}${mutation.busy ? " is-optimistic" : ""}`} data-link-status={statusKind}
    onClick={(event) => {
      if ((event.target as HTMLElement).closest("a, button, input, [role='menuitem'], [role='menu']")) return;
      onSelect();
    }}>
    {checkbox}
    <span className="link-row__status" title={statusTitle}>
      <span className={`vdot vdot--${statusKind}`} aria-hidden="true" />
      <span className="vh">{statusTitle}</span>
    </span>
    <div className="link-row__main">
      <div className="link-row__route">
        <button
          type="button"
          className="link-row__short"
          title={`${link.fixedUrl}（クリックでコピー）`}
          aria-label={`${link.fixedUrl} をコピー`}
          onClick={() => void copy()}
        >
          <span>{shortLabel}</span>
        </button>
        <ArrowRight size={14} className="link-row__arrow" aria-hidden="true" />
        <a
          className="cell-link"
          href={link.destinationUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={link.destinationUrl}
        >
          <MiddleTruncated parts={urlParts(link.destinationUrl)} />
        </a>
        <time className="vh" dateTime={new Date(link.updatedAt).toISOString()} title={`${absoluteTime(link.updatedAt)}に更新`}>
          <span className="vh">最終更新 </span>{relativeTime(link.updatedAt)}
        </time>
        <span className="vh" role="status">{copied ? "コピーしました" : ""}</span>
      </div>
      {hasMeta && (
        <div className="link-row__meta">
          {link.memo && <span className="link-row__memo" title={link.memo}>{link.memo}</span>}
          {showWork && workName && (onSelectWork
            ? <button type="button" className="work-chip" aria-label={`${workName}で絞り込む`} title={`${workName}（この作品で絞り込む）`} onClick={onSelectWork}><Books size={13} aria-hidden="true" /><WorkName name={workName} /></button>
            : <span className="work-chip" title={workName}><Books size={13} aria-hidden="true" /><WorkName name={workName} /></span>)}
          {link.source !== "manual" && (
            <Link
              className="link-row__badge"
              to={`${link.source === "banner" ? "/app/banners" : "/app/changelogs"}${contextSearch({ circleId: link.circle.id, ...(link.work ? { workId: link.work.id } : {}) }, "account")}`}
              aria-label={`${getService(link.source).name} で発行`}
              title={`${getService(link.source).name} で発行`}
            >
              <ServiceGlyph icon={getService(link.source).icon} size={14} />
            </Link>
          )}
          {link.schedule && (
            editable && ready
              ? <button type="button" className="link-row__badge" title={`${scheduleSummary(link.schedule)}（日本時間・クリックして変更）`} aria-label={`${scheduleSummary(link.schedule)}（切替予約を開く）`} onClick={onSchedule}><CalendarBlank size={14} aria-hidden="true" /></button>
              : <span className="link-row__badge" title={`${scheduleSummary(link.schedule)}（日本時間）`}><CalendarBlank size={14} aria-hidden="true" /><span className="vh">{scheduleSummary(link.schedule)}</span></span>
          )}
        </div>
      )}
      {undoable && <div className="undo-bar">
        <ClockCounterClockwise size={14} aria-hidden="true" />
        <span className="undo-bar__url"><span className="vh">変更前: </span>{undoable.previous}</span>
        <Button variant="ghost" size="sm" disabled={!ready} busy={mutation.busy} onClick={() => undo(undoable.previous)}><ArrowCounterClockwise size={16} aria-hidden="true" />元に戻す</Button>
        <IconButton label="変更前の表示を閉じる" title="閉じる" onClick={onUndoDismissed}><X size={16} aria-hidden="true" /></IconButton>
      </div>}
    </div>
    <div className="link-row__actions">
      <IconButton
        label={`${shortLabel} をコピー`}
        title={copied ? "コピーしました" : "固定 URL をコピー"}
        onClick={() => void copy()}
      >
        {copied ? <Check size={18} className="is-copied" aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      </IconButton>
      <IconButton label="QR コード" title="QR コード" onClick={onQr}>
        <QrCode size={18} aria-hidden="true" />
      </IconButton>
      {editable && (
        <IconButton label="編集" title="編集" disabled={!ready} onClick={onEdit}>
          <PencilSimple size={18} aria-hidden="true" />
        </IconButton>
      )}
      <RowMenu mobile={mobile} label={`${shortLabel} の操作`} title={shortLabel} items={[
        { key: "open", label: "開く", icon: <ArrowSquareOut size={18} aria-hidden="true" />, href: link.fixedUrl, external: true },
        ...(editable ? [
          { key: "schedule", label: link.schedule ? "予約を確認" : "切替予約", icon: <CalendarBlank size={18} aria-hidden="true" />, disabled: !ready, onSelect: onSchedule },
        ] : []),
        { key: "history", label: "変更履歴", icon: <ClockCounterClockwise size={18} aria-hidden="true" />, onSelect: onHistory },
        ...(editable ? [
          link.paused
            ? { key: "resume", label: "再開", icon: <Play size={18} aria-hidden="true" />, disabled: !ready || link.suspended, onSelect: resume }
            : { key: "pause", label: "一時停止", icon: <Pause size={18} aria-hidden="true" />, disabled: !ready, onSelect: onPause },
        ] : []),
        ...(deletable ? [
          { key: "delete", label: "削除", icon: <Trash size={18} aria-hidden="true" />, danger: true, separator: true, disabled: !ready, onSelect: onDelete },
        ] : []),
      ]} />
    </div>
    {error && <div className="link-row__error"><Notice>{error}</Notice>
      {copyFailed && <ManualCopy url={link.fixedUrl} />}
    </div>}
  </li>;
}

function WorkName({ name }: { name: string }) {
  const chars = [...name];
  return <MiddleTruncated parts={chars.length > NAME_TAIL * 2 ? [chars.slice(0, -NAME_TAIL).join(""), chars.slice(-NAME_TAIL).join("")] : [name, ""]} />;
}

const POPOVER_GAP = 4;
const VIEWPORT_MARGIN = 8;

function useIsMobileShell(): boolean {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia(MOBILE_SHELL_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(MOBILE_SHELL_QUERY);
    const update = () => setMobile(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  return mobile;
}

function useDismissOnOutside(open: boolean, inside: Array<{ current: HTMLElement | null }>, dismiss: () => void, closeOnScroll = true) {
  useEffect(() => {
    if (!open) return;
    function pointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!inside.some(element => element.current?.contains(target))) dismiss();
    }
    document.addEventListener("pointerdown", pointerDown);
    if (closeOnScroll) {
      window.addEventListener("scroll", dismiss, true);
      window.addEventListener("resize", dismiss);
    }
    return () => {
      document.removeEventListener("pointerdown", pointerDown);
      if (closeOnScroll) {
        window.removeEventListener("scroll", dismiss, true);
        window.removeEventListener("resize", dismiss);
      }
    };
  }, [open, closeOnScroll]);
}

type MenuItem = { key: string; label: string; icon: ReactNode; href?: string; external?: boolean; danger?: boolean; separator?: boolean; disabled?: boolean; onSelect?: () => void };

function RowMenu({ mobile, label, title, items }: { mobile: boolean; label: string; title: string; items: MenuItem[] }) {
  const sheetTitleId = useId();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const isOpen = Boolean(anchor);
  useDismissOnOutside(isOpen && !mobile, [trigger, menu], () => setAnchor(null), true);
  useEffect(() => {
    if (!isOpen || !mobile) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prevOverflow; };
  }, [isOpen, mobile]);
  useLayoutEffect(() => {
    if (!anchor || mobile || !menu.current) { setPosition(null); return; }
    const height = menu.current.getBoundingClientRect().height;
    const below = anchor.bottom + POPOVER_GAP;
    const above = anchor.top - POPOVER_GAP - height;
    setPosition({
      top: below + height > window.innerHeight - VIEWPORT_MARGIN && above >= VIEWPORT_MARGIN ? above : below,
      right: window.innerWidth - anchor.right,
    });
  }, [anchor, mobile]);
  useEffect(() => {
    if (!isOpen) return;
    if (mobile || position) {
      menu.current?.querySelector<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")?.focus({ preventScroll: true });
    }
  }, [isOpen, mobile, position]);
  function setOpen(open: boolean) { setAnchor(open ? trigger.current!.getBoundingClientRect() : null); }
  function toggle() { setOpen(!isOpen); }
  function close() { setOpen(false); trigger.current?.focus(); }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") {
      if (!mobile) { setOpen(false); return; }
      const focusable = [...menu.current!.querySelectorAll<HTMLElement>('button:not([disabled]):not([aria-disabled="true"]), a[href]')];
      if (focusable.length === 0) return;
      const current = focusable.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      const next = event.shiftKey
        ? (current <= 0 ? focusable.length - 1 : current - 1)
        : (current === -1 || current >= focusable.length - 1 ? 0 : current + 1);
      focusable[next]?.focus();
      return;
    }
    const enabled = [...menu.current!.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")];
    if (enabled.length === 0) return;
    const index = enabled.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") { event.preventDefault(); enabled[(index + 1) % enabled.length]?.focus(); }
    if (event.key === "ArrowUp") { event.preventDefault(); enabled[(index - 1 + enabled.length) % enabled.length]?.focus(); }
  }
  const menuItems = isOpen && items.map(item => <div key={item.key} className={item.separator ? "row-menu__group-sep" : undefined}>
    {item.href
      ? <a className="menu__item" role="menuitem" href={item.href} target={item.external ? "_blank" : undefined} rel={item.external ? "noopener noreferrer" : undefined} onClick={() => setOpen(false)}>{item.icon}{item.label}</a>
      : <button type="button" className={`menu__item${item.danger ? " menu__item--danger" : ""}`} role="menuitem"
        aria-disabled={item.disabled || undefined} onClick={() => { if (item.disabled) return; setOpen(false); item.onSelect?.(); }}>{item.icon}{item.label}</button>}
  </div>);
  return <>
    <button ref={trigger} type="button" className="icon-btn row-menu__trigger" aria-label={label} title="操作" aria-haspopup={mobile ? "dialog" : "menu"} aria-expanded={isOpen} onClick={toggle}>
      <DotsThree size={20} weight="bold" aria-hidden="true" />
    </button>
    {isOpen && mobile && <div className="drawer-scrim row-menu-scrim" onClick={close} aria-hidden="true" />}
    {isOpen && (mobile ? (
      <div ref={menu} className="row-menu row-menu--sheet" role="dialog" aria-modal="true" aria-labelledby={sheetTitleId} onKeyDown={key}>
        <div className="sheet-head">
          <span id={sheetTitleId} className="row-menu__sheet-title">{title}</span>
          <IconButton label="閉じる" onClick={close}><X size={20} aria-hidden="true" /></IconButton>
        </div>
        <div className="row-menu__list" role="menu" aria-label={label}>{menuItems}</div>
      </div>
    ) : (
      <div ref={menu} className="row-menu" role="menu" aria-label={label}
        style={position ?? { visibility: "hidden", top: 0, right: 0 }} onKeyDown={key}>
        {menuItems}
      </div>
    ))}
  </>;
}

const memoPlaceholder = (workName: string | undefined) => `例: ${workName ?? "作品名"}：Steam ストアページ`;

function Field({ label, children }: { label: ReactNode; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return <div className="field"><label className="field__label" htmlFor={id}>{label}</label>{cloneElement(children, { id })}</div>;
}

function PublishDelayNotice({ children = `${PUBLISH_DELAY}。` }: { children?: ReactNode }) {
  return <SharedNotice icon={<ClockCounterClockwise size={20} aria-hidden="true" />}>{children}</SharedNotice>;
}

function ForwardQueryField({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  const helpId = useId();
  return <div className="field">
    <Checkbox name="forwardQuery" aria-describedby={helpId} checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)}>
      <span className="check__text">クエリを引き継ぐ</span>
    </Checkbox>
    <p id={helpId} className="field__hint">オン：固定 URL のクエリをリンク先へ追加。同じ名前はリンク先の値を優先。オフ：固定 URL のクエリを破棄。</p>
  </div>;
}

function CreateDialog({ circle, work, ready, onClose, onCreated, onAuthenticationFailed }: {
  circle: Circle; work: Work | null; ready: boolean; onClose: () => void; onCreated: (link: ManagedLink) => void; onAuthenticationFailed: Props["onAuthenticationFailed"];
}) {
  const formId = useId();
  const [destination, setDestination] = useState("");
  const [memo, setMemo] = useState("");
  const [workId, setWorkId] = useState(work?.id ?? "");
  const [forwardQuery, setForwardQuery] = useState(false);
  const mutation = useMutation(onAuthenticationFailed);
  useUnsavedChanges(Boolean(destination || memo || forwardQuery || workId !== (work?.id ?? "")));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    void mutation.run(() => api<ManagedLink>("/links", { method: "POST", ...jsonBody({
      circleId: circle.id, destinationUrl: destination, memo: memo.trim(), forwardQuery, ...(workId ? { workId } : {}),
    }) }), onCreated);
  }
  return <Modal open title="リンクを作成" onClose={onClose} footer={<>
    <Button variant="secondary" onClick={onClose}>キャンセル</Button>
    <Button type="submit" form={formId} disabled={!ready} busy={mutation.busy}>作成</Button>
  </>}>
    <form id={formId} className="dialog-form" onSubmit={submit}>
      <Field label="リンク先 URL">
        <Input className="input" name="destinationUrl" type="text" inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus required maxLength={2_048}
          placeholder="https://" value={destination} disabled={mutation.busy} onChange={event => { setDestination(event.target.value); mutation.clear(); }} />
      </Field>
      <Field label={<>メモ <span className="field__opt">任意</span></>}>
        <Input className="input" name="memo" maxLength={200} value={memo} disabled={mutation.busy} placeholder={memoPlaceholder(circle.works.find(item => item.id === workId)?.name)}
          onChange={event => { setMemo(event.target.value); mutation.clear(); }} />
      </Field>
      {circle.works.length > 0 && <div className="field">
        <span className="field__label" aria-hidden="true">作品</span>
        <WorkSelect works={circle.works} name="workId" value={workId} disabled={mutation.busy}
          onChange={value => { setWorkId(value); mutation.clear(); }} />
      </div>}
      <details className="advanced-details">
        <summary className="advanced-details__summary">詳細設定</summary>
        <div className="advanced-details__body">
          <ForwardQueryField checked={forwardQuery} disabled={mutation.busy}
            onChange={checked => { setForwardQuery(checked); mutation.clear(); }} />
        </div>
      </details>
      {mutation.error && <Notice>{mutation.error}</Notice>}
    </form>
  </Modal>;
}

function EditDialog({ link, works, ready, onClose, onOpenSchedule, onSaved, onUnchanged, onAuthenticationFailed }: {
  link: ManagedLink; works: Work[]; ready: boolean; onClose: () => void; onOpenSchedule: () => void;
  onSaved: (result: UpdatedLink, redirectChanged: boolean) => void;
  onUnchanged: () => void; onAuthenticationFailed: Props["onAuthenticationFailed"];
}) {
  const formId = useId();
  const [destination, setDestination] = useState(link.destinationUrl);
  const [memo, setMemo] = useState(link.memo);
  const [workId, setWorkId] = useState(link.work?.id ?? "");
  const [forwardQuery, setForwardQuery] = useState(link.forwardQuery);
  const mutation = useMutation(onAuthenticationFailed);
  const dirty = memo !== link.memo || workId !== (link.work?.id ?? "") || destination !== link.destinationUrl || forwardQuery !== link.forwardQuery;
  const confirm = useUnsavedChanges(dirty);
  const blocker = useBlocker(({ historyAction }) => shouldBlockDirtyEditPop(dirty, historyAction));
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (mutation.busy) {
      blocker.reset();
      return;
    }
    confirmBlockedEditorNavigation(blocker, confirm);
  }, [blocker.state, mutation.busy, confirm]);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    const nextMemo = memo.trim();
    const nextDestination = destination.trim();
    const payload = {
      ...(nextDestination !== link.destinationUrl ? { destinationUrl: nextDestination } : {}),
      ...(forwardQuery !== link.forwardQuery ? { forwardQuery } : {}),
      ...(nextMemo !== link.memo ? { memo: nextMemo } : {}),
      ...(workId !== (link.work?.id ?? "") ? { workId: workId || null } : {}),
    };
    if (Object.keys(payload).length === 0) { onUnchanged(); return; }
    const redirectChanged = "destinationUrl" in payload || "forwardQuery" in payload;
    void mutation.run(
      () => api<UpdatedLink>(`/links/${link.id}`, { method: "PATCH", ...jsonBody(payload) }),
      result => onSaved(result, redirectChanged),
    );
  }
  const unknownWork = link.work && !works.some(item => item.id === link.work?.id);
  return <Modal open title="リンクを編集" onClose={onClose} footer={<>
    <div className="modal__foot-start">
      <Button variant="ghost" type="button" disabled={!ready || mutation.busy} onClick={onOpenSchedule}>
        <CalendarBlank size={16} aria-hidden="true" />{link.schedule ? "切替の予約を確認" : "切替を予約"}
      </Button>
    </div>
    <Button variant="secondary" onClick={onClose}>キャンセル</Button>
    <Button type="submit" form={formId} disabled={!ready} busy={mutation.busy}>保存</Button>
  </>}>
    <form id={formId} className="dialog-form" onSubmit={submit}>
      <div className="link-fixed">{displayUrl(link.fixedUrl)}</div>
      {link.suspended && <Notice>{SUSPENDED_EXPLANATION}</Notice>}
      {(link.paused || link.schedule) && <div className="tags">
        {link.paused && <Tag tone="outline"><Pause size={12} aria-hidden="true" />一時停止中</Tag>}
        {link.schedule && <ScheduleTag schedule={link.schedule} onClick={ready ? onOpenSchedule : undefined} />}
      </div>}
      <Field label="リンク先 URL">
        <Input className="input" name="destinationUrl" type="text" inputMode="url" autoCapitalize="none" spellCheck={false} autoFocus required maxLength={2_048}
          value={destination} disabled={mutation.busy} onChange={event => { setDestination(event.target.value); mutation.clear(); }} />
      </Field>
      <Field label={<>メモ <span className="field__opt">任意</span></>}>
        <Input className="input" name="memo" maxLength={200} value={memo} disabled={mutation.busy} placeholder={memoPlaceholder(works.find(item => item.id === workId)?.name)}
          onChange={event => { setMemo(event.target.value); mutation.clear(); }} />
      </Field>
      {works.length > 0 && <div className="field">
        <span className="field__label" aria-hidden="true">作品</span>
        <WorkSelect works={works} unknownWork={unknownWork ? link.work!.id : undefined} name="workId" value={workId} disabled={mutation.busy}
          onChange={value => { setWorkId(value); mutation.clear(); }} />
      </div>}
      <details className="advanced-details" open={link.forwardQuery || undefined}>
        <summary className="advanced-details__summary">詳細設定</summary>
        <div className="advanced-details__body">
          <ForwardQueryField checked={forwardQuery} disabled={mutation.busy}
            onChange={checked => { setForwardQuery(checked); mutation.clear(); }} />
          {forwardQuery && <ForwardPreview fixedUrl={link.fixedUrl} destination={destination} />}
        </div>
      </details>
      <PublishDelayNotice />
      {mutation.error && <Notice>{mutation.error}</Notice>}
    </form>
  </Modal>;
}

type DialogProps = { link: ManagedLink; ready: boolean; onClose: () => void; onAuthenticationFailed: Props["onAuthenticationFailed"] };
function previewUrl(value: string): URL | null {
  const trimmed = value.trim();
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`);
    return ["https:", "http:"].includes(url.protocol) && url.hostname ? url : null;
  } catch { return null; }
}

function ForwardPreview({ fixedUrl, destination }: { fixedUrl: string; destination: string }) {
  const target = previewUrl(destination);
  if (!target) return null;
  const kept = [...target.searchParams.keys()][0];
  const visitor = new URLSearchParams({ utm_source: "x" });
  if (kept && kept !== "utm_source") visitor.append(kept, "y");
  return <div className="forward-preview">
    <span className="forward-preview__from">{displayUrl(fixedUrl)}?{visitor.toString()}</span>
    <span className="forward-preview__to"><ArrowRight size={12} aria-hidden="true" /><span>{forwardedLocation(target.toString(), visitor)}</span></span>
  </div>;
}

function scheduleSummary(schedule: LinkSchedule): string {
  return schedule.switched
    ? `切替済 ${tokyoDateTime(schedule.switchAt)} ／ 復帰予定 ${tokyoDateTime(schedule.revertAt!)}`
    : `切替予定 ${tokyoDateTime(schedule.switchAt)} → ${displayUrl(schedule.destinationUrl)}${schedule.revertAt === null ? "" : ` ／ 復帰予定 ${tokyoDateTime(schedule.revertAt)}`}`;
}

function ScheduleTag({ schedule, onClick }: { schedule: LinkSchedule; onClick?: () => void }) {
  const [time, label] = schedule.switched ? [schedule.revertAt!, "に戻す予定"] : [schedule.switchAt, "に切替予定"];
  const content = <Tag><CalendarBlank size={12} aria-hidden="true" />{tokyoDateTime(time)} {label}</Tag>;
  if (onClick) {
    const description = `${scheduleSummary(schedule)}（日本時間・クリックして変更）`;
    return <button type="button" className="schedule-tag" title={description} aria-label={description} onClick={onClick}>{content}</button>;
  }
  return <span title={`${scheduleSummary(schedule)}（日本時間）`}>{content}</span>;
}

function ScheduleDialog({ link, ready, onClose, onSaved, onAuthenticationFailed }: DialogProps & { onSaved: (updated: ManagedLink, message: string) => void }) {
  const formId = useId();
  const existing = link.schedule;
  const pending = existing && !existing.switched ? existing : null;
  const [destination, setDestination] = useState(pending?.destinationUrl ?? "");
  const [switchAt, setSwitchAt] = useState(pending ? toTokyoInput(pending.switchAt) : "");
  const [reverting, setReverting] = useState(pending?.revertAt != null);
  const [revertAt, setRevertAt] = useState(pending?.revertAt != null ? toTokyoInput(pending.revertAt) : "");
  const mutation = useMutation(onAuthenticationFailed);
  const cancellation = useMutation(onAuthenticationFailed);
  useUnsavedChanges(destination !== (pending?.destinationUrl ?? "") || switchAt !== (pending ? toTokyoInput(pending.switchAt) : "") || reverting !== (pending?.revertAt != null) || revertAt !== (pending?.revertAt != null ? toTokyoInput(pending.revertAt) : ""));
  const minimum = toTokyoInput(Date.now());
  function submit(event: FormEvent) {
    event.preventDefault();
    const at = fromTokyoInput(switchAt);
    const back = reverting ? fromTokyoInput(revertAt) : null;
    if (!ready || at === null || (reverting && back === null)) return;
    void mutation.run(() => api<ManagedLink>(`/links/${link.id}/schedule`, { method: "PUT", ...jsonBody({ destinationUrl: destination, switchAt: at, revertAt: back }) }),
      updated => onSaved(updated, `${tokyoDateTime(at)} の切替を予約しました。`));
  }
  function cancel() {
    if (ready) void cancellation.run(() => api<ManagedLink>(`/links/${link.id}/schedule`, { method: "DELETE" }), updated => onSaved(updated, "予約を取り消しました。"));
  }
  const busy = mutation.busy || cancellation.busy;
  return <Modal open title="リンク先の切替を予約" onClose={onClose} footer={<>
    <Button variant="secondary" onClick={onClose}>キャンセル</Button>
    <Button type="submit" form={formId} disabled={!ready || link.suspended || cancellation.busy} busy={mutation.busy}>{existing ? "変更" : "予約"}</Button>
  </>}>
    <form id={formId} className="dialog-form" onSubmit={submit}>
      <dl className="link-summary">
        <div><dt>固定 URL</dt><dd className="link-summary__fixed">{displayUrl(link.fixedUrl)}</dd></div>
        <div><dt>リンク先</dt><dd>{link.destinationUrl}</dd></div>
      </dl>
      {link.suspended && <Notice>{SUSPENDED_EXPLANATION}</Notice>}
      {existing && <SharedNotice icon={<CalendarBlank size={20} aria-hidden="true" />}
        actions={<Button variant="secondary" size="sm" disabled={!ready || mutation.busy} busy={cancellation.busy} onClick={cancel}>取り消し</Button>}>{scheduleSummary(existing)}</SharedNotice>}
      {existing?.switched && <SharedNotice tone="warning">新しく予約すると、元に戻す予定は取り消されます。</SharedNotice>}
      {cancellation.error && <Notice>{cancellation.error}</Notice>}
      <Field label="切替先の URL">
        <Input className="input" name="destinationUrl" type="text" inputMode="url" autoCapitalize="none" spellCheck={false} required maxLength={2_048}
          placeholder="https://" value={destination} disabled={busy} onChange={event => { setDestination(event.target.value); mutation.clear(); }} />
      </Field>
      <Field label={<>切替日時 <small>日本時間</small></>}>
        <Input className="input" name="switchAt" type="datetime-local" required min={minimum} value={switchAt} disabled={busy}
          onChange={event => { setSwitchAt(event.target.value); mutation.clear(); }} />
      </Field>
      <Checkbox name="revert" checked={reverting} disabled={busy} onChange={event => { setReverting(event.target.checked); mutation.clear(); }}>
        <span className="check__text">元に戻す日時も指定する</span>
      </Checkbox>
      {reverting && <Field label={<>元に戻す日時 <small>日本時間</small></>}>
        <Input className="input" name="revertAt" type="datetime-local" required min={switchAt || minimum} value={revertAt} disabled={busy}
          onChange={event => { setRevertAt(event.target.value); mutation.clear(); }} />
      </Field>}
      <PublishDelayNotice>指定時刻後、公開 URL への反映は通常5分以内です。</PublishDelayNotice>
      {mutation.error && <Notice>{mutation.error}</Notice>}
    </form>
  </Modal>;
}

function PauseDialog({ link, ready, onClose, onPaused, onAuthenticationFailed }: DialogProps & { onPaused: (updated: ManagedLink) => void }) {
  const mutation = useMutation(onAuthenticationFailed);
  return <Modal open title="転送を一時停止" onClose={onClose} footer={<>
    <Button variant="secondary" onClick={onClose}>キャンセル</Button>
    <Button disabled={!ready} busy={mutation.busy} onClick={() => {
      if (ready) void mutation.run(() => api<ManagedLink>(`/links/${link.id}/pause`, { method: "PATCH", ...jsonBody({ paused: true }) }), onPaused);
    }}><Pause size={16} aria-hidden="true" />一時停止</Button>
  </>}>
    <dl className="link-summary">
      <div><dt>固定 URL</dt><dd className="link-summary__fixed">{displayUrl(link.fixedUrl)}</dd></div>
      {link.memo && <div><dt>メモ</dt><dd>{link.memo}</dd></div>}
      <div><dt>リンク先</dt><dd>{link.destinationUrl}</dd></div>
    </dl>
    <SharedNotice icon={<Pause size={20} aria-hidden="true" />}>{`${PAUSED_EFFECT}。`}</SharedNotice>
    <PublishDelayNotice />
    {link.schedule && <div className="tags"><ScheduleTag schedule={link.schedule} /></div>}
    {mutation.error && <Notice>{mutation.error}</Notice>}
  </Modal>;
}

const SKIP_REASONS: Record<string, string> = {
  link_stopped: "運営者が転送を止めていたため、切り替えませんでした",
  circle_suspended: "サークルの削除手続き中のため、切り替えませんでした",
  expired: "元に戻す日時も過ぎていたため、切り替えませんでした",
  changed: "切替の後にリンク先が変更されていたため、元に戻しませんでした",
};

const SCHEDULED_ACTIONS = new Set(["schedule_switch", "schedule_revert", "schedule_skip"]);

type EntryText = { title: string; before?: string | null; after?: string | null; note?: string };

function describeEntry(entry: LinkHistoryEntry, works: Work[]): EntryText {
  const destinations = { before: entry.destinationBefore && displayUrl(entry.destinationBefore), after: entry.destinationAfter && displayUrl(entry.destinationAfter) };
  const workName = (id: string | null) => id === null ? null : id === "" ? "作品なし" : works.find(item => item.id === id)?.name ?? "閲覧できない作品";
  const memo = (value: string | null) => value === null ? null : value || "（空）";
  const schedule = entry.schedule
    && `${tokyoDateTime(entry.schedule.switchAt, true)} に ${destinations.after ?? ""} へ${entry.schedule.revertAt === null ? "" : `、${tokyoDateTime(entry.schedule.revertAt, true)} に元に戻す`}`;
  switch (entry.action) {
    case "create": return { title: "作成", after: destinations.after };
    case "update_destination": return { title: "リンク先を変更", ...destinations };
    case "update_forward_query": return { title: entry.after === "on" ? "クエリの引き継ぎをオン" : entry.after === "off" ? "クエリの引き継ぎをオフ" : "クエリの引き継ぎを変更" };
    case "update_memo": return { title: "メモを変更", before: memo(entry.before), after: memo(entry.after) };
    case "update_work": return { title: "作品を変更", before: workName(entry.before), after: workName(entry.after) };
    case "pause": return { title: "一時停止" };
    case "resume": return { title: "転送を再開" };
    case "schedule_set": return { title: "切替を予約", ...(schedule ? { note: schedule } : {}) };
    case "schedule_cancel": return { title: "予約を取り消し", ...(schedule ? { note: schedule } : {}) };
    case "schedule_switch": return { title: "予約によりリンク先を切替", ...destinations };
    case "schedule_revert": return { title: "予約によりリンク先を元に戻す", ...destinations };
    case "schedule_skip": return { title: "予約を適用せず", note: SKIP_REASONS[entry.after ?? ""] ?? "予約を適用しませんでした" };
    case "delete": return { title: "削除", before: destinations.before };
    default: return { title: entry.action };
  }
}

function HistoryPanel({ link, works, restorable, ready, onRestored, onAuthenticationFailed }: {
  link: ManagedLink; works: Work[]; restorable: boolean; ready: boolean; onRestored: (result: UpdatedLink) => void; onAuthenticationFailed: Props["onAuthenticationFailed"];
}) {
  const [history, setHistory] = useState<LinkHistory | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mutation = useMutation(onAuthenticationFailed);
  useEffect(() => {
    const controller = new AbortController();
    api<LinkHistory>(`/links/${link.id}/history`, { signal: controller.signal }).then(setHistory, (caught: unknown) => {
      if (controller.signal.aborted) return;
      setLoadError(errorMessage(caught)); onAuthenticationFailed(caught);
    });
    return () => controller.abort();
  }, [link.id]);
  function restore(url: string) {
    if (ready) void mutation.run(() => api<UpdatedLink>(`/links/${link.id}`, { method: "PATCH", ...jsonBody({ destinationUrl: url }) }), onRestored);
  }
  return <div className="dialog-form">
    <div className="link-fixed">{displayUrl(link.fixedUrl)}</div>
    <p className="field__hint">時刻は日本時間です。</p>
    {loadError && <Notice>{loadError}</Notice>}
    {mutation.error && <Notice>{mutation.error}</Notice>}
    {!history ? !loadError && <ol className="history" aria-busy="true"><li className="history__entry">
        <span className="vh" role="status">読み込み中</span>
        <div className="history__meta" aria-hidden="true"><b><Skeleton variant="text" width={140} height={14} /></b></div>
        <div className="history__change" aria-hidden="true"><span><Skeleton variant="text" width="75%" height={12} /></span></div>
      </li></ol>
      : history.entries.length === 0 ? <p className="history__status">記録はありません</p>
      : <ol className="history">{history.entries.map(entry => {
        const { title, before, after, note } = describeEntry(entry, works);
        const who = entry.actor.you ? "あなた" : `メンバー（ID ${entry.actor.id.slice(0, 8)}）`;
        const current = entry.restorable && entry.destinationAfter === link.destinationUrl;
        return <li key={entry.id} className="history__entry">
          <div className="history__meta">
            <b>{title}</b>
            <span title={entry.actor.id}>{SCHEDULED_ACTIONS.has(entry.action) ? `予約した人: ${who}` : who}</span>
            <time dateTime={new Date(entry.createdAt).toISOString()}>{tokyoDateTime(entry.createdAt, true)}</time>
          </div>
          {(before || after) && <div className="history__change">
            {before && <span className="history__before">{before}</span>}
            {before && after && <ArrowRight size={12} aria-hidden="true" className="history__arrow" />}
            {after && <span>{after}</span>}
          </div>}
          {note && <p className="history__note">{note}</p>}
          {current ? <span className="status status--ok"><CheckCircle size={16} aria-hidden="true" />現在のリンク先</span>
            : restorable && entry.restorable && entry.destinationAfter && <Button variant="ghost" size="sm" disabled={!ready} busy={mutation.busy}
              onClick={() => restore(entry.destinationAfter!)}><ArrowCounterClockwise size={16} aria-hidden="true" />このリンク先に戻す</Button>}
        </li>;
      })}</ol>}
    {history?.hasMore && <p className="history__status">最新50件まで（古い記録は省略）</p>}
    <p className="field__hint">リンク先はドメインとパスのみ記録されます（パラメータ付き URL は復元できません）。</p>
  </div>;
}
