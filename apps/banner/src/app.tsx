import { Navigate, Route, Routes } from "react-router-dom";
import { AuthCompletePage } from "./pages/auth-complete";
import { DashboardPage } from "./pages/dashboard";
import { NotFoundPage } from "./pages/not-found";

export function App() {
  return <Routes>
    <Route path="/" element={<Navigate replace to="/app" />} />
    <Route path="/app" element={<DashboardPage />} />
    <Route path="/auth/complete" element={<AuthCompletePage />} />
    <Route path="*" element={<NotFoundPage />} />
  </Routes>;
}
