import { Popover as AstryxPopover } from '@astryxdesign/core/Popover';
import {
  useEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { MOBILE_SHELL_QUERY } from "@service-arito/brand";
let scrollLocks = 0;
let previousOverflow = "";
export function lockPageScroll(): () => void {
  if (scrollLocks++ === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  return () => {
    if (--scrollLocks === 0) document.body.style.overflow = previousOverflow;
  };
}
export function useMobileShell(): boolean {
  const [mobile, setMobile] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia(MOBILE_SHELL_QUERY).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_SHELL_QUERY);
    const change = () => setMobile(mq.matches);
    change();
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, []);
  return mobile;
}
/** Astryx handles anchoring, Escape, outside dismissal and the mobile sheet. */
export function Popover({ open, onClose, label, anchor, className, children, placement = 'below' }: {
  open: boolean; onClose: () => void; label: string; anchor: RefObject<HTMLElement | null>; className: string; children: ReactNode; placement?: 'below' | 'account';
}) {
  return <AstryxPopover isOpen={open} onOpenChange={next => { if (!next) onClose(); }} label={label}
    anchorRef={anchor as RefObject<HTMLElement>} placement={placement === 'account' ? 'above' : 'below'} alignment="start"
    presentation="adaptive" padding={0} className={className} content={children} />;
}
