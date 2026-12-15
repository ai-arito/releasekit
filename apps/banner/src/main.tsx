import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { ApiProgress, ToastProvider, UIProvider, UnsavedChangesProvider } from "@service-arito/ui";
import { App } from "./app";
import { CrashScreen } from "./components/crash-screen";
import { startTracking } from "./lib/analytics";
import { subscribeToApiActivity } from "./lib/api";
import "@service-arito/ui/styles.css";
import "./styles.css";
import { initializeTheme } from "./lib/theme";
initializeTheme();
startTracking();
const router = createBrowserRouter([
  {
    path: "*",
    element: (
      <ToastProvider>
        <ApiProgress subscribe={subscribeToApiActivity} />
        <UnsavedChangesProvider>
          <App />
        </UnsavedChangesProvider>
      </ToastProvider>
    ),
    errorElement: (
      <ToastProvider>
        <CrashScreen />
      </ToastProvider>
    ),
  },
]);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UIProvider>
      <RouterProvider router={router} />
    </UIProvider>
  </StrictMode>,
);
