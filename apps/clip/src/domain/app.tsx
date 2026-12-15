import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { CloudSlash, MagnifyingGlass, SignIn } from "@phosphor-icons/react";
import {
  AccountMenuSkeleton,
  AppShellSkeleton,
  ExpiredScreen,
  IconButtonSkeleton,
  Modal,
  PermissionNotice,
  ServiceGlyph,
  SidebarFooter,
  SignedOutScreen,
  useSessionRevalidation,
  buttonClass,
} from "@service-arito/ui";
import { ACCOUNT_ORIGIN, LISTED_SERVICES, settingsHref } from "@service-arito/brand";
import { supportHref } from "@service-arito/brand/contracts";
import { Backdrop, Mark } from "../components/backdrop";
import { ToastProvider } from "../context/toast-context";
import { identifyUser } from "../analytics";
import { Button, Notice } from "../components/ui";
import { FeedbackDetailView } from "./feedback-detail-view";
import { FeedbackView } from "./feedback-view";
import { HomeView } from "./home-view";
import { IssuesView } from "./issues-view";
import { IssueDetailView } from "./issue-detail-view";
import { SetupView } from "./setup-view";
import { ClipShell, WorkTabs } from "./shell";
import { clearClipApiCaches, onSessionExpired } from "./api";
import { automaticSignIn, manualSignIn, markSignedOut, sessionConfirmed, signInHref, type SignInBlock } from "./auth";
import { loadSession, SessionError, sessionProjects, type DomainProject, type Session } from "./session";
import { clearSharedCaches, prefetchSharedContext } from "./shared-api";
import { hasUnsavedInput, trackUnsavedInput } from "./unsaved-input";
import { WorkContextProvider } from "./work-context";
import { useTheme } from "./theme";
export type { DomainProject } from "./session";

type State =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "redirecting" }
  | { kind: "expired" }
  | { kind: "sign-in"; reason: SignInBlock }
  | { kind: "ready"; session: Session; stale?: string; expired?: boolean };

const signInReasons: Record<Exclude<SignInBlock, "signed_out">, { title: string; info?: string }> = {
  loop: { title: "ログイン", info: "自動ログインを止めました" },
  storage: { title: "ログイン", info: "このブラウザーでは自動ログインできません" },
};

function Gate({ state, retry }: { state: Exclude<State, { kind: "ready" }>; retry: () => void }) {
  if (state.kind === "loading" || state.kind === "redirecting") return <ShellSkeleton />;
  if (state.kind === "expired") {
    return (
      <ExpiredScreen
        service="clip"
        termsHref={`${ACCOUNT_ORIGIN}/terms/clip`}
        privacyHref={`${ACCOUNT_ORIGIN}/privacy/clip`}
        supportHref={supportHref("clip")}
        onPrimary={() => manualSignIn()}
      />
    );
  }
  if (state.kind === "failed") {
    return (
      <Backdrop>
        <div className="status-column">
          <Mark><CloudSlash size={26} /></Mark>
          <h1 className="status-title">確認できません</h1>
          <span className="status-info" role="alert">{state.message}</span>
          <Button variant="primary" size="lg" block className="status-action" onClick={retry}>
            再試行
          </Button>
        </div>
      </Backdrop>
    );
  }
  if (state.reason === "signed_out") {
    return (
      <SignedOutScreen
        service="clip"
        termsHref={`${ACCOUNT_ORIGIN}/terms/clip`}
        privacyHref={`${ACCOUNT_ORIGIN}/privacy/clip`}
        supportHref={supportHref("clip")}
        onPrimary={() => manualSignIn()}
      />
    );
  }
  const reason = signInReasons[state.reason];
  return (
    <Backdrop>
      <div className="status-column">
        <Mark><SignIn size={26} /></Mark>
        <h1 className="status-title">{reason.title}</h1>
        {reason.info && <span className="status-info" role="status">{reason.info}</span>}
        <a
          className={`${buttonClass({ size: "lg", block: true })} status-action status-action--provider`}
          href={signInHref()}
          onClick={(event) => {
            event.preventDefault();
            manualSignIn();
          }}
        >
          <span className="provider-logo"><ServiceGlyph icon="account" /></span>
          アカウントでログイン
        </a>
      </div>
    </Backdrop>
  );
}

