import { pageTitle } from "@service-arito/brand";
import { useEffect } from "react";
import * as Sentry from "@sentry/react";
import { useRouteError } from "react-router-dom";
import { ArrowClockwise, WarningCircle } from "@phosphor-icons/react";
import { Button, OutsideScreen } from "@service-arito/ui";
import { outsideLinks, useOutsideActions } from "./backdrop";
export function CrashScreen() {
  const outside = useOutsideActions();
  const error = useRouteError();
  useEffect(() => {
    Sentry.captureException(error);
    document.title = pageTitle("banner", "表示できませんでした");
  }, [error]);
  return (
    <>
      <OutsideScreen
        {...outsideLinks}
        onFeedback={outside.onFeedback}
        title="表示できませんでした"
        icon={<WarningCircle size={28} />}
        actions={
          <>
            <Button size="lg" block onClick={() => window.location.reload()}>
              <ArrowClockwise size={18} aria-hidden="true" />
              再読み込み
            </Button>
            {outside.versionButton}
          </>
        }
      />
      {outside.dialogs}
    </>
  );
}
