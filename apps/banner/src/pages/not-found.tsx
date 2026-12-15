import { pageTitle } from "@service-arito/brand";
import { useEffect } from "react";
import { Question } from "@phosphor-icons/react";
import { OutsideScreen, buttonClass } from "@service-arito/ui";
import { outsideLinks, useOutsideActions } from "../components/backdrop";
export function NotFoundPage() {
  const outside = useOutsideActions();
  useEffect(() => {
    document.title = pageTitle("banner", "ページが見つかりません");
  }, []);
  return (
    <>
      <OutsideScreen
        {...outsideLinks}
        onFeedback={outside.onFeedback}
        title="ページが見つかりません"
        icon={<Question size={28} />}
        note="404"
        actions={
          <>
            <a className={buttonClass({ variant: "secondary", size: "lg", block: true })} href="/app">
              バナーへ戻る
            </a>
            {outside.versionButton}
          </>
        }
      />
      {outside.dialogs}
    </>
  );
}
