import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { SECURITY_HEADERS, staticHeadersFile } from "./shared/security-headers";

const developmentContentSecurityPolicy = SECURITY_HEADERS["Content-Security-Policy"]!.replace(
  "style-src 'self'",
  "style-src 'self' 'unsafe-inline'",
);

function staticSecurityHeaders(): Plugin {
  return {
    name: "logset-static-security-headers",
    applyToEnvironment: (environment) => environment.name === "client",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: staticHeadersFile() });
    },
  };
}

export default defineConfig({
  plugins: [react(), cloudflare(), staticSecurityHeaders()],
  server: {
    headers: { "Content-Security-Policy": developmentContentSecurityPolicy },
  },
  preview: { headers: SECURITY_HEADERS },
  build: { sourcemap: true },
});
