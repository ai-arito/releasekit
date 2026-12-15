import type { FeedbackSubmission } from "@service-arito/ui";
import { captureViewportBlob, sendFeedback } from "../lib/analytics";
export async function submitFeedback({
  message,
  screenshot,
}: FeedbackSubmission): Promise<void> {
  await sendFeedback(
    message,
    screenshot
      ? {
          blob: screenshot,
          data: new Uint8Array(await screenshot.arrayBuffer()),
        }
      : null,
  );
}
export async function captureFeedback(): Promise<Blob> {
  return captureViewportBlob();
}
