import "./styles.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { PermissionNotice } from "@service-arito/ui";
import { LoadingScreen } from "../../components/ui";
import { useAccount } from "../../context/account-context";
import { Button, Notice, PageFetchError } from "./components/ui";
import { FeedbackDetailView } from "./feedback-detail-view";
import { FeedbackView } from "./feedback-view";
import { HomeView } from "./home-view";
import { IssueDetailView } from "./issue-detail-view";
import { IssuesView } from "./issues-view";
import { SetupView } from "./setup-view";
import { ClipApiError, clearClipApiCaches, onSessionExpired } from "./lib/api";
import {
  loadSession,
  peekClipSession,
  SessionError,
  sessionProjects,
  writeClipSessionCache,
  type DomainProject,
  type Session,
} from "./lib/session";

export { clearClipApiCaches } from "./lib/api";
export type { DomainProject, Session as ClipSession } from "./lib/session";

let lastActiveUserId: string | null = null;

type ProjectViewKind = "issues" | "issue-detail" | "feedback" | "feedback-detail" | "setup";

function ProjectIndexRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: "issues", search: location.search }} state={location.state} replace />;
}

function ProjectRoute({
  projects,
  developerMode,
  view,
}: {
  projects: DomainProject[];
  developerMode: boolean;
  view: ProjectViewKind;
}) {
  const { projectId } = useParams();
  const project = projects.find((entry) => entry.id === projectId);

  if (!project || !project.permissions.includes("clip.view")) {
    return (
      <div className="clip-page">
        <PermissionNotice
          missingAction="エラー監視の閲覧"
          circleName={project?.circleName}
          manageHref={project ? `/app/circles/${project.circleId}` : "/app/circles"}
        />
      </div>
    );
  }

  const canManage = project.permissions.includes("clip.manage");
  const permissionBanner = !canManage ? (
    <PermissionNotice
      missingAction="エラーの更新・プラグイン設定の変更"
      circleName={project.circleName}
      manageHref={`/app/circles/${project.circleId}`}
    />
  ) : null;

  return (
    <div className="clip-page" key={`${project.circleId}:${project.id}:${project.permissions.join(",")}`}>
      {permissionBanner}
      {view === "issues" && <IssuesView project={project} developerMode={developerMode} />}
      {view === "issue-detail" && <IssueDetailView project={project} developerMode={developerMode} />}
      {view === "feedback" && <FeedbackView project={project} />}
      {view === "feedback-detail" && <FeedbackDetailView project={project} />}
      {view === "setup" && <SetupView project={project} developerMode={developerMode} />}
    </div>
  );
}

export function ClipFeatureRoutes() {
  const { snapshot, refresh: refreshAccount } = useAccount();
  const userId = snapshot.user.id;
  const developerMode = snapshot.user.developerMode;

  if (lastActiveUserId !== null && lastActiveUserId !== userId) {
    clearClipApiCaches();
  }
  lastActiveUserId = userId;

  const [sessionState, setSessionState] = useState<{ userId: string; data: Session } | null>(() => {
    const cached = peekClipSession(userId);
    return cached ? { userId, data: cached } : null;
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSessionExpired = useCallback(() => {
    clearClipApiCaches();
    if (!mountedRef.current) return;
    setSessionState(null);
    void refreshAccount();
  }, [refreshAccount]);

  useEffect(() => onSessionExpired(handleSessionExpired), [handleSessionExpired]);

  useEffect(() => {
    const controller = new AbortController();
    const cached = attempt === 0 ? peekClipSession(userId) : null;
    if (cached) {
      setSessionState({ userId, data: cached });
      setLoadError(null);
    } else {
      setSessionState((current) => (current?.userId === userId ? current : null));
    }
    setStaleError(null);

    void loadSession(controller.signal)
      .then((nextSession) => {
        if (controller.signal.aborted) return;
        writeClipSessionCache(userId, nextSession);
        setSessionState({ userId, data: nextSession });
        setLoadError(null);
        setStaleError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (
          (caught instanceof ClipApiError && caught.status === 401) ||
          (caught instanceof SessionError && caught.status === 401)
        ) {
          return;
        }
        const message =
          caught instanceof Error ? caught.message : "現在のアクセス権を確認できません。再試行してください。";
        setSessionState((current) => {
          if (current?.userId === userId) {
            setStaleError(message);
            return current;
          }
          setLoadError(message);
          return null;
        });
      });

    return () => controller.abort();
  }, [userId, attempt]);

  const session = sessionState?.userId === userId ? sessionState.data : null;

  const projects = useMemo(() => session ? sessionProjects(session) : [], [session]);
  if (!session) {
    if (loadError) {
      return (
        <div className="clip-page">
          <PageFetchError message={loadError} onRetry={() => setAttempt((n) => n + 1)} />
        </div>
      );
    }
    return <LoadingScreen label="エラー監視を読み込んでいます" />;
  }

  return (
    <>
      {staleError && (
        <div className="clip-banner" role="status">
          <Notice
            tone="warning"
            actions={
              <Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                再試行
              </Button>
            }
          >
            {staleError} 前回確認した権限で表示しています。
          </Notice>
        </div>
      )}
      <Routes>
        <Route
          index
          element={
            <div className="clip-page">
              <HomeView projects={projects} circles={session.circles} />
            </div>
          }
        />
        <Route path="projects/:projectId" element={<ProjectIndexRedirect />} />
        <Route
          path="projects/:projectId/issues"
          element={<ProjectRoute projects={projects} developerMode={developerMode} view="issues" />}
        />
        <Route
          path="projects/:projectId/issues/:issueId"
          element={<ProjectRoute projects={projects} developerMode={developerMode} view="issue-detail" />}
        />
        <Route
          path="projects/:projectId/feedback"
          element={<ProjectRoute projects={projects} developerMode={developerMode} view="feedback" />}
        />
        <Route
          path="projects/:projectId/feedback/:feedbackId"
          element={<ProjectRoute projects={projects} developerMode={developerMode} view="feedback-detail" />}
        />
        <Route
          path="projects/:projectId/setup"
          element={<ProjectRoute projects={projects} developerMode={developerMode} view="setup" />}
        />
        <Route path="*" element={<Navigate to="/app/clip" replace />} />
      </Routes>
    </>
  );
}

export const ClipSection = ClipFeatureRoutes;
export default ClipFeatureRoutes;
