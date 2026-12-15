import * as Sentry from "@sentry/react";
import { FeedbackDialog } from "@service-arito/ui";
import { captureViewport } from "../lib/analytics";
import type { Session } from "../lib/types";

export const feedbackAvailable = () => Sentry.getClient() !== undefined;

export function Li1FeedbackDialog({ open, account, onClose }: { open: boolean; account: Session["account"]; onClose: () => void }) {
  return <FeedbackDialog open={open} onClose={onClose} captureScreenshot={captureViewport} onSubmit={async ({ message, screenshot }) => {
    const attachments = screenshot
      ? [{ filename: "screenshot.png", data: new Uint8Array(await screenshot.arrayBuffer()), contentType: "image/png" }]
      : [];
    await Sentry.sendFeedback({ message, name: account.displayName, email: account.email }, { includeReplay: true, attachments });
  }} />;
}
