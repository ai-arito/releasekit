import { CaretDown } from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode, type SelectHTMLAttributes } from "react";
import { ApiClientError, errorMessage } from "../lib/api";
import { onSignedIn, reauthHref, REAUTH_WINDOW } from "../lib/auth";
import { buttonClass, Notice } from "@service-arito/ui";

export { Button, Modal, Notice } from "@service-arito/ui";

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className="select"><select {...props}>{children}</select><CaretDown size={16} aria-hidden="true" /></span>;
}

export function isAuthExpired(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 401;
}

export function ErrorNotice({ error, action, message }: { error: unknown; action?: ReactNode; message?: string }) {
  const expired = isAuthExpired(error);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => { setSignedIn(false); if (expired) return onSignedIn(() => setSignedIn(true)); }, [error, expired]);
  if (signedIn) return null;
  if (expired) return <Notice announce tone="danger" actions={<a className={buttonClass({ variant: "secondary", size: "sm" })} href={reauthHref} target={REAUTH_WINDOW}>ログイン</a>}>ログインの有効期限が切れました。</Notice>;
  return <Notice announce tone="danger" actions={action}>{message ?? errorMessage(error)}</Notice>;
}
