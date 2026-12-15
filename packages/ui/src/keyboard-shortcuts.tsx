import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "./modal.js";

export function isEditableEventTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    'input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"], [role="searchbox"]',
  ));
}

export function hasOpenDialog(): boolean {
  return Boolean(document.querySelector('dialog[open], :not(dialog):is([role="dialog"], [role="alertdialog"]):not([hidden], [aria-hidden="true"])'));
}

export type ListKeyboardOptions = {
  items: readonly { id: string }[];
  disabled?: boolean;
  onOpen?: (index: number) => void;
  onFocusSearch?: () => void;
  onCreate?: () => void;
  onEscape?: () => void;
};

export function KeyboardShortcutsModal({ open, onClose, canCreate, canSearch, canOpen }: {
  open: boolean;
  onClose: () => void;
  canCreate: boolean;
  canSearch: boolean;
  canOpen: boolean;
}) {
  const actions = [
    ["Ctrl / ⌘ + K", "全体検索"],
    ["[", "サイドバーの開閉"],
    ["?", "ショートカットの表示・非表示"],
    ["J / K", "次の行・前の行"],
    ...(canOpen ? [["Enter", "詳細を開く"]] : []),
    ...(canSearch ? [["/", "一覧を検索"]] : []),
    ...(canCreate ? [["C", "新規作成"]] : []),
    ["Esc", "ヘルプを閉じる・選択を解除"],
  ];
  return (
    <Modal open={open} onClose={onClose} size="sm" title="キーボードショートカット">
      <dl className="keyboard-shortcuts">
        {actions.map(([key, label]) => (
          <div key={key}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></div>
        ))}
      </dl>
    </Modal>
  );
}

export function useListKeyboardShortcuts({
  items, disabled, onOpen, onFocusSearch, onCreate, onEscape,
}: ListKeyboardOptions) {
  const [help, setHelp] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIndex = items.findIndex(item => item.id === activeId);
  const list = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (activeIndex < 0 || disabled) {
      setActiveId(null);
      return;
    }
    const row = list.current?.children[activeIndex];
    if (!(row instanceof HTMLElement)) return;
    row.dataset.keyboardActive = "true";
    return () => { delete row.dataset.keyboardActive; };
  }, [activeIndex, activeId, disabled]);

  useEffect(() => {
    if (disabled) return;
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
          isEditableEventTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (event.repeat && key !== "j" && key !== "k") return;
      if (help) {
        if (key === "?" || key === "escape") {
          event.preventDefault();
          setHelp(false);
        }
        return;
      }
      if (hasOpenDialog() || document.querySelector('[role="menu"]:not([hidden])')) return;
      if (key === "?") {
        setHelp(true);
      } else if (key === "j" || key === "k") {
        const index = Math.max(0, Math.min(items.length - 1, activeIndex + (key === "j" ? 1 : -1)));
        const item = items[index];
        const row = list.current?.children[index];
        if (!item || !(row instanceof HTMLElement)) return;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "nearest" });
        setActiveId(item.id);
      } else if (key === "enter" && activeIndex >= 0 && onOpen) {
        if (event.target instanceof Element && event.target.closest('a, button, [role="button"], summary')) return;
        onOpen(activeIndex);
      } else if (key === "/" && onFocusSearch) {
        onFocusSearch();
      } else if (key === "c" && onCreate) {
        onCreate();
      } else if (key === "escape" && (activeIndex >= 0 || onEscape)) {
        if (event.target instanceof HTMLElement && event.target === list.current?.children[activeIndex]) event.target.blur();
        setActiveId(null);
        onEscape?.();
      } else return;
      event.preventDefault();
    }
    // Claim local search before the command palette's document listener.
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [items, activeIndex, disabled, help, onOpen, onFocusSearch, onCreate, onEscape]);

  return {
    activeIndex,
    clearActive: () => setActiveId(null),
    listRef: (node: HTMLElement | null) => { list.current = node; },
    helpModal: <KeyboardShortcutsModal open={help} onClose={() => setHelp(false)}
      canCreate={Boolean(onCreate)} canSearch={Boolean(onFocusSearch)} canOpen={Boolean(onOpen)} />,
  };
}
