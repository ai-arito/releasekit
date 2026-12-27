import { hasOpenDialog, isEditableEventTarget } from "./keyboard-shortcuts.js";
import { Input } from './forms.js';
import { useEffect, useLayoutEffect, useId, useRef, useState, type ReactNode } from "react";
import { MagnifyingGlass, Sparkle, X } from "@phosphor-icons/react";
import { AI_NAVIGATION_NOTICE, CROSS_SERVICE_LIMITS, type HubServiceId } from "@service-arito/brand/contracts";
import { getService } from "@service-arito/brand";
import { Modal } from "./modal.js";
import { Button, Notice } from "./primitives.js";
import { Tag } from "./content.js";
export type PaletteGroup = { id: string; label: string };
export type PaletteItem = {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  tag?: string;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
};
export type PaletteAiResult = {
  outcome: "screen" | "none" | "undetermined";
  items: readonly PaletteItem[];
};
export type PaletteSearchResult = {
  items: readonly PaletteItem[];
  services?: Partial<Record<HubServiceId, "ready" | "forbidden" | "not-used" | "failed">>;
  hasMore?: boolean;
};
export type PaletteAiAvailability = { enabled: boolean; reason?: string };
export type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  groups: readonly PaletteGroup[];
  items: readonly PaletteItem[];
  onSearch?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<readonly PaletteItem[] | PaletteSearchResult>;
  onAiSearch?: (query: string, signal: AbortSignal) => Promise<PaletteAiResult>;
  aiAvailability?: PaletteAiAvailability;
};
export function useCommandPalette(enabled = true) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const keydown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        hasOpenDialog()
      )
        return;
      const editing = isEditableEventTarget(e.target);
      const shortcut =
        (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k";
      if (
        shortcut ||
        (e.key === "/" && !editing && !e.metaKey && !e.ctrlKey && !e.altKey)
      ) {
        e.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [enabled]);
  return { open, show: () => setOpen(true), close: () => setOpen(false) };
}
export function CommandPalette({
  open,
  onClose,
  groups,
  items,
  onSearch,
  onAiSearch,
  aiAvailability,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<readonly PaletteItem[]>([]);
  const [services, setServices] = useState<PaletteSearchResult["services"]>({});
  const [hasMore, setHasMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [aiResults, setAiResults] = useState<PaletteAiResult | null>(null);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const search = useRef(onSearch);
  search.current = onSearch;
  const aiController = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const id = useId();
  useEffect(() => {
    if (!open) {
      aiController.current?.abort();
      return;
    }
    setQuery("");
    setRemote([]);
    setServices({});
    setHasMore(false);
    setAiResults(null);
    setIndex(0);
    setError(null);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => {
      const field = input.current;
      if (field && !field.closest(".palette")?.contains(document.activeElement)) {
        field.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setRemote([]);
    setServices({});
    setHasMore(false);
    setLoading(Boolean(search.current));
    setError(null);
    setIndex(0);
    setAiResults(null);
    aiController.current?.abort();
    if (!search.current) return;
    const run = () => {
      void search.current!(query, abort.signal)
        .then((v) => {
          if (abort.signal.aborted) return;
          if ("items" in v) {
            setRemote(v.items);
            setServices(v.services);
            setHasMore(v.hasMore === true);
          } else setRemote(v);
        })
        .catch((e) => {
          if (!abort.signal.aborted)
            setError(e instanceof Error ? e.message : "検索できませんでした。");
        })
        .finally(() => {
          if (!abort.signal.aborted) setLoading(false);
        });
    };
    const timer = query ? setTimeout(run, 150) : undefined;
    if (!query) run();
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, open, attempt]);
  const needle = query.trim().toLocaleLowerCase();
  const candidates = aiResults?.items ?? [
    ...items.filter(
      (i) =>
        !needle ||
        `${i.title} ${i.subtitle ?? ""}`.toLocaleLowerCase().includes(needle),
    ),
    ...remote,
  ];
  const seen = new Set<string>();
  const unique = candidates.filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const ordered = groups.flatMap(g => unique.filter(i => i.group === g.id));
  const indices = new Map(ordered.map((item, position) => [item, position]));
  const active = ordered[Math.min(index, Math.max(0, ordered.length - 1))];
  const aiRow = Boolean((onAiSearch || aiAvailability) && needle && !aiResults);
  const aiDisabled = busy || !onAiSearch || aiAvailability?.enabled === false;
  const aiActive = aiRow && index === ordered.length;
  const total = ordered.length + (aiRow ? 1 : 0);
  useEffect(() => {
    if (!open) return;
    document
      .getElementById(aiActive ? `${id}-ai` : `${id}-${active?.id}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active?.id, aiActive, id, open]);
  async function choose(item: PaletteItem) {
    if (pending.current || item.disabled) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await item.onSelect();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作できませんでした。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function ai() {
    if (!onAiSearch || pending.current || aiAvailability?.enabled === false) return;
    const abort = new AbortController();
    aiController.current = abort;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await onAiSearch(query, abort.signal);
      if (!abort.signal.aborted) {
        setAiResults(result);
        setIndex(0);
      }
    } catch (e) {
      if (!abort.signal.aborted)
        setError(e instanceof Error ? e.message : "AIで検索できませんでした。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const retry = onSearch && (
    <Button variant="secondary" size="sm" disabled={loading || busy} onClick={() => setAttempt((n) => n + 1)}>
      再試行
    </Button>
  );
  return (
    <Modal
      open={open}
      title="検索"
      className="palette"
      onClose={onClose}
    >
      <div className="palette__input">
        <span className="input-icon"><MagnifyingGlass size={20} aria-hidden="true" /><Input
          ref={input}
          autoFocus
          aria-label="画面・操作・作業対象を検索"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${id}-results`}
          aria-activedescendant={
            aiActive ? `${id}-ai` : active ? `${id}-${active.id}` : undefined
          }
          value={query}
          maxLength={CROSS_SERVICE_LIMITS.searchQuery}
          placeholder="画面・操作・作業対象を検索"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) &&
              total
            ) {
              e.preventDefault();
              setIndex((i) =>
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? total - 1
                    : (i + (e.key === "ArrowDown" ? 1 : -1) + total) % total,
              );
            }
            if (e.key === "Enter" && !busy) {
              e.preventDefault();
              if (aiActive) void ai();
              else if (active) void choose(active);
            }
          }}
        /></span>
        {query && <button type="button" className="icon-btn" onClick={() => { setQuery(""); input.current?.focus(); }} aria-label="入力を消す">
          <X size={18} aria-hidden="true" />
        </button>}
      </div>
      {error && (
        <Notice announce tone="danger" actions={retry}>
          {error}
        </Notice>
      )}
      <div
        id={`${id}-results`}
        role="listbox"
        aria-label="検索結果"
        className="palette__results"
        aria-busy={loading || busy || undefined}
      >
        {groups.map((g) => {
          const list = ordered.filter((i) => i.group === g.id);
          return (
            list.length > 0 && (
              <div role="group" aria-label={g.label} key={g.id}>
                <p className="palette__group" aria-hidden="true">{g.label}</p>
                {list.map((item) => {
                  const selected = !aiActive && item.id === active?.id;
                  return (
                    <div
                      role="option"
                      aria-selected={selected}
                      aria-disabled={busy || item.disabled || undefined}
                      id={`${id}-${item.id}`}
                      key={item.id}
                      className={`palette__item${selected ? " is-active" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setIndex(indices.get(item) ?? 0)}
                      onClick={() => {
                        void choose(item);
                      }}
                    >
                      {item.icon && <span className="palette__glyph" aria-hidden="true">{item.icon}</span>}
                      <span className="opt__text">
                        <span className="opt__name">{item.title}</span>
                        {item.subtitle && <span className="opt__sub">{item.subtitle}</span>}
                      </span>
                      {item.tag && <Tag>{item.tag}</Tag>}
                    </div>
                  );
                })}
              </div>
            )
          );
        })}
        {aiRow && (
          <div
            id={`${id}-ai`}
            role="option"
            aria-selected={aiActive}
            aria-disabled={aiDisabled}
            className={`palette__item palette__ai${aiActive ? " is-active" : ""}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setIndex(ordered.length)}
            onClick={() => void ai()}
          >
            <span className="palette__glyph" aria-hidden="true"><Sparkle size={18} /></span>
            <span className="opt__text"><span className="opt__name">「{query}」を AI で探す</span>{aiAvailability?.reason && <span className="opt__sub">{aiAvailability.reason}</span>}</span>
          </div>
        )}
        {!ordered.length && !loading && !aiRow && !error && (
          <span className="palette__status">
            {aiResults?.outcome === "undetermined"
              ? "判断できませんでした"
              : "該当なし"}
          </span>
        )}
        {loading && (
          <span role="status" className="palette__status">
            検索中
          </span>
        )}
      </div>
      {Object.entries(services ?? {}).some(([, state]) => state !== "ready") && <div className="palette__services" aria-label="サービスの検索状態">
        {Object.entries(services ?? {}).filter(([, state]) => state !== "ready").map(([service, state]) => <div key={service}>
          <span>{getService(service as HubServiceId).name}</span><span>{state === "forbidden" ? "権限なし" : state === "not-used" ? "未利用" : "取得失敗"}</span>
          {state === "failed" && retry}
        </div>)}
      </div>}
      {hasMore && <div className="palette__status" role="status">ほかにも候補があります</div>}
      <div className="palette__foot">
        <span className="palette__keys">
          <span className="palette__key"><span className="kbds"><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd></span>選ぶ</span>
          <span className="palette__key"><kbd className="kbd">Enter</kbd>開く</span>
          <span className="palette__key"><kbd className="kbd">Esc</kbd>閉じる</span>
        </span>
      </div>
      {aiRow && <p className="palette__legal">{AI_NAVIGATION_NOTICE}</p>}
    </Modal>
  );
}
