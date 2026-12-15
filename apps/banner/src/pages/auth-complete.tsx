import { pageTitle } from "@service-arito/brand";
import { useEffect } from "react";
import { Check } from "@phosphor-icons/react";
import { Button, OutsideScreen } from "@service-arito/ui";
import { outsideLinks, useOutsideActions } from "../components/backdrop";
import { clearSignInAttempt, notifySignedIn } from "../lib/auth";
export function AuthCompletePage() {
  const outside = useOutsideActions();
  useEffect(() => {
    document.title = pageTitle("banner", "ログインしました");
    clearSignInAttempt();
    notifySignedIn();
    window.close();
  }, []);
  return (
    <>
      <OutsideScreen
        {...outsideLinks}
        onFeedback={outside.onFeedback}
        title="ログインしました"
        icon={<Check size={28} />}
        actions={
          <>
            <Button size="lg" block onClick={() => window.close()}>
              閉じる
            </Button>
            {outside.versionButton}
          </>
        }
      />
      {outside.dialogs}
    </>
  );
}
