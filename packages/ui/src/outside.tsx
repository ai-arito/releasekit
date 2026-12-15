import { Heading } from '@astryxdesign/core/Heading';
import { Tag } from './content.js';
import { Spinner } from '@astryxdesign/core/Spinner';
import { type ReactNode } from "react";
import {
  ClockCountdown,
  CloudSlash,
  EnvelopeSimple,
  Key,
  LinkBreak,
  SignOut,
} from "@phosphor-icons/react";
import type { ServiceId } from "@service-arito/brand";
import { Brand, Button } from "./primitives.js";
export type OutsideLayoutProps = {
  service: ServiceId | "links.releasekit.example.com";
  children: ReactNode;
  termsHref: string;
  privacyHref: string;
  supportHref?: string;
  onFeedback?: () => void;
  legalExtra?: ReactNode;
};
export function OutsideLayout({
  service,
  children,
  termsHref,
  privacyHref,
  onFeedback,
  supportHref,
  legalExtra,
}: OutsideLayoutProps) {
  return (
    <div className="outside">
      <header className="outside__head">
        {service === "links.releasekit.example.com" ? (
          <span className="brand">links.releasekit.example.com</span>
        ) : (
          <Brand service={service} />
        )}
      </header>
      <main className="outside__main">{children}</main>
      <footer className="outside__foot">
        <a href={termsHref}>利用規約</a>
        <a href={privacyHref}>プライバシー</a>
        {legalExtra}
        {supportHref && <a href={supportHref}>サポート</a>}
        {onFeedback && (
          <button type="button" onClick={onFeedback}>
            不具合の報告・ご意見
          </button>
        )}
      </footer>
    </div>
  );
}
export type OutsideScreenProps = Omit<OutsideLayoutProps, "children"> & {
  title: string;
  icon: ReactNode;
  actions: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
};
export function OutsideScreen({
  title,
  icon,
  actions,
  note,
  children,
  ...layout
}: OutsideScreenProps) {
  return (
    <OutsideLayout {...layout}>
      <div className="outside__card outside__card--state">
        <div className="state-icon" aria-hidden="true">
          {icon}
        </div>
        <Heading level={1}>{title}</Heading>
        {children}
        <div className="stack">{actions}</div>
        {note && <div className="outside__note">{note}</div>}
      </div>
    </OutsideLayout>
  );
}
export type LoginProvider = {
  id: string;
  label: string;
  icon: ReactNode;
  onClick?: () => void;
  busy?: boolean;
  href?: string;
  disabled?: boolean;
  disabledLabel?: string;
  actionLabel?: string;
};
export type LoginScreenProps = Omit<OutsideLayoutProps, "children"> & {
  onPasskey: () => void;
  passkeyBusy?: boolean;
  providers: readonly LoginProvider[];
  onEmail: () => void;
  createAccountHref: string;
  notice?: ReactNode;
  error?: ReactNode;
  methodOrder?: readonly string[];
  previousMethod?: string | null;
  passkeyDisabled?: boolean;
  passkeyLabel?: string;
  emailForm?: ReactNode;
  title?: string;
  hideCreateAccount?: boolean;
};
export function LoginScreen({
  onPasskey,
  passkeyBusy,
  providers,
  onEmail,
  createAccountHref,
  notice,
  error,
  methodOrder,
  previousMethod,
  passkeyDisabled,
  passkeyLabel = "パスキーでログイン",
  emailForm,
  title = "ログイン",
  hideCreateAccount = false,
  ...layout
}: LoginScreenProps) {
  const order = methodOrder ?? ["passkey", ...providers.map(p => p.id)];
  const previousTag = <Tag tone="outline" className="tag tag--outline">前回使用</Tag>;
  const methods = order.map((id, index) => {
    const previous = previousMethod === id;
    if (id === "passkey") return <Button key={id} className="login-btn login-btn--wrap" style={{ height: "auto", minHeight: "var(--ctl-h)" }} variant={index === 0 ? "primary" : "secondary"} block busy={passkeyBusy} disabled={passkeyDisabled} onClick={onPasskey}>
      <Key size={18} aria-hidden="true" />{passkeyLabel}{previous && previousTag}
    </Button>;
    const p = providers.find(provider => provider.id === id);
    if (!p) throw new Error(`Unknown login method: ${id}`);
    const content = <>{p.icon}{p.actionLabel ?? `${p.label} でログイン`}{previous && previousTag}{p.disabled && p.disabledLabel && <Tag tone="neutral" className="tag">{p.disabledLabel}</Tag>}</>;
    return p.href && !p.disabled ? <Button variant="secondary" key={id} className="provider" href={p.href}>{content}</Button> : <Button variant="secondary" key={id} type="button" className="provider" disabled={p.busy || p.disabled} aria-busy={p.busy || undefined} onClick={p.onClick}>{p.busy && <Spinner className="spinner" aria-hidden="true" />}{content}</Button>;
  });
  return (
    <OutsideLayout {...layout}>
      <div className="outside__card">
        <Heading level={1}>{title}</Heading>
        {error}
        <div className="stack">{methods}</div>
        <p className="or">または</p>
        {emailForm ?? (
          <Button className="login-btn login-btn--wrap" style={{ height: "auto", minHeight: "var(--ctl-h)" }} variant="secondary" block onClick={onEmail}>
            <EnvelopeSimple size={18} aria-hidden="true" />
            メールでログインリンクを受け取る
          </Button>
        )}
        {!hideCreateAccount && (
          <div className="outside__links">
            <Button variant="secondary" block href={createAccountHref}>
              アカウントを作成
            </Button>
          </div>
        )}
        {notice && <div className="legal-notice">{notice}</div>}
      </div>
    </OutsideLayout>
  );
}
export type StateScreenProps = Omit<OutsideLayoutProps, "children"> & {
  onPrimary: () => void;
  busy?: boolean;
  secondary?: ReactNode;
  note?: ReactNode;
};
export function SignedOutScreen({
  onPrimary,
  busy,
  secondary,
  ...layout
}: StateScreenProps) {
  return (
    <OutsideScreen
      {...layout}
      title="ログアウトしました"
      icon={<SignOut size={26} />}
      actions={
        <>
          <Button size="lg" block busy={busy} onClick={onPrimary}>
            ログイン
          </Button>
          {secondary}
        </>
      }
    />
  );
}
export function ExpiredScreen({
  onPrimary,
  busy,
  secondary,
  ...layout
}: StateScreenProps) {
  return (
    <OutsideScreen
      {...layout}
      title="有効期限が切れました"
      icon={<ClockCountdown size={26} />}
      actions={
        <>
          <Button size="lg" block busy={busy} onClick={onPrimary}>
            ログインして再開
          </Button>
          {secondary}
        </>
      }
    />
  );
}
export function LoadErrorScreen({
  onPrimary,
  busy,
  secondary,
  ...layout
}: StateScreenProps) {
  return (
    <OutsideScreen
      {...layout}
      title="読み込めませんでした"
      icon={<CloudSlash size={26} />}
      actions={
        <>
          <Button size="lg" block busy={busy} onClick={onPrimary}>
            再試行
          </Button>
          {secondary}
        </>
      }
    />
  );
}
export type DisabledLinkScreenProps = Omit<
  OutsideLayoutProps,
  "children" | "service"
> & { contactHref: string; contactLabel: string; linkLabel: string };
export function DisabledLinkScreen({
  contactHref,
  contactLabel,
  linkLabel,
  ...layout
}: DisabledLinkScreenProps) {
  return (
    <OutsideScreen
      {...layout}
      service="links.releasekit.example.com"
      title="このリンクは運営者が停止しました"
      icon={<LinkBreak size={26} />}
      actions={
        <Button size="lg" block  href={contactHref}>
          {contactLabel}
        </Button>
      }
      note={linkLabel}
    />
  );
}
