import * as Sentry from "@sentry/react";
import { ApiProgress, UIProvider, UnsavedChangesProvider } from "@service-arito/ui";
import { NavigationGuard } from "./components/navigation-guard";
import { subscribeToApiActivity } from "./lib/api";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider, ScrollRestoration } from "react-router-dom";
import { App } from "./app";
import { AppErrorScreen, RouteErrorScreen } from "./components/ui";
import { ToastProvider } from "./context/toast-context";
import { startTracking } from "./lib/analytics";
import "@service-arito/brand/tokens.css";
import "@service-arito/ui/styles.css";
import "./styles.css";
import "./styles/auth.css";
import "./styles/landing.css";
import "./styles/account.css";
import "./styles/admin.css";

startTracking();

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");

createRoot(root).render(
  <StrictMode>
    <UIProvider>
      <Sentry.ErrorBoundary fallback={<AppErrorScreen />}>
        <ToastProvider><UnsavedChangesProvider><RouterProvider router={createBrowserRouter([{
          path: "*",
          element: <><ScrollRestoration /><NavigationGuard /><ApiProgress subscribe={subscribeToApiActivity} /><App /></>,
          errorElement: <RouteErrorScreen />,
        }])} /></UnsavedChangesProvider></ToastProvider>
      </Sentry.ErrorBoundary>
    </UIProvider>
  </StrictMode>,
);
