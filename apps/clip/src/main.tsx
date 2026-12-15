import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ApiProgress, UIProvider } from "@service-arito/ui";
import { App } from "./app";
import { subscribeToApiActivity } from "./domain/api-activity";
import { startTracking } from "./analytics";
import { applyTheme, storedTheme } from "./domain/theme";
import "@fontsource-variable/inter";
import "@service-arito/brand/tokens.css";
import "@service-arito/ui/styles.css";
import "./styles.css";

applyTheme(storedTheme());
startTracking();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UIProvider>
      <BrowserRouter>
        <ApiProgress subscribe={subscribeToApiActivity} />
        <App />
      </BrowserRouter>
    </UIProvider>
  </StrictMode>,
);
