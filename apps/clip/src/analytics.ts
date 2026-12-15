import * as Sentry from "@sentry/react";
import { domToBlob } from "modern-screenshot";
import {
  GA_MEASUREMENT_ID,
  redactSensitiveText,
  redactSensitiveUrl,
  sanitizeBreadcrumbData,
  sanitizeReplaySpanData,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  CLIP_TELEMETRY,
  TRACKING_ENABLED,
} from "../shared/tracking";

const INTERNAL_REFERRERS = ["https://account.releasekit.example.com/"];
const TRANSPARENT_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

declare global {
  interface Window {
    dataLayer: IArguments[];
    gtag: (...args: unknown[]) => void;
  }
}

function analyticsPageLocation(): string {
  return `${location.origin}${location.pathname}`;
}

function refreshAnalyticsPageLocation(): void {
  window.gtag("set", { page_location: analyticsPageLocation() });
}

export function startTracking(): void {
  if (!TRACKING_ENABLED) return;
  Sentry.init({
    ...CLIP_TELEMETRY,
    integrations: [
      Sentry.replayIntegration({
        maskAllText: true,
        maskAllInputs: true,
        blockAllMedia: true,
        unmask: [],
        unblock: [],
        beforeAddRecordingEvent(event) {
          if (event.data.tag === "performanceSpan") {
            const payload = event.data.payload;
            if (/^resource\.(?:img|image|audio|video|object|embed|input|track)$/u.test(payload.op)) return null;
            const nextDescription = typeof payload.description === "string"
              ? redactSensitiveUrl(payload.description)
              : payload.description;
            const nextData = sanitizeReplaySpanData(payload.data);
            if (nextDescription !== payload.description || nextData !== undefined) {
              return {
                ...event,
                data: {
                  ...event.data,
                  payload: {
                    ...payload,
                    description: nextDescription,
                    ...(nextData !== undefined ? { data: nextData } : {}),
                  },
                },
              };
            }
            return event;
          }
          if (event.data.tag === "breadcrumb") {
            const payload = event.data.payload;
            const nextMessage = typeof payload.message === "string"
              ? redactSensitiveText(payload.message)
              : payload.message;
            const nextData = sanitizeBreadcrumbData(payload.data);
            return {
              ...event,
              data: {
                ...event.data,
                payload: {
                  ...payload,
                  ...(nextMessage !== undefined ? { message: nextMessage } : {}),
                  ...(nextData !== undefined ? { data: nextData } : {}),
                },
              },
            };
          }
          return event;
        },
      }),
    ],
    beforeSend(event) {
      return sanitizeSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return sanitizeSentryBreadcrumb(breadcrumb);
    },
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
  });
  Sentry.addEventProcessor((event) => sanitizeSentryEvent(event));
  window.dataLayer = [];
  // gtag.js は arguments オブジェクトのまま dataLayer に積まれることを前提にしている。
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer.push(arguments);
  };
  window.gtag("js", new Date());
  window.gtag("config", GA_MEASUREMENT_ID, {
    ignore_referrer: INTERNAL_REFERRERS.some((origin) => document.referrer.startsWith(origin)),
    page_location: analyticsPageLocation(),
  });
  const originalPushState = history.pushState.bind(history);
  history.pushState = (...args) => {
    originalPushState(...args);
    refreshAnalyticsPageLocation();
  };
  const originalReplaceState = history.replaceState.bind(history);
  history.replaceState = (...args) => {
    originalReplaceState(...args);
    refreshAnalyticsPageLocation();
  };
  window.addEventListener("popstate", refreshAnalyticsPageLocation);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  document.head.appendChild(script);
  const warmFonts = () => { void embeddedFontCss().catch(() => {}); };
  void document.fonts?.ready.then(() => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(warmFonts, { timeout: 3_000 });
    } else {
      globalThis.setTimeout(warmFonts, 1_000);
    }
  });
}

export function identifyUser(account: { id: string; email: string; displayName: string } | null): void {
  if (!TRACKING_ENABLED) return;
  Sentry.setUser(account ? { id: account.id, email: account.email, username: account.displayName } : null);
}

