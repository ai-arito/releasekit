import { useReducer, type KeyboardEvent } from "react";

const MAX_HISTORY = 50;
const COALESCE_MS = 800;

type History<T> = {
  past: T[];
  present: T;
  future: T[];
  burst?: { key: string; at: number };
};

type Update<T> = T | ((previous: T) => T);
type Action<T> =
  | { type: "reset"; initial: T }
  | { type: "set"; updater: Update<T>; key?: string; at: number }
  | { type: "undo" | "redo" };

type Options<T> = {
  equals?: (a: T, b: T) => boolean;
  onRestore?: (previous: T, restored: T) => void;
};

export function useDraftHistory<T>(initial: T, { equals = Object.is, onRestore }: Options<T> = {}) {
  function reducer(state: History<T>, action: Action<T>): History<T> {
    const { past, present, future, burst } = state;
    switch (action.type) {
      case "reset":
        return { past: [], present: action.initial, future: [] };
      case "undo":
        return past.length
          ? { past: past.slice(0, -1), present: past[past.length - 1]!, future: [...future, present] }
          : state;
      case "redo":
        return future.length
          ? { past: [...past, present], present: future[future.length - 1]!, future: future.slice(0, -1) }
          : state;
      case "set": {
        const { updater, key, at } = action;
        const next = typeof updater === "function" ? (updater as (previous: T) => T)(present) : updater;
        if (equals(present, next)) return state;
        const merge = burst && burst.key === key && at - burst.at <= COALESCE_MS;
        return {
          past: merge ? past : [...past, present].slice(-MAX_HISTORY),
          present: next,
          future: [],
          burst: key === undefined ? undefined : { key, at },
        };
      }
    }
  }

  const [{ past, present, future }, dispatch] = useReducer(reducer, { past: [], present: initial, future: [] });
  function reset(value: T) {
    dispatch({ type: "reset", initial: value });
  }
  function set(updater: Update<T>, options?: { coalesceKey?: string }) {
    dispatch({ type: "set", updater, key: options?.coalesceKey, at: performance.now() });
  }
  function restore(type: "undo" | "redo") {
    const stack = type === "undo" ? past : future;
    if (!stack.length) return;
    dispatch({ type });
    onRestore?.(present, stack[stack.length - 1]!);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "z" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      restore(event.shiftKey ? "redo" : "undo");
    } else if (key === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      restore("redo");
    }
  }

  return {
    present, reset, set, onKeyDown,
    undo: () => restore("undo"),
    redo: () => restore("redo"),
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  };
}
