import { Heading } from '@astryxdesign/core/Heading';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { Link as RouterLink } from 'react-router-dom';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@service-arito/ui';
import * as Sentry from "@sentry/react";
import { Children, isValidElement, createContext, useContext, useEffect, useId, type FormEvent, type ReactNode, type SelectHTMLAttributes } from "react";
import { useRouteError } from "react-router-dom";
import { Brand as SharedBrand, Button, LoadErrorScreen, Modal, Notice, PageHeading, Skeleton, EmptyState as SharedEmptyState, type ButtonVariant } from "@service-arito/ui";
export { Avatar, Button, Modal, Notice } from "@service-arito/ui";

export function Brand({ compact = false }: { compact?: boolean }) {
  return <SharedBrand service="account" compact={compact} />;
}

export { Field } from "@service-arito/ui";

export function Select({ children, value, onChange, disabled, required, name, id, label, 'aria-label': ariaLabel }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> & { label?: string; onChange?: (value: string) => void }) {
  const options = Children.toArray(children).filter(isValidElement<{ value: string; children: string; disabled?: boolean }>).map(option => ({ value: option.props.value, label: option.props.children, disabled: option.props.disabled }));
  return <Selector label={label ?? ariaLabel ?? ''} isLabelHidden id={id} value={String(value ?? '')} options={options} onChange={onChange} isDisabled={disabled} isRequired={required} htmlName={name} />;
}

export function LoadingScreen({ label }: { label: string }) {
  return <div className="loading-screen" role="status"><Spinner className="spinner" aria-hidden="true" /><span className="vh">{label}</span></div>;
}

export function EmptyState({ icon, label, action }: { icon: ReactNode; label: string; action?: ReactNode }) {
  return <SharedEmptyState icon={icon} title={label} actions={action} />;
}

export const PageScopeContext = createContext<string | null>(null);

export function PageHeader({ title, action }: { title: string; action?: ReactNode }) {
  const scope = useContext(PageScopeContext);
  return <PageHeading title={title} scope={scope ?? undefined} actions={action} />;
}

export function Section({ id, title, count, action, children, className }: { id?: string; title: string; count?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  const headingId = useId();
  return <section id={id} tabIndex={id ? -1 : undefined} className={`section${className ? ` ${className}` : ""}`} aria-labelledby={headingId}>
    <div className="section__head"><Heading level={2} id={headingId}>{title}</Heading>{count !== undefined && <span className="section__count">{count}</span>}{action && <div className="section__actions">{action}</div>}</div>
    {children}
  </section>;
}

export function SkeletonCards() {
  return <div className="skel-stack" aria-hidden="true"><Skeleton variant="row" /><Skeleton variant="row" /><Skeleton variant="row" /></div>;
}

export function LoadErrorNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <Notice announce tone="danger" actions={<Button variant="secondary" size="sm" onClick={onRetry}>再試行</Button>}>{message}</Notice>;
}

export function ConfirmModal({ open, title, confirmLabel, onConfirm, onClose, busy = false, danger = false, disabled = false, error, children }: {
  open: boolean; title: string; confirmLabel: ReactNode; onConfirm: () => void; onClose: () => void;
  busy?: boolean; danger?: boolean; disabled?: boolean; error?: string | null; children?: ReactNode;
}) {
  return <Modal open={open} title={title} size="confirm" dismissible={!busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={busy} onClick={onClose}>キャンセル</Button>
    <Button variant={danger ? "danger-solid" : "primary"} busy={busy} disabled={disabled} onClick={onConfirm}>{confirmLabel}</Button>
  </>}>
    {(children || error) && <div className="dialog-form">
      {children}
      {error && <Notice announce tone="danger">{error}</Notice>}
    </div>}
  </Modal>;
}

export function FormModal({ open, title, description, onClose, onSubmit, submitLabel, submitVariant = "primary", busy = false, submitDisabled = false, size, tall, footerStart, cancelLabel = "キャンセル", dismissible, className, children }: {
  open: boolean; title: string; description?: ReactNode; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  submitLabel: ReactNode; submitVariant?: ButtonVariant; busy?: boolean; submitDisabled?: boolean;
  size?: "default" | "sm" | "lg"; tall?: boolean; footerStart?: ReactNode; cancelLabel?: string; dismissible?: boolean; className?: string; children: ReactNode;
}) {
  const formId = useId();
  return <Modal open={open} title={title} description={description} size={size} tall={tall} className={className} dismissible={dismissible ?? !busy} onClose={onClose} footer={<>
    {footerStart && <span className="modal__foot-start">{footerStart}</span>}
    <Button variant="secondary" disabled={busy} onClick={onClose}>{cancelLabel}</Button>
    <Button type="submit" form={formId} variant={submitVariant} busy={busy} disabled={submitDisabled}>{submitLabel}</Button>
  </>}>
    <form id={formId} className="dialog-form" onSubmit={(event) => { event.preventDefault(); onSubmit(event); }}>{children}</form>
  </Modal>;
}

export function AppErrorScreen() {
  return <LoadErrorScreen service="account" termsHref="/terms" privacyHref="/privacy" supportHref="/app/support?from=account" onPrimary={() => window.location.reload()} />;
}

/** ルーターが受け止めた描画の失敗。ルーターの外のエラー境界には届かないので、ここで Sentry に送る。 */
export function RouteErrorScreen() {
  const error = useRouteError();
  useEffect(() => { Sentry.captureException(error); }, [error]);
  return <AppErrorScreen />;
}

function actionLinkLabel(children: ReactNode): string {
  return Children.toArray(children).map((child) => {
    if (typeof child === "string" || typeof child === "number") return String(child);
    if (!isValidElement<{ children?: ReactNode; "aria-hidden"?: boolean | "true" | "false" }>(child)) return "";
    if (child.props["aria-hidden"] === true || child.props["aria-hidden"] === "true") return "";
    return actionLinkLabel(child.props.children);
  }).join("");
}

export function ActionLink({ to, href, variant = 'primary', size = 'md', block, start, children, style, className, ...props }: Omit<import('react').ComponentProps<typeof AstryxButton>, 'label' | 'size' | 'variant'> & { onClick?: import('react').MouseEventHandler<HTMLButtonElement>; to?: string; state?: unknown; replace?: boolean; title?: string; variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md' | 'lg'; block?: boolean; start?: boolean }) {
  return <AstryxButton {...props} as={to === undefined ? undefined : RouterDestination} href={to ?? href} label={props['aria-label'] ?? actionLinkLabel(children)} variant={variant} size={size} width={block ? '100%' : undefined} className={`btn btn--${variant}${size === 'md' ? '' : ` btn--${size}`}${block ? ' btn--block' : ''}${className ? ` ${className}` : ''}`} style={{ height: `var(${size === 'sm' ? '--ctl-h-sm' : size === 'lg' ? '--ctl-h-lg' : '--ctl-h'})`, ...(start ? { justifyContent: 'flex-start', textAlign: 'start' } : {}), ...style }}><span className="button-content">{children}</span></AstryxButton>;
}
function RouterDestination({ href, ...props }: import('react').AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <RouterLink {...props} to={href!} />;
}
