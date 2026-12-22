import { ArrowClockwise, ArrowCounterClockwise } from "@phosphor-icons/react";
import { IconButton } from "@service-arito/ui";

type Props = {
  history: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void };
  disabled: boolean;
};

export function DraftHistoryButtons({ history, disabled }: Props) {
  return <>
    <IconButton label="元に戻す" disabled={disabled || !history.canUndo} onClick={history.undo}>
      <ArrowCounterClockwise size={16} aria-hidden="true" />
    </IconButton>
    <IconButton label="やり直す" disabled={disabled || !history.canRedo} onClick={history.redo}>
      <ArrowClockwise size={16} aria-hidden="true" />
    </IconButton>
  </>;
}
