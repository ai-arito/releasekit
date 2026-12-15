import { CaretDown } from "@phosphor-icons/react";
import type { ReactNode, SelectHTMLAttributes } from "react";
import { Notice } from "@service-arito/ui";
import { errorMessage } from "../../lib/api";

export { Button, Modal, Notice } from "@service-arito/ui";

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className="select"><select {...props}>{children}</select><CaretDown size={16} aria-hidden="true" /></span>;
}

export function ErrorNotice({ error, action, message }: { error: unknown; action?: ReactNode; message?: string }) {
  return <Notice announce tone="danger" actions={action}>{message ?? errorMessage(error)}</Notice>;
}
