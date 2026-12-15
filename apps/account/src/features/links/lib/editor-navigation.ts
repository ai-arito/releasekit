import type { Blocker } from "react-router-dom";

type Confirm = (discard: () => void, keepEditing?: () => void) => void;

export function shouldBlockDirtyEditPop(dirty: boolean, historyAction: string): boolean {
  return dirty && historyAction === "POP";
}

export function confirmBlockedEditorNavigation(blocker: Blocker, confirm: Confirm): void {
  if (blocker.state === "blocked") confirm(() => blocker.proceed(), () => blocker.reset());
}
