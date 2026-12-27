import type { LandingService } from "./landing-routes";
import { useEffect } from "react";
import { GA_MEASUREMENT_ID, isSensitiveAuthPath, redactSensitivePath, redactSensitiveUrl } from "../../shared/tracking";

const ENABLED = false;
const REGISTRATION_COMPLETE = "releasekit.registrationComplete";

declare global {
  interface Window {
    dataLayer: IArguments[];
    gtag: (...args: unknown[]) => void;
  }
}

type FunnelEvent =
  | ["lp_cta_click", { surface: "root" | LandingService; placement: "hero" | "section" | "footer" }]
  | ["registration_complete", { method: "passkey" }]
  | ["link_created", { is_first: boolean }];

export function trackFunnelEvent(...[name, params]: FunnelEvent): void {
  if (!ENABLED) return;
  if (isSensitiveAuthPath(location.pathname)) {
    if (name === "registration_complete") {
      try {
        sessionStorage.setItem(REGISTRATION_COMPLETE, "1");
      } catch {
        // Storage restrictions must not interrupt registration.
      }
    }
    return;
  }
  if (typeof window.gtag !== "function") return;
  window.gtag("event", name, params);
}

function analyticsPageLocation(
  origin = location.origin,
  pathname = location.pathname,
): string {
  return `${origin}${redactSensitivePath(pathname)}`;
}

function analyticsPageReferrer(referrer = document.referrer): string | undefined {
  return referrer ? redactSensitiveUrl(referrer) : undefined;
}

function refreshAnalyticsPageLocation(): void {
  if (isSensitiveAuthPath(location.pathname) || typeof window.gtag !== "function") return;
  window.gtag("set", { page_location: analyticsPageLocation() });
}

export function startTracking(): void {
  if (!ENABLED) return;
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  window.dataLayer = [];
  if (!isSensitiveAuthPath(location.pathname)) startAnalytics();
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method].bind(history);
    history[method] = (...args: Parameters<History["pushState"]>) => {
      original(...args);
      refreshAnalyticsPageLocation();
    };
  }
  window.addEventListener("popstate", refreshAnalyticsPageLocation);
  requestAnimationFrame(() => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(startClients, { timeout: 1_000 });
    else setTimeout(startClients, 0);
  });
}

function startAnalytics() {
  // gtag.js は arguments オブジェクトのまま dataLayer に積まれることを前提にしている。
  window.gtag = function gtag() {
    if (isSensitiveAuthPath(location.pathname)) return;
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer.push(arguments);
  };
  window.gtag("js", new Date());
  const pageReferrer = analyticsPageReferrer();
  window.gtag("config", GA_MEASUREMENT_ID, {
    page_location: analyticsPageLocation(),
    ...(pageReferrer ? { page_referrer: pageReferrer } : {}),
  });
  try {
    if (sessionStorage.getItem(REGISTRATION_COMPLETE) === "1") {
      sessionStorage.removeItem(REGISTRATION_COMPLETE);
      trackFunnelEvent("registration_complete", { method: "passkey" });
    }
  } catch {
    // Storage may be disabled.
  }
}

function startClients() {
  void loadSentry().catch(() => {});
  if (isSensitiveAuthPath(location.pathname) || typeof window.gtag !== "function") return;
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  document.head.appendChild(script);
}

type Client = typeof import("./sentry");
let pending: Promise<Client> | undefined;
let client: Client | undefined;
let currentUser: Parameters<Client["setUser"]>[0] = null;
const earlyErrors: unknown[] = [];

export function captureException(error: unknown) {
  if (!ENABLED) return;
  if (client) client.captureException(error);
  else if (earlyErrors.length < 10) earlyErrors.push(error);
}

function onError(event: ErrorEvent) {
  captureException(event.error ?? event.message);
}

function onRejection(event: PromiseRejectionEvent) {
  captureException(event.reason);
}

function loadSentry() {
  return pending ??= import("./sentry").then(sdk => {
    sdk.initialize();
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    client = sdk;
    sdk.setUser(currentUser);
    for (const error of earlyErrors.splice(0)) sdk.captureException(error);
    return sdk;
  }).catch(error => {
    pending = undefined;
    throw error;
  });
}

type TrackedAccount = { id: string; email: string; displayName: string };

