import { createHash } from "node:crypto";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const base = "/";
const devCspNoncePlaceholder = "__LI1_DEV_CSP_NONCE__";

export default defineConfig(({ command }) => ({
  base,
  ...(command === "serve" ? { html: { cspNonce: devCspNoncePlaceholder } } : {}),
  define: command === "serve" ? {
    "import.meta.env.REACT_REFRESH_CSP_HASH": JSON.stringify(`'sha256-${createHash("sha256").update(react.preambleCode.replace("__BASE__", base)).digest("base64")}'`),
    "import.meta.env.DEV_CSP_NONCE_PLACEHOLDER": JSON.stringify(devCspNoncePlaceholder),
  } : {},
  plugins: [react(), cloudflare()],
}));
