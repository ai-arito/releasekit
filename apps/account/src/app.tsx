import { getService, pageTitle } from "@service-arito/brand";
import { LegalPage } from "./pages/public/legal";
import { Suspense, useLayoutEffect } from "react";
import { allowsWasmOnPath } from "../shared/tracking";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { LoadingScreen } from "./components/route-screens";
import { lazyPage, preloadRoute } from "./lib/routes";

const SupportEntry = lazyPage("/app/support", () => import("./pages/app/support").then(m => ({ default: m.SupportEntry })));
const SupportPage = lazyPage("/app/support", () => import("./pages/app/support").then(m => ({ default: m.SupportPage })));
const SessionStatePage = lazyPage(["/signed-out", "/expired"], () => import("./pages/public/session-state").then(m => ({ default: m.SessionStatePage })));
const AuthEntryRoute = lazyPage(["/login", "/register"], () => import("./components/auth-entry-route").then(m => ({ default: m.AuthEntryRoute })));
const AccountRoute = lazyPage("/app/*", () => import("./layouts/account-route"));
const CircleLayout = lazyPage("/app/circles/:circleId/*", () => import("./layouts/circle-layout").then(m => ({ default: m.CircleLayout })));
const AccountProfilePage = lazyPage("/app/account/profile", () => import("./pages/app/account-profile").then(m => ({ default: m.AccountProfilePage })));
const AccountSecurityPage = lazyPage("/app/account/security", () => import("./pages/app/account-security").then(m => ({ default: m.AccountSecurityPage })));
const AccountIntegrationsPage = lazyPage("/app/account/integrations", () => import("./pages/app/account-integrations").then(m => ({ default: m.AccountIntegrationsPage })));
const CircleMembersPage = lazyPage("/app/circles/:circleId/members", () => import("./pages/app/circle-members").then(m => ({ default: m.CircleMembersPage })));
const CircleOverviewPage = lazyPage("/app/circles/:circleId", () => import("./pages/app/circle-overview").then(m => ({ default: m.CircleOverviewPage })));
const CirclePermissionsPage = lazyPage("/app/circles/:circleId/permissions", () => import("./pages/app/circle-permissions").then(m => ({ default: m.CirclePermissionsPage })));
const CircleSettingsPage = lazyPage("/app/circles/:circleId/settings", () => import("./pages/app/circle-settings").then(m => ({ default: m.CircleSettingsPage })));
const CircleWorksPage = lazyPage("/app/circles/:circleId/works", () => import("./pages/app/circle-works").then(m => ({ default: m.CircleWorksPage })));
const CirclesPage = lazyPage("/app/circles", () => import("./pages/app/circles").then(m => ({ default: m.CirclesPage })));
const AiSearchInfoPage = lazyPage("/docs/ai-search", () => import("./pages/public/ai-search-info").then(m => ({ default: m.AiSearchInfoPage })));
const AppHomeRoute = lazyPage("/app", () => import("./layouts/account-route").then(m => ({ default: m.AppHomeRoute })));
const NotFoundPage = lazyPage([], () => import("./pages/not-found").then(m => ({ default: m.NotFoundPage })));
const InvitationPage = lazyPage("/invite/:token", () => import("./pages/public/invitation").then(m => ({ default: m.InvitationPage })));
const LandingPage = lazyPage("/", () => import("./pages/public/landing").then(m => ({ default: m.LandingPage })));
const ServiceLandingPage = lazyPage(["/li1", "/banner", "/logset", "/clip"], () => import("./pages/public/service-landing").then(m => ({ default: m.ServiceLandingPage })));
const LoginPage = lazyPage("/login", () => import("./pages/public/login").then(m => ({ default: m.LoginPage })));
const EmailLoginPage = lazyPage("/login/email", () => import("./pages/public/email-login").then(m => ({ default: m.EmailLoginPage })));
const PasskeyRegisterPage = lazyPage("/register/passkey", () => import("./pages/public/passkey-register").then(m => ({ default: m.PasskeyRegisterPage })));
const RegisterPage = lazyPage("/register", () => import("./pages/public/register").then(m => ({ default: m.RegisterPage })));
const RegisterVerifyPage = lazyPage("/register/verify", () => import("./pages/public/register-verify").then(m => ({ default: m.RegisterVerifyPage })));
const AccountRestorePage = lazyPage("/account/restore", () => import("./pages/public/account-restore").then(m => ({ default: m.AccountRestorePage })));
const ErrorPage = lazyPage("/error", () => import("./pages/public/error").then(m => ({ default: m.ErrorPage })));
const AuthorizePage = lazyPage("/authorize", () => import("./pages/public/authorize").then(m => ({ default: m.AuthorizePage })));
const EmailChangeActionPage = lazyPage("/email-change/:action", () => import("./pages/public/email-change-action").then(m => ({ default: m.EmailChangeActionPage })));
const IntegrationDocsPage = lazyPage("/docs/integrations/:doc?", () => import("./pages/public/integration-docs").then(m => ({ default: m.IntegrationDocsPage })));
const WorkContextPage = lazyPage("/app/circles/:circleId/works/:workId", () => import("./pages/app/work-context").then(m => ({ default: m.WorkContextPage })));
const CircleIntegrationsPage = lazyPage("/app/circles/:circleId/integrations", () => import("./pages/app/circle-integrations").then(m => ({ default: m.CircleIntegrationsPage })));
const IntegrationAuthorizePage = lazyPage("/integration/authorize", () => import("./pages/public/integration-authorize").then(m => ({ default: m.IntegrationAuthorizePage })));

const BannersPage = lazyPage("/app/banners", () => import("./features/banners/banners-page"));
const ChangelogsPage = lazyPage("/app/changelogs", () => import("./features/changelogs/changelogs-page"));
const ChangelogsGuidePage = lazyPage("/docs/changelogs/guide", () => import("./features/changelogs/guide-page"));
const ClipPage = lazyPage("/app/clip/*", () => import("./features/clip/clip-page"));
const LinksPage = lazyPage("/app/links", () => import("./features/links/links-page"));
const LinksEmbedGuidePage = lazyPage("/docs/links/embed-guide", () => import("./features/links/embed-guide-page"));

const initialPath = window.location.pathname;
const initialAllowsWasm = allowsWasmOnPath(initialPath);
const service = (["li1", "banner", "logset", "clip"] as const).find(id => initialPath === "/" + id);
if (service) document.title = pageTitle("account", getService(service).name);
preloadRoute(initialPath);

export function App() {
  const location = useLocation();
  const reload = !initialAllowsWasm && allowsWasmOnPath(location.pathname);
  useLayoutEffect(() => {
    if (reload) window.location.replace(location.pathname + location.search + location.hash);
  }, [reload, location]);
  if (reload) return <LoadingScreen label="読み込んでいます" />;
  return <Suspense fallback={<LoadingScreen label="読み込んでいます" />}><Routes>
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
    <Route path="/app" element={<AccountRoute />}>
      <Route index element={<AppHomeRoute />} />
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
  </Routes></Suspense>;
}

function AccountSettingsRedirect() {
  const location = useLocation();
  return <Navigate to={`/app/account/profile${location.search}`} replace />;
}

