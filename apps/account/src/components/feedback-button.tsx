import { useState } from "react";
import { createPortal } from "react-dom";
import { FeedbackDialog } from "@service-arito/ui";
import { captureViewport, feedbackAvailable, sendFeedback, warmCaptureFonts, type FeedbackReporter } from "../lib/analytics";

export function useFeedback(reporter: FeedbackReporter | null) {
  const [open, setOpen] = useState(false);
  return {
    show: feedbackAvailable() ? () => { warmCaptureFonts(); setOpen(true); } : undefined,
    dialog: createPortal(<FeedbackDialog open={open} onClose={() => setOpen(false)} captureScreenshot={captureViewport} onSubmit={async ({ message, screenshot }) => {
      try { await sendFeedback(message, reporter, screenshot); }
      catch { throw new Error("送信できませんでした。時間をおいてもう一度お試しください。"); }
    }} />, document.body),
  };
}
export function FeedbackButton({ reporter }: { reporter: FeedbackReporter | null }) {
  const feedback = useFeedback(reporter);
  if (!feedback.show) return null;
  return <><button type="button" className="feedback-link" onClick={feedback.show}>不具合の報告・ご意見</button>{feedback.dialog}</>;
}
