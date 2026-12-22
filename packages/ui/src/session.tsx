import { useCallback, useEffect, useRef } from 'react';
/** Deduplicate tab/pageshow refreshes; callers own fetching, auth and application state. */
export function useSessionRevalidation<T>(load: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void, key = "") {
  const callbacks = useRef({ load, apply, fail }); callbacks.current = { load, apply, fail };
  const pending = useRef<Promise<void> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    if (pending.current) return pending.current;
    const abort = new AbortController(); controller.current = abort;
    const task = callbacks.current.load(abort.signal).then(value => { if (!abort.signal.aborted) callbacks.current.apply(value); })
      .catch(error => { if (!abort.signal.aborted) callbacks.current.fail(error); })
      .finally(() => { if (controller.current === abort) { pending.current = null; controller.current = null; } });
    pending.current = task; return task;
  }, [key]);
  useEffect(() => {
    let lastFocus = -Infinity;
    let lastPath = "";
    const visible = () => {
      if (document.visibilityState !== 'visible' || pending.current) return;
      const now = performance.now();
      if (lastPath === location.pathname && now - lastFocus < 15_000) return;
      lastPath = location.pathname;
      lastFocus = now;
      void refresh();
    };
    const shown = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    void refresh();
    document.addEventListener('visibilitychange', visible); window.addEventListener('pageshow', shown); window.addEventListener('focus', visible);
    return () => { controller.current?.abort(); pending.current = null; document.removeEventListener('visibilitychange', visible); window.removeEventListener('pageshow', shown); window.removeEventListener('focus', visible); };
  }, [refresh]);
  return refresh;
}
