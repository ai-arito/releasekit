import { useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { LayoutFooter } from '@astryxdesign/core/Layout';
import { useModalRegistration } from './toast.js';
import { useMobileShell } from './overlays.js';
export type ModalProps = {
  /** default 520 / sm 440 / lg 960. `confirm` is a question dialog: no close button, the footer holds キャンセル and the verb. */
  size?: "default" | "sm" | "lg" | "confirm";
  /** Fixed height for editors with their own scrolling panes (with `lg`). */
  tall?: boolean;
  open: boolean;
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  dismissible?: boolean;
  className?: string;
  footer?: ReactNode;
};
export function Modal({ open, title, description, onClose, children, size = 'default', dismissible = true, className = '', footer, tall = false }: ModalProps) {
  const toastSlot = useRef<HTMLDivElement>(null);
  const descriptionId = useId();
  const registerModal = useModalRegistration();
  const mobile = useMobileShell();
  useLayoutEffect(() => {
    if (!open || !toastSlot.current) return;
    return registerModal(toastSlot.current);
  }, [open, registerModal]);
  return <Dialog isOpen={open} onOpenChange={next => { if (!next && dismissible) onClose(); }}
    purpose={dismissible ? 'info' : 'required'} padding={0}
    width={mobile ? '100%' : size === 'lg' ? 960 : size === 'sm' || size === 'confirm' ? 440 : 520}
    maxHeight="calc(100dvh - 32px)" position={mobile ? { bottom: 0 } : undefined}
    role={size === 'confirm' ? 'alertdialog' : undefined}
    aria-describedby={description ? descriptionId : undefined}
    className={`modal${tall ? ' modal--tall' : ''}${size === 'confirm' ? ' modal--confirm' : ''} ${className}`}>
    <div ref={toastSlot} className="modal__toasts" />
    <DialogHeader style={{ padding: mobile ? "var(--space-3) var(--space-2) var(--space-3) var(--space-4)" : "var(--space-5) var(--space-4) var(--space-4) var(--space-6)" }} title={title} onOpenChange={size !== 'confirm' && dismissible ? next => { if (!next) onClose(); } : undefined} />
    {description && <div id={descriptionId} className="modal__description">{description}</div>}
    <div className="modal__body">{children}</div>
    {footer && <LayoutFooter padding={mobile ? 4 : 6} hasDivider className="modal__foot">{footer}</LayoutFooter>}
  </Dialog>;
}
