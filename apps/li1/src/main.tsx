import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { ApiProgress, ToastProvider, UIProvider, UnsavedChangesProvider } from "@service-arito/ui";
import { App } from "./app";
import { startTracking } from "./lib/analytics";
import { subscribeToApiActivity } from "./lib/api";
import { applyTheme, storedTheme } from "./lib/theme";
import "@service-arito/ui/styles.css";
import "./styles.css";

const router = createBrowserRouter([{ path: "*", element: <><ApiProgress subscribe={subscribeToApiActivity} /><App /></> }]);

startTracking();
applyTheme(storedTheme());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (document.documentElement.dataset.theme === "system") applyTheme("system");
});

createRoot(document.getElementById("root")!).render(
  <StrictMode><UIProvider><ToastProvider><UnsavedChangesProvider><RouterProvider router={router} /></UnsavedChangesProvider></ToastProvider></UIProvider></StrictMode>,
);
