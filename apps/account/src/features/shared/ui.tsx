import { CaretDown, type Icon } from "@phosphor-icons/react";
import { Button, Modal, Notice } from "@service-arito/ui";
import type { ChangeEventHandler, ReactNode } from "react";

export function InlineSelect({ as: Wrapper = "div", className = "inline-select", icon: Icon, iconSize = 15, label, value, onChange, children }: {
  as?: "div" | "span";
  className?: string;
  icon: Icon;
  iconSize?: 15 | 16;
  label: string;
  value: string;
  onChange: ChangeEventHandler<HTMLSelectElement>;
  children: ReactNode;
}) {
  return (
    <Wrapper className={className}>
      <Icon size={iconSize} className="inline-select__icon" aria-hidden="true" />
      <select aria-label={label} value={value} onChange={onChange}>
        {children}
      </select>
      <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
    </Wrapper>
  );
}

export function InfoModal({ secondary, ...props }: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  secondary?: boolean;
  children: ReactNode;
}) {
  return <Modal {...props} footer={<Button variant={secondary ? "secondary" : undefined} onClick={props.onClose}>閉じる</Button>} />;
}

export function missingActionSummary(feature: "バナー" | "更新履歴" | "リンク", canCreate: boolean, canUpdate: boolean, canDelete: boolean) {
  const actions = [];
  if (!canCreate) actions.push(feature === "バナー" ? "追加" : "作成");
  if (!canUpdate) actions.push("編集");
  if (!canDelete) actions.push("削除");
  return actions.length ? `${feature}の${actions.join("・")}` : null;
}

export function PageFetchError({ message, onRetry, busy, tone = "danger" }: {
  message: string;
  onRetry: () => void;
  busy?: boolean;
  tone?: "danger" | "info";
}) {
  const actions = <Button variant="secondary" size="sm" busy={busy} onClick={onRetry}>再試行</Button>;
  return <Notice tone={tone} announce={tone === "danger"} actions={actions}>{message}</Notice>;
}
