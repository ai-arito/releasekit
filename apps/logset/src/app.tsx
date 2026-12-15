import { LoggedOutPage } from "./pages/logged-out";
import { Navigate, Route, Routes } from "react-router-dom";
import { SessionProvider } from "./context/session-context";
import { AppShell } from "./layouts/app-shell";
import { DashboardPage } from "./pages/dashboard";
import { GuidePage } from "./pages/guide";
import { NotFoundPage } from "./pages/not-found";
import { AuthCompletePage, AuthErrorPage } from "./pages/auth-status";
import { PageErrorBoundary } from "./components/error-boundary";

export function App() {
  return <Routes>
    <Route path="/logged-out" element={<LoggedOutPage />} />
    <Route path="/auth/complete" element={<AuthCompletePage />} />
    <Route path="/auth/error" element={<AuthErrorPage />} />
    <Route path="/docs/guide" element={<GuidePage />} />
    <Route path="/guide" element={<Navigate to="/docs/guide" replace />} />
    <Route path="/" element={<Navigate to="/app" replace />} />
    <Route path="/app" element={<SessionProvider><AppShell /></SessionProvider>}>
      <Route index element={<PageErrorBoundary><DashboardPage /></PageErrorBoundary>} />
    </Route>
    <Route path="*" element={<NotFoundPage />} />
  </Routes>;
}
