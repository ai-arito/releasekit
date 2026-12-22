import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";

type Row = { id: string };

export function useRowSelection(items: readonly Row[], options: {
  anchorByIndex?: boolean;
  pruneMissing?: boolean;
} = {}) {
  const [checked, setChecked] = useState(() => new Set<string>());
  const anchor = useRef<string | number | null>(null);

  useLayoutEffect(() => {
    if (!options.pruneMissing) return;
    const visible = new Set(items.map(row => row.id));
    if (typeof anchor.current === "string" && !visible.has(anchor.current)) anchor.current = null;
    setChecked(prev => [...prev].every(id => visible.has(id)) ? prev : new Set([...prev].filter(id => visible.has(id))));
  }, [items, options.pruneMissing]);

  function toggle(index: number, shift: boolean, value?: boolean) {
    const item = items[index];
    if (!item) return;
    const start = !shift || options.anchorByIndex ? anchor.current : items.findIndex(row => row.id === anchor.current);
    const from = shift && typeof start === "number" && start >= 0 ? start : index;
    const next = new Set(checked);
    const include = value ?? !checked.has(item.id);
    for (const row of items.slice(Math.min(from, index), Math.max(from, index) + 1)) {
      if (include) next.add(row.id);
      else next.delete(row.id);
    }
    anchor.current = options.anchorByIndex ? index : item.id;
    setChecked(next);
  }

  function selectAll(include: boolean) {
    anchor.current = null;
    setChecked(new Set(include ? items.map(row => row.id) : []));
  }

  function allCheckbox(count: number, total = items.length) {
    return {
      checked: count === items.length,
      ref(node: HTMLInputElement | null) {
        if (node) node.indeterminate = count > 0 && count < total;
      },
      onChange: (event: ChangeEvent<HTMLInputElement>) => selectAll(event.target.checked),
    };
  }

  return { checked, toggle, allCheckbox, clear: () => selectAll(false) };
}
