import type { SelectHTMLAttributes } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { Button, Notice } from "@service-arito/ui";

export { Button, Notice };

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="select">
      <select {...props}>{children}</select>
      <CaretDown size={16} aria-hidden="true" />
    </span>
  );
}

export function PageFetchError({
  message,
  onRetry,
  busy = false,
}: {
  message: string;
  onRetry: () => void;
  busy?: boolean;
}) {
  return (
    <Notice
      announce
      tone="danger"
      actions={
        <Button variant="secondary" size="sm" busy={busy} onClick={onRetry}>
          再試行
        </Button>
      }
    >
      {message}
    </Notice>
  );
}