export function useSentryUser(account: TrackedAccount | null): void {
  const id = account?.id ?? null;
  const email = account?.email ?? null;
  const displayName = account?.displayName ?? null;
  useEffect(() => {
    if (!ENABLED) return;
    currentUser = id === null ? null : { id, email: email ?? undefined, username: displayName ?? undefined };
    client?.setUser(currentUser);
  }, [id, email, displayName]);
}

export function feedbackAvailable(): boolean {
  return ENABLED;
}

export type FeedbackReporter = { name: string; email: string };

/**
 * 不具合の報告・ご意見を Sentry に送る。送信に失敗したら reject する。
 * hint を渡すと既定の includeReplay が消えるので、直前の画面の記録を付けるよう明示する。
 */
export async function sendFeedback(message: string, reporter: FeedbackReporter | null, screenshot: Blob | null): Promise<void> {
  const sdk = await loadSentry();
  await sdk.sendFeedback(
    { ...(reporter ?? {}), message, url: redactSensitiveUrl(window.location.href) },
    {
      includeReplay: true,
      attachments: screenshot ? [{ filename: "screenshot.png", data: new Uint8Array(await screenshot.arrayBuffer()), contentType: "image/png" }] : [],
    },
  );
}

function collectFontFaceRules(rules: CSSRuleList, out: CSSFontFaceRule[]): void {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (rule.type === CSSRule.STYLE_RULE || rule.type === CSSRule.KEYFRAMES_RULE) continue;
    if (rule.type === CSSRule.FONT_FACE_RULE) {
      out.push(rule as CSSFontFaceRule);
    } else if ("cssRules" in rule) {
      collectFontFaceRules((rule as CSSGroupingRule).cssRules, out);
    }
  }
}

export function warmCaptureFonts(): void {
  void embeddedFontCss().catch(() => {});
}

const CAPTURE_STYLE_PROPERTIES: string[] = [
  "display", "position", "top", "right", "bottom", "left", "z-index", "box-sizing",
  "width", "min-width", "max-width", "height", "min-height", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "overflow-x", "overflow-y", "visibility", "opacity",
  "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis",
  "align-items", "align-self", "justify-content", "row-gap", "column-gap",
  "grid-template-columns", "grid-template-rows", "grid-column-start", "grid-column-end",
  "background-color", "background-image", "background-size", "background-position",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "border-collapse", "table-layout", "box-shadow", "transform", "object-fit",
  "color", "font-family", "font-size", "font-weight", "font-style", "line-height",
  "text-align", "text-decoration-line", "text-overflow", "white-space", "word-break", "overflow-wrap",
  "fill", "stroke", "stroke-width",
];

