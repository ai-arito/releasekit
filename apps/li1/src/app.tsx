import { Navigate, Route, Routes } from "react-router-dom";
import { DashboardPage } from "./pages/dashboard";
import { EmbedGuidePage } from "./pages/embed-guide";
import { SignedOutPage } from "./pages/signed-out";
import { NotFoundPage } from "./pages/not-found";

export function App() {
  return <Routes>
    <Route path="/" element={<Navigate replace to="/app" />} />
    <Route path="/app" element={<DashboardPage />} />
    <Route path="/guide/embed" element={<EmbedGuidePage />} />
    <Route path="/signed-out" element={<SignedOutPage />} />
    <Route path="*" element={<NotFoundPage />} />
  </Routes>;
}