function ShellSkeleton() {
  const detail = /^\/app\/projects\/[^/]+\/(?:issues|feedback)\/[^/]+/u.test(window.location.pathname);
  return (
    <AppShellSkeleton
      service="clip"
      brandHref="/app"
      navigationLabel="作品内"
      label="確認しています"
      title={detail ? null : undefined}
      bodyVariant={detail ? "detail" : "list"}
      contentWidth="wide"
      tabs={<WorkTabs services={LISTED_SERVICES} context={{}} variant="sidebar" base="/app" />}
      mobileTabs={<WorkTabs services={LISTED_SERVICES} context={{}} variant="mobile" base="/app" />}
      mobileEnd={
        <>
          <IconButtonSkeleton icon={<MagnifyingGlass size={20} aria-hidden="true" />} />
          <AccountMenuSkeleton variant="header" />
        </>
      }
      footer={<SidebarFooter accountMenu={<AccountMenuSkeleton />} />}
    />
  );
}

export function DomainApp() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const current = useRef(state);
  current.current = state;
  const hadSessionRef = useRef(false);
  const [modal, setModal] = useState(false);

  const expire = useCallback(() => {
    clearSharedCaches();
    clearClipApiCaches();
    const now = current.current;
    if (now.kind === "redirecting" || now.kind === "sign-in" || now.kind === "expired" || (now.kind === "ready" && now.expired)) return;
    if (now.kind === "ready" && hasUnsavedInput()) {
      const next: State = { ...now, expired: true };
      current.current = next;
      setState(next);
      setModal(true);
      return;
    }
    if (hadSessionRef.current) {
      const next: State = { kind: "expired" };
      current.current = next;
      setState(next);
      return;
    }
    const result = automaticSignIn();
    const next: State = result === "redirecting" ? { kind: "redirecting" } : { kind: "sign-in", reason: result };
    current.current = next;
    setState(next);
  }, []);

  const loadWithPrefetch = useCallback((signal: AbortSignal) => {
    prefetchSharedContext();
    return loadSession(signal);
  }, []);

  const accept = useCallback((session: Session) => {
    hadSessionRef.current = true;
    sessionConfirmed();
    setModal(false);
    setState({ kind: "ready", session });
  }, []);

  const reject = useCallback(
    (error: unknown) => {
      if (error instanceof SessionError && error.status === 401) {
        expire();
        return;
      }
      const message = error instanceof Error ? error.message : "現在のアクセス権を確認できません。再試行してください。";
      setState((now) => (now.kind === "ready" ? { ...now, stale: message } : { kind: "failed", message }));
    },
    [expire],
  );

  const refresh = useSessionRevalidation(loadWithPrefetch, accept, reject);
  useEffect(() => onSessionExpired(expire), [expire]);
  useEffect(() => trackUnsavedInput(), []);
  const theme = state.kind === "ready" ? state.session.account.theme : null;
  useTheme(theme);
  const account = state.kind === "ready" ? state.session.account : null;
  useEffect(() => {
    identifyUser(account);
  }, [account?.id, account?.email, account?.displayName]);

  if (state.kind !== "ready") {
    return (
      <ToastProvider>
        <Gate state={state} retry={() => void refresh()} />
      </ToastProvider>
    );
  }

  const projects = sessionProjects(state.session);
  const developerMode = state.session.account.developerMode;
  const banner = (
    <>
      {state.expired && (
        <div className="clip-banner">
          <Notice
            tone="warning"
            announce
            actions={
              <Button variant="secondary" size="sm" onClick={() => manualSignIn()}>
                再ログイン
              </Button>
            }
          >
            ログインの有効期限が切れています。入力中の内容は保存されていません。
          </Notice>
        </div>
      )}
      {state.stale && !state.expired && (
        <div className="clip-banner" role="status">
          <Notice
            tone="warning"
            actions={
              <Button variant="secondary" size="sm" onClick={() => void refresh()}>
                再試行
              </Button>
            }
          >
            {state.stale} 前回確認した権限で表示しています。
          </Notice>
        </div>
      )}
    </>
  );

  return (
    <ToastProvider>
      <WorkContextProvider key={state.session.account.id} projects={projects}>
        <ClipShell
          session={state.session}
          projects={projects}
          banner={banner}
          onThemeChange={(nextTheme) =>
            setState((now) =>
              now.kind === "ready" ? { ...now, session: { ...now.session, account: { ...now.session.account, theme: nextTheme } } } : now,
            )
          }
          onSignedOut={() => {
            clearSharedCaches();
            clearClipApiCaches();
            markSignedOut();
            hadSessionRef.current = false;
            setState({ kind: "sign-in", reason: "signed_out" });
          }}
        >
          <Routes>
            <Route path="/" element={<Navigate to="/app" replace />} />
            <Route path="/app" element={<div className="clip-page"><HomeView projects={projects} /></div>} />
            <Route path="/app/projects/:projectId/*" element={<Project projects={projects} developerMode={developerMode} />} />
            <Route path="*" element={<div className="clip-page"><h1>ページが見つかりません</h1></div>} />
          </Routes>
          <Modal open={modal} title="ログインの有効期限切れ" onClose={() => setModal(false)}>
            <div className="form-stack">
              <p>再ログインすると入力中の内容は失われます</p>
              <div className="form-actions">
                <Button variant="secondary" onClick={() => setModal(false)}>入力内容を確認</Button>
                <Button variant="primary" onClick={() => manualSignIn()}>再ログイン</Button>
              </div>
            </div>
          </Modal>
        </ClipShell>
      </WorkContextProvider>
    </ToastProvider>
  );
}

