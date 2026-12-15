import { ChatCircleText } from "@phosphor-icons/react";
import * as Sentry from "@sentry/react";
import { FeedbackDialog, buttonClass } from "@service-arito/ui";
import { useEffect, useState } from "react";
import { captureViewport, warmCaptureFonts } from "../analytics";

type Reporter = { email: string; displayName: string };

export function useFeedbackDialog(reporter: Reporter | null) {
  const [open, setOpen] = useState(false);
  const enabled = Sentry.getClient() !== undefined;
  useEffect(() => {
    if (open) warmCaptureFonts();
  }, [open]);
  return {
    enabled,
    open: () => setOpen(true),
    dialog: <FeedbackDialog open={open} onClose={() => setOpen(false)} captureScreenshot={captureViewport} onSubmit={async ({ message, screenshot }) => {
      try {
        await Sentry.sendFeedback(reporter ? { message, name: reporter.displayName, email: reporter.email } : { message }, {
          includeReplay: true, attachments: screenshot ? [{ filename: "screenshot.png", data: new Uint8Array(await screenshot.arrayBuffer()), contentType: "image/png" }] : undefined,
        });
      } catch { throw new Error("送信できませんでした。時間をおいてもう一度お試しください。"); }
    }} />,
  };
}
export function FeedbackButton({ reporter }: { reporter: Reporter }) {
  const feedback = useFeedbackDialog(reporter);
  return feedback.enabled ? <><button type="button" className={buttonClass({ variant: "ghost" })} onClick={feedback.open}><ChatCircleText size={16} aria-hidden="true" />不具合の報告・ご意見</button>{feedback.dialog}</> : null;
}
export function FeedbackLink() {
  const feedback = useFeedbackDialog(null);
  return feedback.enabled ? <><button type="button" className="backdrop__link" onClick={feedback.open}>不具合の報告・ご意見</button>{feedback.dialog}</> : null;
}
