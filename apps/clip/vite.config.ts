import { existsSync } from "node:fs";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare(existsSync("wrangler.jsonc") ? {} : { configPath: "./wrangler.example.jsonc" })],
  build: {
    assetsDir: "app-assets",
    sourcemap: "hidden",
  },
});
