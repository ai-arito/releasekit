import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Toast as AstryxToast } from '@astryxdesign/core/Toast';
export type ToastTone = "success" | "info" | "danger";
type ToastItem = { id: number; message: string; tone: ToastTone; shownAt: number; host: HTMLElement | null };
type ToastContextValue = {
  showToast: (message: string, tone?: ToastTone) => void;
  registerModal: (slot: HTMLElement) => () => void;
  dismissSeen: () => void;
};
const ToastContext = createContext<ToastContextValue | null>(null);
export const TOAST_DURATION_MS = 2_400;
/** Older toasts give way so a burst of confirmations never covers the page. */
const MAX_VISIBLE_TOASTS = 1;
/**
 * A toast on screen at least this long has been seen where it appeared, so it does not follow the person
 * to the next page or into a newly opened dialog. A toast shown together with the move (save, then navigate) stays.
 */
const SEEN_AFTER_MS = 1_000;
export function Toast({ message, tone, onDismiss }: { message: string; tone: ToastTone; onDismiss: () => void }) {
  return <AstryxToast type={tone === 'danger' ? 'error' : 'info'} body={message} onDismiss={onDismiss} isAutoHide={false} autoHideDuration={TOAST_DURATION_MS} />;
}
/**
 * Toasts sit below the topbar, away from page actions. While a Modal is open, only toasts emitted inside that
 * modal render in its own slot above the header so prior toasts never cover the dialog header or topbar controls.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [hosts, setHosts] = useState<HTMLElement[]>([]);
  const modalHostRef = useRef<HTMLElement | null>(null);
  const nextId = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const modalHost = hosts.at(-1) ?? null;
  modalHostRef.current = modalHost;
  const forget = useCallback((removed: readonly ToastItem[]) => {
    for (const toast of removed) { clearTimeout(timers.current.get(toast.id)); timers.current.delete(toast.id); }
  }, []);
  const dismiss = useCallback((id: number) => {
    clearTimeout(timers.current.get(id)); timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);
  const dismissSeen = useCallback(() => {
    const now = Date.now();
    setToasts((current) => {
      const kept = current.filter((toast) => now - toast.shownAt < SEEN_AFTER_MS);
      forget(current.filter((toast) => !kept.includes(toast)));
      return kept.length === current.length ? current : kept;
    });
  }, [forget]);
  const showToast = useCallback((message: string, tone: ToastTone = "success") => {
    const id = nextId.current++;
    const now = Date.now();
    const host = modalHostRef.current;
    setToasts((current) => {
      // A new result replaces the results of earlier actions, so the two are never read together.
      // Toasts from the same action (shown within SEEN_AFTER_MS) stay. The same message is shown once;
      // repeating it restarts its display time as the newest toast.
      const others = current.filter((toast) => now - toast.shownAt < SEEN_AFTER_MS && (toast.message !== message || toast.tone !== tone));
      const next = [...others, { id, message, tone, shownAt: now, host }];
      forget([...current.filter((toast) => !others.includes(toast)), ...next.slice(0, -MAX_VISIBLE_TOASTS)]);
      return next.slice(-MAX_VISIBLE_TOASTS);
    });
    timers.current.set(id, setTimeout(() => dismiss(id), TOAST_DURATION_MS));
  }, [dismiss, forget]);
  const registerModal = useCallback((slot: HTMLElement) => {
    const now = Date.now();
    // Opening a modal dismisses prior non-danger toasts immediately regardless of age,
    // and older danger toasts as well; remaining prior-context danger toasts are never transplanted into the new modal.
    setToasts((current) => {
      const kept = current.filter((toast) => toast.tone === "danger" && now - toast.shownAt < SEEN_AFTER_MS);
      forget(current.filter((toast) => !kept.includes(toast)));
      return kept.length === current.length ? current : kept;
    });
    modalHostRef.current = slot;
    setHosts((current) => [...current.filter((host) => host !== slot), slot]);
    return () => {
      setHosts((current) => {
        const next = current.filter((host) => host !== slot);
        modalHostRef.current = next.at(-1) ?? null;
        return next;
      });
    };
  }, [forget]);
  // Starting another action (submitting a form) clears the results of earlier ones before its own result or error appears.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.addEventListener("submit", dismissSeen, true);
    return () => document.removeEventListener("submit", dismissSeen, true);
  }, [dismissSeen]);
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);
  const visibleToasts = modalHost ? toasts.filter((toast) => toast.host === modalHost) : toasts;
  const value = useMemo(() => ({ showToast, registerModal, dismissSeen }), [showToast, registerModal, dismissSeen]);
  return <ToastContext.Provider value={value}>
    {children}
    {typeof document !== "undefined" && createPortal(
      <div className="toast-region" aria-label="通知" aria-live="polite" aria-relevant="additions text">
        {visibleToasts.map((toast) => <Toast key={toast.id} message={toast.message} tone={toast.tone} onDismiss={() => dismiss(toast.id)} />)}
      </div>, modalHost ?? document.body,
    )}
  </ToastContext.Provider>;
}
function useToastContext(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("ToastProvider is required");
  return value;
}
export function useToast(): Pick<ToastContextValue, "showToast"> { return useToastContext(); }
/** Internal lifecycle API; callers use Modal rather than managing hosts. */
export function useModalRegistration(): ToastContextValue["registerModal"] { return useToastContext().registerModal; }
/** Internal: AppShell clears toasts already seen on the previous page. Shells without a ToastProvider get null. */
export function useSeenToastDismissal(): (() => void) | null { return useContext(ToastContext)?.dismissSeen ?? null; }