function collectFontFaceRules(rules: CSSRuleList, out: CSSFontFaceRule[]): void {
  const nested: CSSRuleList[] = [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (rule.type === CSSRule.STYLE_RULE || rule.type === CSSRule.KEYFRAMES_RULE) continue;
    if (rule.type === CSSRule.FONT_FACE_RULE) {
      out.push(rule as CSSFontFaceRule);
    } else if ("cssRules" in rule) {
      const layerName = "name" in rule ? String((rule as { name?: unknown }).name ?? "") : "";
      if (layerName === "base") {
        collectFontFaceRules((rule as CSSGroupingRule).cssRules, out);
      } else {
        nested.push((rule as CSSGroupingRule).cssRules);
      }
    }
  }
  for (const childRules of nested) {
    collectFontFaceRules(childRules, out);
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

function normalizeUnicodeRange(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/\s+/gu, "")
    .replace(/u\+0*([0-9a-f]+)/gu, "u+$1")
    .replace(/-0*([0-9a-f]+)/gu, "-$1");
  return normalized === "u+0-10ffff" ? "" : normalized;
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

async function fetchWoff2DataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Font fetch failed: ${response.status}`);
  return `data:font/woff2;base64,${arrayBufferToBase64(await response.arrayBuffer())}`;
}

let cachedFontCssPromise: Promise<string> | null = null;

/**
 * 画像の中ではページのフォントを読めないので、ロード済みフォントの .woff2 だけを並列取得して data: URL 化しキャッシュする。
 * modern-screenshot の既定の埋め込みは一時的な <style> を使い、CSP の style-src（'unsafe-inline' なし）で止まるため自前で渡す。
 */
async function embeddedFontCss(): Promise<string> {
  if (cachedFontCssPromise) return cachedFontCssPromise;
  const load = async (): Promise<{ css: string; complete: boolean }> => {
    const loadedFaces = new Set<string>();
    const loadedFamilies = new Set<string>();
    if ("fonts" in document) {
      for (const face of document.fonts) {
        if (face.status !== "loaded") continue;
        const family = normalizeFontFamily(face.family);
        loadedFamilies.add(family);
        loadedFaces.add(`${family}|${face.weight}|${face.style}|${normalizeUnicodeRange(face.unicodeRange)}`);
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
        const unicodeRange = rule.style.getPropertyValue("unicode-range").trim();
        if (loadedFamilies.size > 0) {
          if (!loadedFamilies.has(family)) continue;
          if (loadedFaces.size > 0 && !loadedFaces.has(`${family}|${weight}|${style}|${normalizeUnicodeRange(unicodeRange)}`)) continue;
        }
        const src = rule.style.getPropertyValue("src");
        const woff2Match = /url\(["']?([^"')]+\.woff2(?:\?[^"')]+)?)["']?\)/iu.exec(src);
        if (!woff2Match?.[1]) continue;
        const resolved = new URL(woff2Match[1], rule.parentStyleSheet?.href ?? document.baseURI);
        if (resolved.origin !== window.location.origin) continue;
        const resolvedUrl = resolved.href;
        uniqueUrls.add(resolvedUrl);
        matched.push({
          family: rawFamily,
          weight,
          style,
          display: rule.style.getPropertyValue("font-display").trim(),
          unicodeRange,
          woff2Url: resolvedUrl,
        });
      }
    }

    if (uniqueUrls.size === 0) return { css: "", complete: false };
    let hadFetchFailure = false;
    const entries = await Promise.all(
      [...uniqueUrls].map(async (url) => {
        try {
          return [url, await fetchWoff2DataUrl(url)] as const;
        } catch {
          hadFetchFailure = true;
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

    return { css, complete: !hadFetchFailure && css.length > 0 };
  };
  const promise = load()
    .then(({ css, complete }) => {
      if (!complete && cachedFontCssPromise === promise) cachedFontCssPromise = null;
      return css;
    })
    .catch((error) => {
      if (cachedFontCssPromise === promise) cachedFontCssPromise = null;
      throw error;
    });
  cachedFontCssPromise = promise;
  return promise;
}

export async function captureViewport(): Promise<Blob> {
  const fontCss = await embeddedFontCss();
  const target = document.getElementById("root") ?? document.body;
  const blob = await domToBlob(target, {
    width: window.innerWidth,
    height: window.innerHeight,
    style: { marginTop: `${-window.scrollY}px`, marginLeft: `${-window.scrollX}px` },
    scale: 1,
    backgroundColor: getComputedStyle(document.body).backgroundColor,
    font: fontCss ? { cssText: fontCss } : false,
    includeStyleProperties: CAPTURE_STYLE_PROPERTIES,
    features: { copyScrollbar: false, restoreScrollPosition: false, removeAbnormalAttributes: false, fixSvgXmlDecode: false },
    filter: (node) => {
      if (!(node instanceof Element)) return true;
      const tag = node.tagName;
      if (tag === "SCRIPT" || tag === "NOSCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "META" || tag === "IFRAME") return false;
      if (tag === "DIALOG" && !node.hasAttribute("open")) return false;
      if (node.hasAttribute("hidden")) return false;
      if (node.classList.contains("vh")) return false;
      if (node.hasAttribute("popover") && !node.matches(":popover-open")) return false;
      if (node.parentElement?.tagName === "DETAILS" && !node.parentElement.hasAttribute("open") && tag !== "SUMMARY") return false;
      if (node instanceof HTMLElement && node.offsetParent === null && getComputedStyle(node).display === "none") return false;
      return true;
    },
    fetchFn: async (url) => {
      const { protocol, origin } = new URL(url, document.baseURI);
      return (protocol === "https:" || protocol === "http:") && origin !== window.location.origin ? TRANSPARENT_PIXEL : false;
    },
    type: "image/png",
  });
  if (!blob) throw new Error("スクリーンショットを作れませんでした");
  return blob;
}
