import { lazy, Suspense, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
const Modal = lazy(() => import('./modal.js').then(m => ({ default: m.Modal })));
import { Button } from './primitives.js';
type Guard = { allowUnload: () => void; dirty: boolean; register: (key: symbol, dirty: boolean) => void; confirm: (action: () => void, cancel?: () => void) => void };
const Context = createContext<Guard | null>(null);
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const allowUnloadRef = useRef(false);
  const allowUnload = useCallback(() => { allowUnloadRef.current = true; }, []);
  const entries = useRef(new Set<symbol>()); const [dirty, setDirty] = useState(false);
  const cancelRef = useRef<(() => void) | undefined>(undefined);
  const [action, setAction] = useState<(() => void) | null>(null);
  const register = useCallback((key: symbol, value: boolean) => { if (value) entries.current.add(key); else entries.current.delete(key); setDirty(entries.current.size > 0); }, []);
  const confirm = useCallback((next: () => void, cancel?: () => void) => { cancelRef.current = cancel; if (entries.current.size) setAction(() => next); else next(); }, []);
  const cancel = () => { setAction(null); cancelRef.current?.(); };
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { if (allowUnloadRef.current) return; event.preventDefault(); event.returnValue = ''; };
    const click = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || link.target === '_blank' || link.hasAttribute('download') || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (link.origin === location.origin) return;
      event.preventDefault(); event.stopPropagation(); confirm(() => { window.removeEventListener('beforeunload', unload); location.assign(link.href); });
    };
    window.addEventListener('beforeunload', unload); document.addEventListener('click', click, true);
    return () => { window.removeEventListener('beforeunload', unload); document.removeEventListener('click', click, true); };
  }, [dirty, confirm]);
  const value = useMemo(() => ({ dirty, register, confirm, allowUnload }), [dirty, register, confirm, allowUnload]);
  return <Context.Provider value={value}>{children}{action && <Suspense fallback={null}><Modal open title="変更を破棄しますか？" size="confirm" onClose={cancel} footer={<><Button variant="secondary" onClick={cancel}>編集を続ける</Button><Button variant="danger-solid" onClick={() => { const next = action; setAction(null); next?.(); }}>破棄</Button></>} /></Suspense>}</Context.Provider>;
}
export function useNavigationGuard(): Guard { const value = useContext(Context); if (!value) throw new Error('UnsavedChangesProvider is required'); return value; }
export function useUnsavedChanges(dirty: boolean) {
  const { register, confirm } = useNavigationGuard(); const key = useRef(Symbol());
  useEffect(() => { register(key.current, dirty); return () => register(key.current, false); }, [dirty, register]);
  return confirm;
}