function Project({ projects, developerMode }: { projects: DomainProject[]; developerMode: boolean }) {
  const { projectId } = useParams();
  const project = projects.find((entry) => entry.id === projectId);
  if (!project || !project.permissions.includes("clip.view")) {
    const returnTo = `https://clip.releasekit.example.com/app`;
    return (
      <div className="clip-page">
        <PermissionNotice
          missingAction="エラー監視の閲覧"
          circleName={project?.circleName}
          manageHref={settingsHref("/app", project ? { circleId: project.circleId, workId: project.id } : {}, "clip", returnTo)}
        />
      </div>
    );
  }
  const canManage = project.permissions.includes("clip.manage");
  const returnTo = `https://clip.releasekit.example.com/app/projects/${project.id}`;
  return (
    <div className="clip-page" key={`${project.circleId}:${project.id}:${project.permissions.join(",")}`}>
      {!canManage && (
        <PermissionNotice
          missingAction="エラーの更新・プラグイン設定の変更"
          circleName={project.circleName}
          manageHref={settingsHref("/app", { circleId: project.circleId, workId: project.id }, "clip", returnTo)}
        />
      )}
      <Routes>
        <Route index element={<Navigate to="issues" replace />} />
        <Route path="issues" element={<IssuesView project={project} developerMode={developerMode} />} />
        <Route path="issues/:issueId" element={<IssueDetailView project={project} developerMode={developerMode} />} />
        <Route path="feedback" element={<FeedbackView project={project} />} />
        <Route path="feedback/:feedbackId" element={<FeedbackDetailView project={project} />} />
        <Route path="setup" element={<SetupView project={project} developerMode={developerMode} />} />
        <Route path="*" element={<Navigate to="issues" replace />} />
      </Routes>
    </div>
  );
}
