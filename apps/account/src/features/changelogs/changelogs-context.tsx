import { cachedData, cacheClearRevision, clearCache } from "../../lib/api-cache";
import { bootstrapPath } from "./bootstrap";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { contextSearch } from "@service-arito/brand";
import type { SavedWorkContext } from "@service-arito/brand/contracts";
import { dashboardSelection } from "@service-arito/logset-core/browser";
import { useNavigationGuard } from "@service-arito/ui";
import { LoadingScreen } from "../../components/ui";
import { useAccount } from "../../context/account-context";
import { saveWorkContext } from "../shared/api";
import { api, errorMessage } from "../../lib/api";
import { PageFetchError } from "../shared/ui";
import type { DashboardBootstrap, ManagedOutput, OutputDetail, SessionSnapshot } from "./types";

type Selection = ReturnType<typeof dashboardSelection<SessionSnapshot["circles"][number]["works"][number]>>;

type ChangelogsSessionValue = {
  snapshot: SessionSnapshot;
  dashboard: { outputs: ManagedOutput[]; detail: OutputDetail | null };
  selection: Selection;
  contextError: string | undefined;
  selectWorkspace: (context: NonNullable<SavedWorkContext>) => Promise<void>;
};

const ChangelogsSessionContext = createContext<ChangelogsSessionValue | null>(null);

export function logsetApi<T>(path: string, init?: RequestInit): Promise<T> {
  if (init?.method && init.method !== "GET") clearCache();
  return api<T>(`/logset${path}`, init);
}

export function ChangelogsProvider({ children }: { children: ReactNode }) {
  const { bootstrap: accountBootstrap } = useAccount();
  const location = useLocation();
  const savedContext = accountBootstrap.workContext?.context ?? null;
  const path = bootstrapPath(location.search, savedContext);
  return <DashboardSession path={path} savedContext={savedContext}>{children}</DashboardSession>;
}

function DashboardSession({ path, savedContext, children }: {
  path: string;
  savedContext: SavedWorkContext;
  children: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { confirm } = useNavigationGuard();
  const cachedResult = () => ({ path, data: cachedData<DashboardBootstrap>("/logset" + path) ?? null });
  const [result, setResult] = useState(cachedResult);
  if (result.path !== path) setResult(cachedResult());
  const bootstrap = result.path === path ? result.data : null;
  const [loadError, setLoadError] = useState<unknown>(null);
  const [contextError, setContextError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    setLoadError(null);
    const revision = cacheClearRevision();
    void logsetApi<DashboardBootstrap>(path, { signal })
      .then(data => {
        if (signal.aborted) return;
        if (revision !== cacheClearRevision()) {
          if (!bootstrap) setAttempt(n => n + 1);
          return;
        }
        setResult({ path, data });
      })
      .catch(error => {
        if (signal.aborted) return;
        setResult({ path, data: null });
        setLoadError(error);
      });
    return () => abort.abort();
  }, [path, attempt]);

  const selection = useMemo(
    () => (bootstrap ? dashboardSelection(bootstrap.snapshot.circles, location.search, savedContext) : null),
    [bootstrap, location.search, savedContext],
  );

  const selectWorkspace = useCallback(async (nextContext: NonNullable<SavedWorkContext>) => {
    await new Promise<void>((resolve, reject) => confirm(resolve, () => reject(new Error("変更を保持しました。"))));
    setContextError(undefined);
    try {
      await saveWorkContext(nextContext);
    } catch (error) {
      setContextError(errorMessage(error));
    }
    const search = contextSearch({
      circleId: nextContext.circleId,
      ...(nextContext.workId ? { workId: nextContext.workId } : {}),
    }, "account");
    navigate(`/app/changelogs${search}`);
  }, [confirm, navigate]);

  const value = useMemo<ChangelogsSessionValue | null>(() => {
    if (!bootstrap || !selection) return null;
    return {
      snapshot: bootstrap.snapshot,
      dashboard: { outputs: bootstrap.outputs, detail: bootstrap.detail },
      selection,
      contextError,
      selectWorkspace,
    };
  }, [bootstrap, selection, contextError, selectWorkspace]);

  if (!value) {
    if (loadError) {
      return <PageFetchError message={errorMessage(loadError)} onRetry={() => setAttempt(n => n + 1)} />;
    }
    return <LoadingScreen label="更新履歴を読み込んでいます" />;
  }

  return <ChangelogsSessionContext.Provider value={value}>{children}</ChangelogsSessionContext.Provider>;
}

export function useChangelogsSession(): ChangelogsSessionValue {
  const context = useContext(ChangelogsSessionContext);
  if (!context) throw new Error("useChangelogsSession must be used inside ChangelogsProvider.");
  return context;
}
