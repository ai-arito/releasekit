import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { THEME_COLORS, type Theme } from "@service-arito/brand";
import type { AppEnv } from "./types";
import { SECURITY_HEADERS } from "../shared/security-headers";
import { ApiError, errorResponse, requireSameOrigin } from "./core/http";

function renderThemedHtml(response: Response, cookieTheme: Theme | null): Response {
  const theme: Theme = cookieTheme ?? "system";
  response.headers.delete("ETag");
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  return new HTMLRewriter()
    .on("html", {
      element(element) {
        element.setAttribute("data-theme", theme);
        if (cookieTheme !== null) element.setAttribute("data-theme-source", "server");
      },
    })
    .on('meta[name="theme-color"]', {
      element(element) {
        if (theme !== "system") element.setAttribute("content", THEME_COLORS[theme]);
      },
    })
    .transform(response);
}

export function createApp() {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    const requestId = c.req.header("CF-Ray") ?? crypto.randomUUID();
    c.set("requestId", requestId);
    await next();
    if (!c.req.path.startsWith("/o/") && !c.req.path.startsWith("/p/")) c.header("X-Request-Id", requestId);
  });

  app.use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!c.res.headers.has(name)) c.res.headers.set(name, value);
    }
  });

  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    await next();
  });
  app.use("/api/*", bodyLimit({
    maxSize: 64 * 1024,
    onError: () => {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "リクエストのサイズが上限を超えています。");
    },
  }));
  app.use("/api/*", requireSameOrigin);

  function redirectToAccount(c: import("hono").Context<AppEnv>, targetPath: string): Response {
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    const search = new URL(c.req.url).search;
    return c.redirect(`${c.env.ACCOUNT_ORIGIN}${targetPath}${search}`, 302);
  }

  app.get("/", (c) => {
    if (c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
      return redirectToAccount(c, "/app/changelogs");
    }
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.redirect("/app", 302);
  });

  app.all("/index.html", (c) => {
    if (c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
      return redirectToAccount(c, "/app/changelogs");
    }
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.redirect("/app", 302);
  });

  app.all("/app", (c, next) => {
    if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
      return redirectToAccount(c, "/app/changelogs");
    }
    return next();
  });

  app.all("/app/*", (c, next) => {
    if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
      return redirectToAccount(c, "/app/changelogs");
    }
    return next();
  });

  app.all("/docs/guide", (c, next) => {
    if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
      return redirectToAccount(c, "/docs/changelogs/guide");
    }
    return next();
  });

  app.all("/guide", (c, next) => {
    if ((c.req.method === "GET" || c.req.method === "HEAD") && c.env.REDIRECT_APP_TO_ACCOUNT === "true") {
      return redirectToAccount(c, "/docs/changelogs/guide");
    }
    return next();
  });
  function assetResponse(c: import("hono").Context<AppEnv>, asset: Response, headers = new Headers(asset.headers)): Response {
    const response = new Response(asset.body, {
      status: asset.status,
      statusText: asset.statusText,
      headers,
    });
    if (!response.headers.get("Content-Type")?.toLowerCase().includes("text/html")) return response;
    const rawTheme = getCookie(c, "__Host-logset_theme");
    const cookieTheme: Theme | null = rawTheme === "dark" || rawTheme === "light" || rawTheme === "system" ? rawTheme : null;
    return renderThemedHtml(response, cookieTheme);
  }

  function isHtmlNavigation(c: import("hono").Context<AppEnv>): boolean {
    return (c.req.method === "GET" || c.req.method === "HEAD")
      && (c.req.header("Sec-Fetch-Mode") === "navigate" || c.req.header("Accept")?.includes("text/html") === true);
  }

  app.notFound(async (c) => {
    const path = c.req.path;
    if (
      path.startsWith("/api/")
      || path === "/mcp"
      || path.startsWith("/mcp/")
      || path.startsWith("/oauth/")
      || path.startsWith("/.well-known/")
      || path === "/authorize"
      || path === "/work-summary"
      || path === "/navigation/search"
    ) {
      return c.json({
        error: { code: "ROUTE_NOT_FOUND", message: "APIが見つかりません。", requestId: c.get("requestId") },
      }, 404);
    }

    if (/\/\.env(?:[./]|$)|\.php(?:\/|$)/iu.test(path)) {
      c.header("Cache-Control", "no-store");
      c.header("Cloudflare-CDN-Cache-Control", "no-store");
      return c.text("Not Found", 404);
    }

    if (isHtmlNavigation(c)) {
      const shellUrl = new URL("/", c.req.url);
      const shellRequest = new Request(shellUrl, c.req.raw);
      return assetResponse(c, await c.env.ASSETS.fetch(shellRequest));
    }

    const asset = await c.env.ASSETS.fetch(c.req.raw);
    if (asset.status !== 404) return assetResponse(c, asset);
    const headers = new Headers(asset.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("Cloudflare-CDN-Cache-Control", "no-store");
    return assetResponse(c, asset, headers);
  });

  app.onError((error, c) => errorResponse(c, error));
  return app;
}
