import { ApiProgress, UIProvider, UnsavedChangesProvider } from "@service-arito/ui";
import { NavigationGuard } from "./components/navigation-guard";
import "@service-arito/brand/tokens.css";
import "@service-arito/ui/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { App } from "./app";
import { ToastProvider } from "./context/toast-context";
import { startTracking } from "./lib/analytics";
import { subscribeToApiActivity } from "./lib/api";
import { applyTheme, readTheme } from "./lib/theme";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");

startTracking();
applyTheme(readTheme());

createRoot(root).render(
  <StrictMode>
    <UIProvider>
      <ToastProvider>
        <UnsavedChangesProvider>
          <RouterProvider
            router={createBrowserRouter([
              {
                path: "*",
                element: (
                  <>
                    <NavigationGuard />
                    <ApiProgress subscribe={subscribeToApiActivity} />
                    <App />
                  </>
                ),
              },
            ])}
          />
        </UnsavedChangesProvider>
      </ToastProvider>
    </UIProvider>
  </StrictMode>,
);
