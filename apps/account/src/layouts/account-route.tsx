import { Navigate, useLocation } from "react-router-dom";
import { defaultHomePath } from "../../shared/account-types";
import { AccountProvider, useAccount } from "../context/account-context";
import { DashboardPage } from "../pages/app/dashboard";
import { AppShell } from "./app-shell";

export default function AccountRoute() {
  return <AccountProvider><AppShell /></AccountProvider>;
}

export function AppHomeRoute() {
  const { snapshot } = useAccount();
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  const home = snapshot.user.defaultHomeService;
  if (home !== "account" && !search.has("from") && !search.has("circle")) {
    return <Navigate to={defaultHomePath(home)} replace />;
  }
  return <DashboardPage />;
}
