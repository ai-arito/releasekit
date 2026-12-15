import { ACCOUNT_ORIGIN } from "@service-arito/brand";
import { supportHref } from "@service-arito/brand/contracts";
import { useState } from "react";
import { Button, FeedbackDialog } from "@service-arito/ui";
import { version } from "../../package.json";
import { useChangelog } from "./changelog-button";
import { captureFeedback, submitFeedback } from "./feedback-button";
import { feedbackAvailable } from "../lib/analytics";
export const outsideLinks = {
  service: "banner" as const,
  termsHref: `${ACCOUNT_ORIGIN}/terms/banner`,
  privacyHref: `${ACCOUNT_ORIGIN}/privacy/banner`,
  supportHref: supportHref("banner"),
};

export function useOutsideActions() {
  const changelog = useChangelog();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  return {
    onFeedback: feedbackAvailable() ? () => setFeedbackOpen(true) : undefined,
    versionButton: (
      <Button variant="ghost" block onClick={() => void changelog.show()}>
        v{version} 更新履歴
      </Button>
    ),
    dialogs: (
      <>
        {changelog.dialog}
        {feedbackAvailable() && (
          <FeedbackDialog
            open={feedbackOpen}
            onClose={() => setFeedbackOpen(false)}
            captureScreenshot={captureFeedback}
            onSubmit={submitFeedback}
          />
        )}
      </>
    ),
  };
}
