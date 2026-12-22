import { useEffect } from "react";
import { useRouteError } from "react-router-dom";
import { LoadErrorScreen, Spinner } from "@service-arito/ui";
import { captureException } from "../lib/analytics";

export function LoadingScreen({ label }: { label: string }) {
  return <div className="loading-screen" role="status"><Spinner className="spinner" aria-hidden="true" /><span className="vh">{label}</span></div>;
}

export function AppErrorScreen() {
  return <LoadErrorScreen service="account" termsHref="/terms" privacyHref="/privacy" supportHref="/app/support?from=account" onPrimary={() => window.location.reload()} />;
}

/** ルーターが受け止めた描画の失敗。ルーターの外のエラー境界には届かないので、ここで Sentry に送る。 */
export function RouteErrorScreen() {
  const error = useRouteError();
  useEffect(() => { captureException(error); }, [error]);
  return <AppErrorScreen />;
}
