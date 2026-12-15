import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { getService } from "@service-arito/brand";

export default defineConfig({
  plugins: [react(), cloudflare(), {
    name: "account-brand-metadata",
    transformIndexHtml: { order: "pre", handler(html) {
      const brand = getService("account");
      return html.replaceAll("__ARITO_PRODUCT__", brand.productName)
        .replaceAll("__ARITO_TITLE__", brand.pageTitle)
        .replaceAll("__ARITO_FAVICON__", `../../packages/brand/assets/${brand.faviconFile}`);
    } },
  }],
  build: {
    sourcemap: true,
  },
});
