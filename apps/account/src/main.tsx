import { ApiProgress, UIProvider, UnsavedChangesProvider } from "@service-arito/ui";
import { NavigationGuard } from "./components/navigation-guard";
import { subscribeToApiActivity } from "./lib/api";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider, ScrollRestoration } from "react-router-dom";
import { App } from "./app";
import { AppErrorScreen, RouteErrorScreen } from "./components/route-screens";
import { ToastProvider } from "./context/toast-context";
import { captureException, startTracking } from "./lib/analytics";
import "@service-arito/brand/tokens.css";
import "@service-arito/ui/styles.css";
import "./styles.css";
import "./styles/account.css";

class ErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { captureException(error); }
  render() { return this.state.failed ? <AppErrorScreen /> : this.props.children; }
}

startTracking();

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");

createRoot(root).render(
  <StrictMode>
    <UIProvider>
      <ErrorBoundary>
        <ToastProvider><UnsavedChangesProvider><RouterProvider router={createBrowserRouter([{
          path: "*",
          element: <><ScrollRestoration /><NavigationGuard /><ApiProgress subscribe={subscribeToApiActivity} /><App /></>,
          errorElement: <RouteErrorScreen />,
        }])} /></UnsavedChangesProvider></ToastProvider>
      </ErrorBoundary>
    </UIProvider>
  </StrictMode>,
);
