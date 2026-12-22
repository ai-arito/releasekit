import { Heading } from '@astryxdesign/core/Heading';
import { useEffect, useRef, useState } from "react";
import {
  CaretUpDown,
  Check,
  GearSix,
  SquaresFour,
} from "@phosphor-icons/react";
import type { SavedWorkContext } from "@service-arito/brand/contracts";
import { Avatar, AvatarIcon, Button, Notice } from "./primitives.js";
import { Popover, useMobileShell } from "./overlays.js";
import { PageControls } from "./page-controls.js";
import { Modal } from "./modal.js";
export type WorkspaceCircle = {
  id: string;
  name: string;
  iconUrl?: string | null;
  roleLabel?: string;
  /** 読み込み中に確保する作品の行数（最大10件）。 */
  workCount?: number;
};
export type WorkspaceWork = {
  id: string;
  circleId: string;
  name: string;
  iconUrl?: string | null;
  detail?: string;
};
type WorkspacePage = { items: WorkspaceWork[]; total: number; pageSize: number };
export type WorkspaceSwitcherProps = {
  circles: readonly WorkspaceCircle[];
  works: readonly WorkspaceWork[];
  value: SavedWorkContext;
  noneLabel?: string;
  onSelect: (context: NonNullable<SavedWorkContext>) => void | Promise<void>;
  onOpen?: () => void;
  cachedPage?: (circleId: string, offset: number) => WorkspacePage | undefined;
  loadPage?: (circleId: string, offset: number, signal: AbortSignal) => Promise<WorkspacePage>;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  managementHref?: string;
  requiredWork?: boolean;
};
export function WorkspaceSwitcher({
  circles,
  works,
  value,
  noneLabel,
  onSelect,
  onOpen,
  cachedPage,
  loadPage,
  loading,
  error,
  onRetry,
  managementHref,
  requiredWork = false,
}: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [circleId, setCircleId] = useState<string | null>(
    value?.circleId ?? null,
  );
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<WorkspacePage | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const mobile = useMobileShell();
  const circle = circles.find((c) => c.id === value?.circleId);
  const work = works.find(
    (w) => w.id === value?.workId && w.circleId === value?.circleId,
  );
  const workLabel =
    work?.name ??
    (value?.workId ? "作品を確認してください" : (noneLabel ?? "作品を選択"));
  const currentCircle = circles.find((c) => c.id === circleId);
  useEffect(() => {
    setOpen(false);
  }, [mobile]);
  useEffect(() => {
    if (!open || !circleId || !loadPage) return;
    setPage(cachedPage?.(circleId, offset) ?? null);
    const controller = new AbortController();
    const { signal } = controller;
    void loadPage(circleId, offset, signal).then(result => {
      if (signal.aborted) return;
      if (offset && !result.items.length) setOffset(0);
      else setPage(result);
    }).catch(caught => {
      if (signal.aborted) return;
      setPage(null);
      setPageError(caught instanceof Error ? caught.message : "作品を読み込めませんでした。");
    });
    return () => controller.abort();
  }, [open, circleId, offset, attempt, loadPage, cachedPage]);
  function changeCircle(id: string | null) {
    setOffset(0);
    setPage(null);
    setPageError(null);
    setCircleId(id);
    setAttempt(n => n + 1);
  }
  function show() {
    changeCircle(value?.circleId ?? null);
    setSelectionError(null);
    setOpen(true);
    onOpen?.();
  }
  async function select(workId: string | null) {
    if (!circleId || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setSelectionError(null);
    try {
      await onSelect({ circleId, workId });
      setOpen(false);
    } catch (e) {
      setSelectionError(
        e instanceof Error ? e.message : "作業対象を保存できませんでした。",
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const pending = loading || Boolean(loadPage && circleId && !page && !pageError);
  const retry = pageError ? () => { setPageError(null); setAttempt(n => n + 1); } : onRetry;
  const content = open && (
    <>
      {(error || pageError || selectionError) && (
        <Notice
          announce
          tone="danger"
          actions={retry && (
            <Button variant="secondary" size="sm" onClick={retry}>
              再試行
            </Button>
          )}
        >
          {error || pageError || selectionError}
        </Notice>
      )}
      <div className="wsp__cols" aria-busy={pending || busy || undefined}>
        <section className="wsp__col" aria-label="サークル">
          <Heading level={3} className="wsp__head">サークル</Heading>
          {circles.map((c) => (
            <button
              type="button"
              key={c.id}
              className={`opt${c.id === circleId ? " is-on" : ""}`}
              aria-pressed={c.id === circleId}
              disabled={busy}
              onClick={() => changeCircle(c.id)}
            >
              <Avatar name={c.name} src={c.iconUrl} square />
              <span className="opt__text">
                <span className="opt__name">{c.name}</span>
                {c.roleLabel && <span className="opt__sub">{c.roleLabel}</span>}
              </span>
              {c.id === circleId && <Check size={18} className="opt__check" aria-hidden="true" />}
            </button>
          ))}
        </section>
        <section className="wsp__col" aria-label="作品">
          <Heading level={3} className="wsp__head">{currentCircle ? `${currentCircle.name}の作品` : "作品"}</Heading>
          {pending && currentCircle?.workCount !== undefined ? (
            <>
              <span role="status" className="vh">読み込み中</span>
              {Array.from({ length: Math.min(currentCircle.workCount, 10) + (noneLabel ? 1 : 0) }, (_, index) => (
                <span key={index} className="opt" aria-hidden="true" />
              ))}
            </>
          ) : pending ? (
            <span role="status" className="wsp__status">読み込み中</span>
          ) : (
            currentCircle && (
              <>
                {noneLabel && (() => {
                  const on = value?.circleId === circleId && value.workId === null;
                  return (
                    <button
                      type="button"
                      className={`opt${on ? " is-on" : ""}`}
                      disabled={busy}
                      aria-pressed={on}
                      onClick={() => void select(null)}
                    >
                      <AvatarIcon icon={<SquaresFour size={18} />} />
                      <span className="opt__text">
                        <span className="opt__name">{noneLabel}</span>
                      </span>
                      {on && <Check size={18} className="opt__check" aria-hidden="true" />}
                    </button>
                  );
                })()}
                {(loadPage ? page?.items ?? [] : works)
                  .filter((w) => w.circleId === circleId)
                  .map((w) => {
                    const on = value?.circleId === circleId && value.workId === w.id;
                    return (
                      <button
                        type="button"
                        key={w.id}
                        className={`opt${on ? " is-on" : ""}`}
                        aria-pressed={on}
                        disabled={busy}
                        onClick={() => void select(w.id)}
                      >
                        <Avatar name={w.name} src={w.iconUrl} square />
                        <span className="opt__text">
                          <span className="opt__name">{w.name}</span>
                          {w.detail && <span className="opt__sub">{w.detail}</span>}
                        </span>
                        {on && <Check size={18} className="opt__check" aria-hidden="true" />}
                      </button>
                    );
                  })}
                {page && <PageControls pageSize={page.pageSize} offset={offset} total={page.total} disabled={busy}
                  onChange={next => { setPage(null); setOffset(next); }} />}
              </>
            )
          )}
        </section>
      </div>
      {managementHref && (
        <div className="wsp__foot">
          <Button variant="ghost" className="menu__item" start href={managementHref}>
            <GearSix size={18} aria-hidden="true" />
            サークル・作品の管理
          </Button>
        </div>
      )}
    </>
  );
  const circleLabel = circle?.name ?? "サークルを選択";
  const displayAvatar = work ? (
    <Avatar name={work.name} src={work.iconUrl} square />
  ) : circle ? (
    <Avatar name={circle.name} src={circle.iconUrl} square />
  ) : (
    <AvatarIcon icon={<SquaresFour size={18} />} />
  );
  return (
    <div ref={anchor} className="switcher">
      <button
        type="button"
        className={`switcher__trigger switcher__card${requiredWork && !work ? " switcher__trigger--required" : ""}`}
        onClick={show}
        disabled={busy}
        aria-label={`作業対象を切り替える：${circle?.name ?? "未選択"} / ${workLabel}`}
        title={`${circleLabel} / ${workLabel}`}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        {displayAvatar}
        <span className="switcher__text">
          <span className="switcher__cap">{circleLabel}</span>
          <span className="switcher__val">{workLabel}</span>
        </span>
        <CaretUpDown size={14} className="switcher__caret" aria-hidden="true" />
      </button>
      {mobile ? (
        <Modal
          open={open}
          title="作業対象"
          dismissible={!busy}
          onClose={() => setOpen(false)}
        >
          {content}
        </Modal>
      ) : (
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          label="作業対象"
          anchor={anchor}
          className="popover wsp"
        >
          {content}
          {busy && <span role="status" className="wsp__status">保存中</span>}
        </Popover>
      )}
    </div>
  );
}
