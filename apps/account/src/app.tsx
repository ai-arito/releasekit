import { lazy, Suspense } from "react";
import { SupportEntry, SupportPage } from "./pages/app/support";
import { SessionStatePage } from "./pages/public/session-state";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthEntryRoute } from "./components/auth-entry-route";
import { LoadingScreen } from "./components/ui";
import { AccountProvider } from "./context/account-context";
import { AppShell } from "./layouts/app-shell";
import { CircleLayout } from "./layouts/circle-layout";
import { AccountProfilePage } from "./pages/app/account-profile";
import { AccountSecurityPage } from "./pages/app/account-security";
import { AccountIntegrationsPage } from "./pages/app/account-integrations";
import { CircleMembersPage } from "./pages/app/circle-members";
import { CircleOverviewPage } from "./pages/app/circle-overview";
import { CirclePermissionsPage } from "./pages/app/circle-permissions";
import { CircleSettingsPage } from "./pages/app/circle-settings";
import { CircleWorksPage } from "./pages/app/circle-works";
import { CirclesPage } from "./pages/app/circles";
import { AiSearchInfoPage } from "./pages/public/ai-search-info";
import { DashboardPage } from "./pages/app/dashboard";
import { NotFoundPage } from "./pages/not-found";
import { InvitationPage } from "./pages/public/invitation";
import { LandingPage } from "./pages/public/landing";
import { ServiceLandingPage } from "./pages/public/service-landing";
import { LegalPage } from "./pages/public/legal";
import { CommercialTransactionsPage } from "./pages/public/commercial-transactions";
import { LoginPage } from "./pages/public/login";
import { EmailLoginPage } from "./pages/public/email-login";
import { PasskeyRegisterPage } from "./pages/public/passkey-register";
import { RegisterPage } from "./pages/public/register";
import { RegisterVerifyPage } from "./pages/public/register-verify";
import { AccountRestorePage } from "./pages/public/account-restore";
import { ErrorPage } from "./pages/public/error";
import { AuthorizePage } from "./pages/public/authorize";
import { EmailChangeActionPage } from "./pages/public/email-change-action";
import { IntegrationDocsPage } from "./pages/public/integration-docs";
import { WorkContextPage } from "./pages/app/work-context";
import { CircleIntegrationsPage } from "./pages/app/circle-integrations";
import { IntegrationAuthorizePage } from "./pages/public/integration-authorize";

// Load only the requested feature's code while AccountProvider checks the session.
function appFeature(path: string, load: () => Promise<{ default: React.ComponentType }>) {
  const initial = window.location.pathname;
  if (initial === path || initial.startsWith(path + "/")) {
    // React.lazy still handles load errors when the route renders.
    const pending = load();
    void pending.catch(() => {});
    return lazy(() => pending);
  }
  return lazy(load);
}

const BannersPage = appFeature("/app/banners", () => import("./features/banners/banners-page"));
const ChangelogsPage = appFeature("/app/changelogs", () => import("./features/changelogs/changelogs-page"));
const ChangelogsGuidePage = lazy(() => import("./features/changelogs/guide-page"));
const ClipPage = appFeature("/app/clip", () => import("./features/clip/clip-page"));
const LinksPage = appFeature("/app/links", () => import("./features/links/links-page"));
const LinksEmbedGuidePage = lazy(() => import("./features/links/embed-guide-page"));

