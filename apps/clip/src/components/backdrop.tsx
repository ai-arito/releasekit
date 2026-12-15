import { ACCOUNT_ORIGIN } from "@service-arito/brand";
import type { ReactNode } from "react";
import { OutsideLayout } from "@service-arito/ui";
import { supportHref } from "@service-arito/brand/contracts";
import { useFeedbackDialog } from "./support";
import { ChangelogButton } from "./changelog";


export function Backdrop({ children, busy }: { children: ReactNode; busy?: boolean }) {
  const feedback = useFeedbackDialog(null);
  return <><OutsideLayout service="clip" termsHref={`${ACCOUNT_ORIGIN}/terms/clip`} privacyHref={`${ACCOUNT_ORIGIN}/privacy/clip`} supportHref={supportHref("clip")}
    onFeedback={feedback.enabled ? feedback.open : undefined}><div className="clip-gate" aria-busy={busy || undefined}>{children}<ChangelogButton /></div></OutsideLayout>{feedback.dialog}</>;
}

export function Mark({ children }: { children: ReactNode }) {
  return <span className="state-icon" aria-hidden="true">{children}</span>;
}
