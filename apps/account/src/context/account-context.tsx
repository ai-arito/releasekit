import { LoadErrorScreen, useSessionRevalidation } from "@service-arito/ui";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import type { LogoutResponse, LogoutScope } from "@service-arito/brand/contracts";
import { api, ApiClientError, errorMessage, jsonBody, onSessionExpired } from "../lib/api";
import { setCacheUser, clearCache } from "../lib/api-cache";
import { parseWorkContext } from "../lib/work-context";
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
  renamePasskey: (id: string, name: string) => void;
  patchUser: (patch: Partial<AccountSnapshot["user"]>) => void;
  logout: (scope: LogoutScope) => Promise<void>;
};

const AccountContext = createContext<AccountContextValue | null>(null);

export function AccountProvider({
  children,
  unauthenticatedFallback,
  loadingScreen,
  loadErrorSupportHref,
}: {
  children: ReactNode;
  unauthenticatedFallback?: ReactNode;
  loadingScreen?: ReactNode;
  loadErrorSupportHref?: string;
}) {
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
    clearCache();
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

  const renamePasskey = useCallback((id: string, name: string) => {
    setBootstrap(current => current ? {
      ...current, passkeys: current.passkeys.map(key => key.id === id ? { ...key, name } : key),
    } : current);
  }, []);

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
        const { pathname, search } = locationRef.current;
        const target = parseWorkContext(pathname + search);
        const query = new URLSearchParams({ works: "omit" });
        if (target?.circleId) {
          query.set("circleId", target.circleId);
          if (target.workId) query.set("workId", target.workId);
        }
        value = await api<AccountBootstrap>(`/account/bootstrap?${query}`, { signal });
      } while (!signal.aborted && started !== revision.current);
      return value;
    },
    value => {
      hadSession.current = true;
      setCacheUser(value.user.id, value.workContext.revision);
      if (bootstrap && (bootstrap.user.developerMode !== value.user.developerMode ||
          bootstrap.selectedCircle?.role !== value.selectedCircle?.role ||
          JSON.stringify(bootstrap.selectedCircle?.permissions) !== JSON.stringify(value.selectedCircle?.permissions) ||
          JSON.stringify(bootstrap.circles) !== JSON.stringify(value.circles))) clearCache();
      setBootstrap(current => JSON.stringify(current) === JSON.stringify(value) ? current : value);
      applyTheme(value.user.theme);
      setUnauthenticated(false);
      setLoadError(null);
    },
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
  const value = useMemo(() => bootstrap ? { snapshot: bootstrap, bootstrap, refresh, patchUser, renamePasskey, logout } : null, [bootstrap, refresh, patchUser, renamePasskey, logout]);
  if (unauthenticated) {
    if (!hadSession.current && unauthenticatedFallback !== undefined) return unauthenticatedFallback;
    const path = location.pathname + location.search;
    const query = path === "/app" ? "" : `?next=${encodeURIComponent(path)}`;
    return <Navigate to={`/${hadSession.current ? "expired" : "login"}${query}`} replace />;
  }
  if (loadError && !value) return <><LoadErrorScreen service="account" termsHref="/terms" privacyHref="/privacy" supportHref={loadErrorSupportHref ?? "/app/support?from=account"} onFeedback={feedback.show} busy={retrying}
    note={<Notice announce tone="danger">{loadError}</Notice>} onPrimary={() => { setRetrying(true); void refresh().finally(() => setRetrying(false)); }} />{feedback.dialog}</>;
  if (!value) return <>{loadingScreen ?? <AccountShellSkeleton label="アカウントを読み込んでいます" />}{feedback.dialog}</>;
  if (value.snapshot.passkeys.length === 0) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/register/passkey?next=${encodeURIComponent(next)}`} replace />;
  }
  return <AccountContext.Provider key={value.snapshot.user.id} value={value}>{loadError && <Notice announce tone="danger" actions={<Button variant="secondary" size="sm" onClick={() => void refresh()}>再読み込み</Button>}>{loadError}</Notice>}<div inert={Boolean(loadError) || undefined}>{children}</div></AccountContext.Provider>;
}

export function useAccount(): AccountContextValue {
  const value = useContext(AccountContext);
  if (!value) throw new Error("AccountProvider is required");
  return value;
}
