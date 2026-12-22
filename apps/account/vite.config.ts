import { existsSync } from "node:fs";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { getService } from "@service-arito/brand";

export default defineConfig({
  plugins: [react(), cloudflare(existsSync("wrangler.jsonc") ? {} : { configPath: "./wrangler.example.jsonc" }), {
    name: "account-brand-metadata",
    transformIndexHtml: { order: "pre", handler(html) {
      const brand = getService("account");
      return html.replaceAll("__ARITO_PRODUCT__", brand.productName)
        .replaceAll("__ARITO_TITLE__", brand.pageTitle)
        .replaceAll("__ARITO_FAVICON__", `../../packages/brand/assets/${brand.faviconFile}`);
    } },
  }, {
    name: "account-font-preloads",
    transformIndexHtml(_, { bundle }) {
      return Object.keys(bundle ?? {})
        .filter(file => /figtree-latin-(400|500|600)-normal.*\.woff2$/.test(file))
        .map(file => ({
          tag: "link",
          attrs: { rel: "preload", href: "/" + file, as: "font", type: "font/woff2", crossorigin: true },
        }));
    },
  }],
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            manualChunks(id) {
              if (/\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return "react";
            },
          },
        },
      },
    },
  },
  build: {
    sourcemap: true,
  },
});