function normalizeFontFamily(value: string): string {
  return value.replace(/^["']|["']$/gu, "").trim().toLowerCase();
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

const woff2DataUrlCache = new Map<string, string>();

async function fetchWoff2DataUrl(url: string): Promise<string> {
  const parsed = new URL(url, location.origin);
  if (parsed.origin !== location.origin) {
    throw new Error("Cross-origin font URL is not allowed");
  }
  const cached = woff2DataUrlCache.get(parsed.href);
  if (cached) return cached;
  const response = await fetch(parsed.href, { cache: "force-cache" });
  if (!response.ok) throw new Error(`Font fetch failed: ${response.status}`);
  const dataUrl = `data:font/woff2;base64,${arrayBufferToBase64(await response.arrayBuffer())}`;
  woff2DataUrlCache.set(parsed.href, dataUrl);
  return dataUrl;
}

let cachedFontCssPromise: Promise<string> | null = null;

/**
 * 画像の中ではページのフォントを読めないので、ロード済みフォントの同一オリジン .woff2 だけを並列取得して data: URL 化しキャッシュする。
 * フォント未ロードや取得失敗時は恒久キャッシュせず次回再試行できるようにする。
 * modern-screenshot に任せると、CSP（style-src 'self'）の下では一時的な <style> を読めずに失敗する。
 */
async function embeddedFontCss(): Promise<string> {
  if (cachedFontCssPromise) return cachedFontCssPromise;
  let shouldEvict = false;
  const currentPromise = (async () => {
    const loadedFaces = new Set<string>();
    if ("fonts" in document) {
      for (const face of document.fonts) {
        if (face.status !== "loaded") continue;
        const family = normalizeFontFamily(face.family);
        loadedFaces.add(`${family}|${face.weight}|${face.style}`);
      }
    }

    const matched: Array<{
      family: string;
      weight: string;
      style: string;
      display: string;
      unicodeRange: string;
      woff2Url: string;
    }> = [];
    const uniqueUrls = new Set<string>();

    for (const sheet of document.styleSheets) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      const faceRules: CSSFontFaceRule[] = [];
      collectFontFaceRules(rules, faceRules);
      for (const rule of faceRules) {
        const rawFamily = rule.style.getPropertyValue("font-family").trim();
        if (!rawFamily) continue;
        const family = normalizeFontFamily(rawFamily);
        const weight = rule.style.getPropertyValue("font-weight").trim() || "400";
        const style = rule.style.getPropertyValue("font-style").trim() || "normal";
        if (loadedFaces.size > 0 && !loadedFaces.has(`${family}|${weight}|${style}`)) continue;
        const src = rule.style.getPropertyValue("src");
        const woff2Match = /url\(["']?([^"')]+\.woff2(?:\?[^"')]+)?)["']?\)/iu.exec(src);
        if (!woff2Match?.[1]) continue;
        const resolved = new URL(woff2Match[1], rule.parentStyleSheet?.href ?? document.baseURI);
        if (resolved.origin !== location.origin) continue;
        uniqueUrls.add(resolved.href);
        matched.push({
          family: rawFamily,
          weight,
          style,
          display: rule.style.getPropertyValue("font-display").trim(),
          unicodeRange: rule.style.getPropertyValue("unicode-range").trim(),
          woff2Url: resolved.href,
        });
      }
    }

    if (uniqueUrls.size === 0 || loadedFaces.size === 0) {
      shouldEvict = true;
      return "";
    }
    let hadFailure = false;
    const entries = await Promise.all(
      [...uniqueUrls].map(async (url) => {
        try {
          return [url, await fetchWoff2DataUrl(url)] as const;
        } catch {
          hadFailure = true;
          return [url, null] as const;
        }
      }),
    );
    const dataUrls = new Map(entries);

    const css = matched.flatMap((item) => {
      const dataUrl = dataUrls.get(item.woff2Url);
      if (!dataUrl) return [];
      const props = [
        `font-family: ${item.family};`,
        `font-style: ${item.style};`,
        `font-weight: ${item.weight};`,
        item.display ? `font-display: ${item.display};` : "",
        item.unicodeRange ? `unicode-range: ${item.unicodeRange};` : "",
        `src: url("${dataUrl}") format("woff2");`,
      ].filter(Boolean);
      return [`@font-face { ${props.join(" ")} }`];
    }).join("\n");

    if (hadFailure || css.length === 0) {
      shouldEvict = true;
    }
    return css;
  })();
  if (!shouldEvict) {
    cachedFontCssPromise = currentPromise;
    currentPromise.then(
      () => {
        if (shouldEvict && cachedFontCssPromise === currentPromise) cachedFontCssPromise = null;
      },
      () => {
        if (cachedFontCssPromise === currentPromise) cachedFontCssPromise = null;
      },
    );
  }
  return currentPromise;
}

const excludedCaptureTags = new Set(["SCRIPT", "NOSCRIPT", "STYLE", "LINK", "META", "IFRAME"]);

export async function captureViewport(): Promise<Blob> {
  const [fontCss, { domToBlob }] = await Promise.all([embeddedFontCss(), import("modern-screenshot")]);
  const target = document.getElementById("root") ?? document.body;
  const blob = await domToBlob(target, {
    width: window.innerWidth,
    height: window.innerHeight,
    style: { marginTop: `${-window.scrollY}px`, marginLeft: `${-window.scrollX}px` },
    scale: 1,
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    font: fontCss ? { cssText: fontCss } : false,
    includeStyleProperties: CAPTURE_STYLE_PROPERTIES,
    features: { copyScrollbar: false, restoreScrollPosition: false, removeAbnormalAttributes: false, removeControlCharacter: false, fixSvgXmlDecode: false },
    filter: (node) => {
      if (!(node instanceof Element)) return true;
      const tag = node.tagName;
      if (excludedCaptureTags.has(tag)) return false;
      if (tag === "DIALOG" && !node.hasAttribute("open")) return false;
      if (node.hasAttribute("hidden")) return false;
      if (node.hasAttribute("popover") && !node.matches(":popover-open")) return false;
      return true;
    },
    type: "image/png",
  });
  if (!blob) throw new Error("スクリーンショットを作れませんでした");
  return blob;
}
