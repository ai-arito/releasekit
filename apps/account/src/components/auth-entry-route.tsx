import { defaultHomePath, explicitOverviewReturnPath } from "../../shared/account-types";
import { allowsWasmOnPath, isSensitiveAuthPath } from "../../shared/tracking";
import { isOutsideAppPath } from "../../shared/auth-return-path";
import { AuthProvidersRequest, type AuthProviders } from "../lib/auth-providers";
import { authReturnPath } from "../lib/auth-return";
import { useEffect, useState } from "react";
import { Navigate, Outlet, useSearchParams } from "react-router-dom";
import { api, ApiClientError, errorMessage } from "../lib/api";
import type { AccountSnapshot } from "../lib/types";
import { Button, LoadingScreen } from "./ui";
import { AuthErrorState } from "./auth-layout";

type AuthState =
  | { status: "checking" }
  | { status: "authenticated"; home: string }
  | { status: "unauthenticated"; providers: Promise<AuthProviders> }
  | { status: "error"; message: string };

export function AuthEntryRoute() {
  const [search] = useSearchParams();
  const [authState, setAuthState] = useState<AuthState>({ status: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setAuthState({ status: "checking" });

    const providers = api<AuthProviders>("/auth/providers", { signal: controller.signal });
    void providers.catch(() => undefined);
    void api<AccountSnapshot>("/account/me", { signal: controller.signal })
      .then((snapshot) => {
        if (active) setAuthState({ status: "authenticated", home: defaultHomePath(snapshot.user.defaultHomeService) });
      })
      .catch((caught: unknown) => {
        if (!active) return;
        if (caught instanceof ApiClientError && caught.status === 401) {
          setAuthState({ status: "unauthenticated", providers });
          return;
        }
        setAuthState({ status: "error", message: errorMessage(caught) });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt]);

  let next: string;
  try { next = authReturnPath(search.get("next")); } catch (error) { return <AuthErrorState title="続けられませんでした" message={errorMessage(error)} />; }
  if (authState.status === "authenticated") {
    const target = search.has("next") ? explicitOverviewReturnPath(next) : authState.home;
    const { pathname } = new URL(target, window.location.origin);
    if (isOutsideAppPath(target) || allowsWasmOnPath(pathname) || !isSensitiveAuthPath(pathname)) {
      return <PageRedirect to={target} />;
    }
    return <Navigate to={target} replace />;
  }
  if (authState.status === "unauthenticated") return <AuthProvidersRequest.Provider value={authState.providers}><Outlet /></AuthProvidersRequest.Provider>;
  if (authState.status === "error") {
    return (
      <AuthErrorState title="続けられませんでした" message={authState.message}>
        <Button size="lg" block onClick={() => setAttempt((current) => current + 1)}>再試行</Button>
      </AuthErrorState>
    );
  }
  return <LoadingScreen label="ログイン状態を確認しています" />;
}

function PageRedirect({ to }: { to: string }) {
  useEffect(() => { window.location.replace(to); }, [to]);
  return <LoadingScreen label="移動しています" />;
}
