import { LoadErrorScreen, useSessionRevalidation } from "@service-arito/ui";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import type { LogoutResponse, LogoutScope } from "@service-arito/brand/contracts";
import { api, ApiClientError, errorMessage, jsonBody, onSessionExpired } from "../lib/api";
import { applyTheme } from "../lib/theme";
import type { AccountBootstrap, AccountSnapshot } from "../lib/types";
import { Button, Notice } from "../components/ui";
import { AccountShellSkeleton } from "../components/account-shell-skeleton";
import { useWebMcpTools } from "../lib/webmcp";
import { useSentryUser } from "../lib/analytics";
import { useFeedback } from "../components/feedback-button";

type AccountContextValue = {
  snapshot: AccountSnapshot;
  bootstrap: AccountBootstrap;
  refresh: () => Promise<void>;
  patchUser: (patch: Partial<AccountSnapshot["user"]>) => void;
  logout: (scope: LogoutScope) => Promise<void>;
};

const AccountContext = createContext<AccountContextValue | null>(null);

function requestedCircleIdFromLocation(pathname: string, search: string): string | null {
  const pathMatch = /^\/app\/circles\/([^/]+)/.exec(pathname);
  if (pathMatch?.[1]) return pathMatch[1];
  const queryCircle = new URLSearchParams(search).get("circle");
  return queryCircle && queryCircle.length > 0 ? queryCircle : null;
}

export function AccountProvider({ children }: { children: ReactNode }) {
  useWebMcpTools();
  const [bootstrap, setBootstrap] = useState<AccountBootstrap | null>(null);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const hadSession = useRef(false);
  const loggingOut = useRef(false);
  const expiredDuringLogout = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const feedback = useFeedback(null);
  const locationRef = useRef({ pathname: location.pathname, search: location.search });
  locationRef.current = { pathname: location.pathname, search: location.search };

  const expireSession = useCallback(() => {
    if (loggingOut.current) { expiredDuringLogout.current = true; return; }
    applyTheme("system");
    setUnauthenticated(true);
    setBootstrap(null);
  }, []);
  useEffect(() => onSessionExpired(expireSession), [expireSession]);

  const logout = useCallback(async (scope: LogoutScope) => {
    loggingOut.current = true;
    expiredDuringLogout.current = false;
    try {
      await api<LogoutResponse>("/auth/logout", { method: "POST", ...jsonBody({ scope }) });
    } catch (error) {
      loggingOut.current = false;
      if (expiredDuringLogout.current) expireSession();
      throw error;
    }
    applyTheme("system");
    navigate("/signed-out", { replace: true });
  }, [expireSession, navigate]);

  const patchUser = useCallback((patch: Partial<AccountSnapshot["user"]>) => {
    setBootstrap((current) => current ? { ...current, user: { ...current.user, ...patch } } : current);
  }, []);

  // A save can finish during a focus refresh. Don't apply the pre-save response.
  const revision = useRef(0);
  const revalidate = useSessionRevalidation(
    async signal => {
      let started: number;
      let value: AccountBootstrap;
      do {
        started = revision.current;
        const requestedCircleId = requestedCircleIdFromLocation(locationRef.current.pathname, locationRef.current.search);
        const query = requestedCircleId ? `&circleId=${encodeURIComponent(requestedCircleId)}` : "";
        value = await api<AccountBootstrap>(`/account/bootstrap?works=omit${query}`, { signal });
      } while (!signal.aborted && started !== revision.current);
      return value;
    },
    value => { hadSession.current = true; setBootstrap(value); applyTheme(value.user.theme); setUnauthenticated(false); setLoadError(null); },
    error => {
      if (error instanceof ApiClientError && error.status === 401) { expireSession(); return; }
      setLoadError(errorMessage(error));
    },
  );

  const refresh = useCallback(() => {
    revision.current++;
    return revalidate();
  }, [revalidate]);

  useSentryUser(bootstrap?.user ?? null);
  const value = useMemo(() => bootstrap ? { snapshot: bootstrap, bootstrap, refresh, patchUser, logout } : null, [bootstrap, refresh, patchUser, logout]);
  if (unauthenticated) return <Navigate to={`/${hadSession.current ? "expired" : "login"}?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (loadError && !value) return <><LoadErrorScreen service="account" termsHref="/terms" privacyHref="/privacy" supportHref="/app/support?from=account" onFeedback={feedback.show} busy={retrying}
    note={<Notice announce tone="danger">{loadError}</Notice>} onPrimary={() => { setRetrying(true); void refresh().finally(() => setRetrying(false)); }} />{feedback.dialog}</>;
  if (!value) return <><AccountShellSkeleton label="アカウントを読み込んでいます" />{feedback.dialog}</>;
  if (value.snapshot.passkeys.length === 0) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/register/passkey?next=${encodeURIComponent(next)}`} replace />;
  }
  return <AccountContext.Provider value={value}>{loadError && <Notice announce tone="danger" actions={<Button variant="secondary" size="sm" onClick={() => void refresh()}>再読み込み</Button>}>{loadError}</Notice>}<div inert={Boolean(loadError) || undefined}>{children}</div></AccountContext.Provider>;
}

export function useAccount(): AccountContextValue {
  const value = useContext(AccountContext);
  if (!value) throw new Error("AccountProvider is required");
  return value;
}
