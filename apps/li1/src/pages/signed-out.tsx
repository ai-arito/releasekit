import { pageTitle, ACCOUNT_ORIGIN } from "@service-arito/brand";
import { supportHref } from "@service-arito/brand/contracts";
import { SignedOutScreen } from "@service-arito/ui";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { managementPath, parseContext } from "../../shared/management-context";

export function SignedOutPage() {
  const { search } = useLocation();
  const context = parseContext(search);
  useEffect(() => { document.title = pageTitle("li1", "ログアウトしました"); }, []);
  return <SignedOutScreen service="li1" termsHref={`${ACCOUNT_ORIGIN}/terms/li1`} privacyHref={`${ACCOUNT_ORIGIN}/privacy/li1`} supportHref={supportHref("li1")}
    onPrimary={() => {
      try { sessionStorage.removeItem("li1:sso-attempt"); } catch {}
      window.location.assign(`/api/v1/auth/start?next=${encodeURIComponent(managementPath(context ?? {}))}`);
    }} />;
}
