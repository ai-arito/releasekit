import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { readWorkContext } from "@service-arito/brand";
import type { SavedWorkContext, WorkContextSnapshot } from "@service-arito/brand/contracts";
import { contextErrorRevisionSchema, contextSnapshotSchema } from "../../shared/unified-ui-api";
import type { DomainProject } from "./session";
import { peekSharedContext, readSharedContext, saveSharedContext, SharedApiError } from "./shared-api";

type ContextState = { value: SavedWorkContext; loading: boolean; error?: string; retry: () => void; select: (value: NonNullable<SavedWorkContext>, path: string) => Promise<void> };
const WorkContext = createContext<ContextState | null>(null);
export function useWorkContext() { const value = useContext(WorkContext); if (!value) throw new Error("作業対象が初期化されていません。"); return value; }
export function WorkContextProvider({ projects, children }: { projects: DomainProject[]; children: ReactNode }) {
  const location = useLocation(), navigate = useNavigate();
  const [snapshot, setSnapshot] = useState<WorkContextSnapshot | undefined>(() => peekSharedContext() ?? undefined);
  const [attempt, setAttempt] = useState(0);
  const [readError, setReadError] = useState<string>();
  const [loading, setLoading] = useState(() => !peekSharedContext());
  const retry = useCallback(() => setAttempt(v => v + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const initial = attempt === 0 ? peekSharedContext() : null;
    if (!initial) setLoading(true);
    setReadError(undefined);
    void readSharedContext(controller.signal).then(value => { if (!controller.signal.aborted) setSnapshot(value); })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof SharedApiError && [403, 404].includes(error.status)) {
          const revision = contextErrorRevisionSchema.safeParse(error.details);
          if (revision.success) setSnapshot({ context: null, revision: revision.data.revision, updatedAt: null });
        }
        setReadError(error instanceof Error ? error.message : "作業対象を取得できませんでした。");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);
  let value: SavedWorkContext = snapshot?.context ?? null;
  let error = readError;
  let explicit = false;
  let invalid = false;
  try {
    const context = readWorkContext("clip", new URL(`${location.pathname}${location.search}`, window.location.origin));
    explicit = context.circleId !== undefined || context.workId !== undefined;
    if (context.workId) {
      const project = projects.find(p => p.id === context.workId && (!context.circleId || p.circleId === context.circleId));
      if (!project || !project.permissions.includes("clip.view")) { invalid = true; value = null; error = "作業対象を選び直してください。"; }
      else value = { circleId: project.circleId, workId: project.id };
    } else if (context.circleId) {
      if (!projects.some(p => p.circleId === context.circleId && p.permissions.includes("clip.view"))) { invalid = true; value = null; error = "作業対象を選び直してください。"; }
      else value = { circleId: context.circleId, workId: null };
    } else if (value && !projects.some(p => p.circleId === value!.circleId && (!value!.workId || p.id === value!.workId) && p.permissions.includes("clip.view"))) {
      invalid = true; value = null; error = "保存した作業対象を選び直してください。";
    }
  } catch (e) { explicit = true; invalid = true; value = null; error = e instanceof Error ? e.message : "作業対象を選び直してください。"; }

  if (!value && !explicit && !invalid && !readError && !loading) {
    const viewable = projects.filter(p => p.permissions.includes("clip.view"));
    const circleIds = [...new Set(viewable.map(p => p.circleId))];
    if (circleIds.length === 1) {
      const onlyCircleId = circleIds[0]!;
      const circleWorks = viewable.filter(p => p.circleId === onlyCircleId);
      value = { circleId: onlyCircleId, workId: circleWorks.length === 1 ? circleWorks[0]!.id : null };
    }
  }

  const workId = value?.workId;
  const all = new URLSearchParams(location.search).get("view") === "all";
  useEffect(() => {
    if (location.pathname === "/app" && !all && !invalid && (explicit || !readError) && workId && (explicit || !loading)) navigate(`/app/projects/${workId}/issues`, { replace: true });
  }, [location.pathname, all, invalid, readError, workId, explicit, loading, navigate]);
  async function select(context: NonNullable<SavedWorkContext>, path: string) {
    if (!snapshot || loading) throw new Error("作業対象を取得してから選び直してください。");
    try {
      const result = await saveSharedContext({ context, expectedRevision: snapshot.revision });
      setSnapshot(result); setReadError(undefined); navigate(path);
    } catch (e) {
      if (e instanceof SharedApiError && e.code === "CONTEXT_CONFLICT") {
        const parsed = contextSnapshotSchema.safeParse(e.details);
        if (parsed.success) setSnapshot(parsed.data);
        throw new Error("別の画面で作業対象が変更されました。選び直してください。");
      }
      throw e;
    }
  }
  return <WorkContext.Provider value={{ value, loading, error, retry, select }}>{children}</WorkContext.Provider>;
}
