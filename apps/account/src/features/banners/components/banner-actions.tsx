import { BannerDialog } from "./lazy-editor";
import { CopySimple, Pause, PencilSimple, Play, Trash } from "@phosphor-icons/react";
import { Button, IconButton } from "@service-arito/ui";
import type { BannerDisplayState } from "../lib/banner-context";
import type { ManagedBanner } from "../lib/types";

export const stateLabels = { active: "公開中", scheduled: "予約", paused: "停止中", ended: "終了" };

export type BannerView = {
  banner: ManagedBanner;
  state: BannerDisplayState;
  languages: readonly { locale: string; isDefault: boolean }[];
  singleLanguage: boolean;
  sharedFromCircle: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  pausing: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onTogglePause: () => void;
};

export function BannerActions({ view, compact = false }: { view: BannerView; compact?: boolean }) {
  const { banner, canUpdate, canDuplicate, canDelete, pausing } = view;
  const edit = { label: "編集", icon: PencilSimple, onClick: view.onEdit, variant: "primary", allowed: canUpdate } as const;
  const toggle = {
    label: banner.paused ? "再開" : "一時停止",
    icon: banner.paused ? Play : Pause,
    onClick: view.onTogglePause,
    variant: "secondary", allowed: canUpdate,
  } as const;
  const copy = { label: "複製", icon: CopySimple, onClick: view.onDuplicate, variant: "ghost", allowed: canDuplicate } as const;
  const remove = { label: "削除", icon: Trash, onClick: view.onDelete, variant: "danger", allowed: canDelete } as const;
  const actions = compact ? [toggle, copy, edit, remove] : [edit, toggle, copy, remove];
  return actions.map(action => {
    if (!action.allowed) return null;
    const { label, icon: Icon, onClick, variant } = action;
    const intent = action === edit || action === copy ? BannerDialog.intent : undefined;
    const disabled = action === toggle ? pausing : undefined;
    const title = action !== toggle ? label : banner.paused
      ? "表示期間を変えず、公開を再開します。" : "表示期間を変えず、公開から外します。";
    return compact ? (
      <IconButton key={variant} label={label} title={title} disabled={disabled} {...intent} onClick={onClick}>
        <Icon size={16} aria-hidden="true" />
      </IconButton>
    ) : (
      <Button key={variant} variant={variant} size="sm" disabled={disabled} {...intent} onClick={onClick}>
        <Icon size={15} aria-hidden="true" />{label}
      </Button>
    );
  });
}
