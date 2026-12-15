import { isOutsideAppPath } from "../../shared/auth-return-path";
import { authReturnPath } from "../lib/auth-return";
import { useEffect, useState } from "react";
import { Navigate, Outlet, useSearchParams } from "react-router-dom";
import { api, ApiClientError, errorMessage } from "../lib/api";
import type { AccountSnapshot } from "../lib/types";
import { Button, LoadingScreen } from "./ui";
import { AuthErrorState } from "./auth-layout";

type AuthState =
  | { status: "checking" }
  | { status: "authenticated" }
  | { status: "unauthenticated" }
  | { status: "error"; message: string };

export function AuthEntryRoute() {
  const [search] = useSearchParams();
  const [authState, setAuthState] = useState<AuthState>({ status: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setAuthState({ status: "checking" });

    void api<AccountSnapshot>("/account/me", { signal: controller.signal })
      .then(() => {
        if (active) setAuthState({ status: "authenticated" });
      })
      .catch((caught: unknown) => {
        if (!active) return;
        if (caught instanceof ApiClientError && caught.status === 401) {
          setAuthState({ status: "unauthenticated" });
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
    if (isOutsideAppPath(next)) return <PageRedirect to={next} />;
    return <Navigate to={next} replace />;
  }
  if (authState.status === "unauthenticated") return <Outlet />;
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
