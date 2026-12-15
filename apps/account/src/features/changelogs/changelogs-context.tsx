import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { contextSearch } from "@service-arito/brand";
import type { SavedWorkContext, WorkContextSnapshot } from "@service-arito/brand/contracts";
import { dashboardSelection } from "@service-arito/logset-core/browser";
import { useNavigationGuard } from "@service-arito/ui";
import { LoadingScreen } from "../../components/ui";
import { useAccount } from "../../context/account-context";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { Button, ErrorNotice } from "./ui";
import type { DashboardBootstrap, ManagedOutput, OutputDetail, SessionSnapshot } from "./types";

type Selection = ReturnType<typeof dashboardSelection<SessionSnapshot["circles"][number]["works"][number]>>;

type ChangelogsSessionValue = {
  snapshot: SessionSnapshot;
  dashboard: { outputs: ManagedOutput[]; detail: OutputDetail | null };
  selection: Selection;
  contextError: string | undefined;
  selectWorkspace: (context: NonNullable<SavedWorkContext>) => Promise<void>;
  refresh: () => Promise<void>;
};

const ChangelogsSessionContext = createContext<ChangelogsSessionValue | null>(null);

export function logsetApi<T>(path: string, init?: RequestInit): Promise<T> {
  return api<T>(`/logset${path}`, init);
}

export function ChangelogsProvider({ children }: { children: ReactNode }) {
  const { bootstrap: accountBootstrap } = useAccount();
  const location = useLocation();
  const savedContext = accountBootstrap.workContext?.context ?? null;
  const params = new URLSearchParams(location.search);
  params.set("scope", "selected");
  params.delete("savedCircle");
  params.delete("savedWork");
  if (savedContext && !params.has("circle") && !params.has("work")) {
    params.set("savedCircle", savedContext.circleId);
    if (savedContext.workId) params.set("savedWork", savedContext.workId);
  }
  const path = "/bootstrap?" + params;
  return <DashboardSession key={path} path={path} savedContext={savedContext}>{children}</DashboardSession>;
}

function DashboardSession({ path, savedContext, children }: {
  path: string;
  savedContext: SavedWorkContext;
  children: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { confirm } = useNavigationGuard();
  const [bootstrap, setBootstrap] = useState<DashboardBootstrap | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [contextError, setContextError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadError(null);
    try {
      const data = await logsetApi<DashboardBootstrap>(path, { signal });
      if (!signal?.aborted) setBootstrap(data);
    } catch (error) {
      if (!signal?.aborted) setLoadError(error);
    }
  }, [path]);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [load, attempt]);

  const selection = useMemo(
    () => (bootstrap ? dashboardSelection(bootstrap.snapshot.circles, location.search, savedContext) : null),
    [bootstrap, location.search, savedContext],
  );

  const selectWorkspace = useCallback(async (nextContext: NonNullable<SavedWorkContext>) => {
    await new Promise<void>((resolve, reject) => confirm(resolve, () => reject(new Error("変更を保持しました。"))));
    setContextError(undefined);
    try {
      const current = await api<WorkContextSnapshot>("/account/work-context");
      await api<WorkContextSnapshot>("/account/work-context", {
        method: "PUT",
        ...jsonBody({ context: nextContext, expectedRevision: current.revision }),
      });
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
      refresh: () => load(),
    };
  }, [bootstrap, selection, contextError, selectWorkspace, load]);

  if (!value) {
    if (loadError) {
      return (
        <ErrorNotice
          error={loadError}
          action={<Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>再試行</Button>}
        />
      );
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