export function App() {
  return <Routes>
    <Route path="/" element={<LandingPage />} />
    <Route path="/li1" element={<ServiceLandingPage service="li1" />} />
    <Route path="/banner" element={<ServiceLandingPage service="banner" />} />
    <Route path="/logset" element={<ServiceLandingPage service="logset" />} />
    <Route path="/clip" element={<ServiceLandingPage service="clip" />} />
    <Route element={<AuthEntryRoute />}>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
    </Route>
    <Route path="/login/email" element={<EmailLoginPage />} />
    <Route path="/register/verify" element={<RegisterVerifyPage />} />
    <Route path="/register/passkey" element={<PasskeyRegisterPage />} />
    <Route path="/account/restore" element={<AccountRestorePage />} />
    <Route path="/signed-out" element={<SessionStatePage />} />
    <Route path="/expired" element={<SessionStatePage expired />} />
    <Route path="/app/support" element={<SupportEntry />}><Route index element={<SupportPage />} /></Route>
    <Route path="/error" element={<ErrorPage />} />
    <Route path="/invite/pending" element={<InvitationPage pending />} />
    <Route path="/invite/:token" element={<InvitationPage />} />
    <Route path="/terms" element={<LegalPage kind="terms" />} />
    <Route path="/privacy" element={<LegalPage kind="privacy" />} />
    <Route path="/tokushoho" element={<CommercialTransactionsPage />} />
    <Route path="/terms/:service" element={<LegalPage kind="terms" />} />
    <Route path="/privacy/:service" element={<LegalPage kind="privacy" />} />
    <Route path="/authorize" element={<AuthorizePage />} />
    <Route path="/integration/authorize" element={<IntegrationAuthorizePage />} />
    <Route path="/email-change/confirm" element={<EmailChangeActionPage mode="confirm" />} />
    <Route path="/email-change/cancel" element={<EmailChangeActionPage mode="cancel" />} />
    <Route path="/email-change/restore" element={<EmailChangeActionPage mode="restore" />} />
    <Route path="/docs/ai-search" element={<AiSearchInfoPage />} />
    <Route path="/docs/integrations/:doc?" element={<IntegrationDocsPage />} />
    <Route path="/docs/changelogs/guide" element={<Suspense fallback={<LoadingScreen label="ガイドを読み込んでいます" />}><ChangelogsGuidePage /></Suspense>} />
    <Route path="/docs/links/embed-guide" element={<Suspense fallback={<LoadingScreen label="ガイドを読み込んでいます" />}><LinksEmbedGuidePage /></Suspense>} />
    <Route path="/app" element={<AccountProvider><AppShell /></AccountProvider>}>
      <Route index element={<DashboardPage />} />
      <Route path="links" element={<Suspense fallback={<LoadingScreen label="リンクを読み込んでいます" />}><LinksPage /></Suspense>} />
      <Route path="banners" element={<Suspense fallback={<LoadingScreen label="バナーを読み込んでいます" />}><BannersPage /></Suspense>} />
      <Route path="changelogs" element={<Suspense fallback={<LoadingScreen label="更新履歴を読み込んでいます" />}><ChangelogsPage /></Suspense>} />
      <Route path="clip/*" element={<Suspense fallback={<LoadingScreen label="エラー監視を読み込んでいます" />}><ClipPage /></Suspense>} />
      <Route path="circles" element={<CirclesPage />} />
      <Route path="circles/:circleId" element={<CircleLayout />}>
        <Route index element={<CircleOverviewPage />} />
        <Route path="members" element={<CircleMembersPage />} />
        <Route path="permissions" element={<CirclePermissionsPage />} />
        <Route path="works" element={<CircleWorksPage />} />
        <Route path="works/:workId" element={<WorkContextPage />} />
        <Route path="integrations" element={<CircleIntegrationsPage />} />
        <Route path="settings" element={<CircleSettingsPage />} />
      </Route>
      <Route path="account" element={<AccountSettingsRedirect />} />
      <Route path="account/profile" element={<AccountProfilePage />} />
      <Route path="account/security" element={<AccountSecurityPage />} />
      <Route path="account/integrations" element={<AccountIntegrationsPage />} />
    </Route>
    <Route path="*" element={<NotFoundPage />} />
  </Routes>;
}

function AccountSettingsRedirect() {
  const location = useLocation();
  return <Navigate to={`/app/account/profile${location.search}`} replace />;
}

