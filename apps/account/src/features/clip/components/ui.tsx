import type { ReactNode } from "react";
import { Button, Modal, Notice } from "@service-arito/ui";

export { Button, Notice };

export { PageFetchError } from "../../shared/ui";

export function ConfirmAction({ open, title, onClose, busy, disabled, onConfirm, action = "削除する", tone = "danger", children }: {
  open: boolean; title: string; onClose: () => void; busy: boolean; disabled?: boolean;
  onConfirm: () => void; action?: string; tone?: "warning" | "danger"; children: string;
}) {
  return (
    <Modal open={open} title={title} onClose={onClose}>
      <div className="clip-modal-stack form-stack">
        <Notice tone={tone}>{children}</Notice>
        <div className="clip-modal-actions form-actions">
          <Button variant="secondary" onClick={onClose}>キャンセル</Button>
          <Button variant="danger-solid" busy={busy} disabled={disabled} onClick={() => void onConfirm()}>{action}</Button>
        </div>
      </div>
    </Modal>
  );
}

export function DocsTable({ label, columns, children }: {
  label: string;
  columns: string[];
  children: ReactNode;
}) {
  return (
    <div className="clip-docs-table-wrap" tabIndex={0} role="region" aria-label={label}>
      <table className="clip-docs-table">
        <thead>
          <tr>{columns.map(title => <th key={title} scope="col">{title}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
