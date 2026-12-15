import { useEffect } from "react";
import { FeedbackDialog as SharedFeedbackDialog } from "@service-arito/ui";
import { captureViewport, sendFeedback, warmCaptureFonts } from "../lib/analytics";

export function FeedbackDialog({ open, onClose, account }: { open: boolean; onClose: () => void; account: { displayName: string; email: string } }) {
  useEffect(() => {
    if (open) warmCaptureFonts();
  }, [open]);

  return <SharedFeedbackDialog open={open} onClose={onClose} captureScreenshot={captureViewport}
    notice={<>直前の画面の操作の記録と、アカウント名（{account.displayName}）・メールアドレスも一緒に送られます。</>}
    onSubmit={async ({ message, screenshot }) => {
      await sendFeedback({ message, name: account.displayName, email: account.email }, screenshot ? { blob: screenshot } : null);
    }} />;
}
