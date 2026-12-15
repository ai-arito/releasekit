import { useEffect } from "react";
import { pageTitle, ACCOUNT_ORIGIN } from "@service-arito/brand";
import { supportHref } from "@service-arito/brand/contracts";
import { Button, OutsideScreen } from "@service-arito/ui";
import { WarningCircle } from "@phosphor-icons/react";

export function NotFoundPage() {
  useEffect(() => { document.title = pageTitle("li1", "ページが見つかりません"); }, []);
  return <OutsideScreen service="li1" termsHref={`${ACCOUNT_ORIGIN}/terms/li1`} privacyHref={`${ACCOUNT_ORIGIN}/privacy/li1`} supportHref={supportHref("li1")}
    title="ページが見つかりません" icon={<WarningCircle size={26} aria-hidden="true" />} actions={<Button variant="secondary" size="lg" block href="/">トップへ戻る</Button>} />;
}
