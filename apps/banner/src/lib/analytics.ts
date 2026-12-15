import * as Sentry from "@sentry/react";
import { domToBlob } from "modern-screenshot";
import { useEffect } from "react";
import {
  GA_MEASUREMENT_ID,
  redactSensitiveText,
  redactSensitiveUrl,
  sanitizeBreadcrumbData,
  sanitizeReplaySpanData,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  CLIP_TELEMETRY,
} from "../../shared/tracking";

const ENABLED = false;

const INTERNAL_REFERRERS = ["https://account.releasekit.example.com/"];

declare global {
  interface Window {
    dataLayer: IArguments[];
    gtag: (...args: unknown[]) => void;
  }
}

export function startTracking(): void {
  if (!ENABLED) return;
  Sentry.init({
    ...CLIP_TELEMETRY,
    environment: "browser",
    initialScope: { tags: { service: "banner", environment: "browser" } },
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
    page_location: `${location.origin}${location.pathname}`,
  });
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

type TrackedAccount = { id: string; email: string; displayName: string };

export function useSentryUser(account: TrackedAccount | null): void {
  const id = account?.id ?? null;
  const email = account?.email ?? null;
  const displayName = account?.displayName ?? null;
  useEffect(() => {
    if (!ENABLED) return;
    Sentry.setUser(id === null ? null : { id, email: email ?? undefined, username: displayName ?? undefined });
  }, [id, email, displayName]);
}

export function feedbackAvailable(): boolean {
  return Sentry.getClient() !== undefined;
}

export type FeedbackScreenshot = { blob: Blob; data: Uint8Array };

const TRANSPARENT_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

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

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function isSameOriginUrl(url: string): boolean {
  try {
    return new URL(url, document.baseURI).origin === window.location.origin;
  } catch {
    return false;
  }
}

async function fetchWoff2DataUrl(url: string): Promise<string> {
  if (!isSameOriginUrl(url)) throw new Error("Cross-origin font skipped");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Font fetch failed: ${response.status}`);
  return `data:font/woff2;base64,${arrayBufferToBase64(await response.arrayBuffer())}`;
}

let cachedFontCssPromise: Promise<string> | null = null;

type ParsedFontFace = {
  family: string;
  weight: string;
  style: string;
  display: string;
  unicodeRange: string;
  woff2Url: string;
};

async function extractFontFacesFromSheet(
  sheet: CSSStyleSheet,
): Promise<ParsedFontFace[]> {
  // 同一オリジンの外部 CSS はブラウザキャッシュからテキストで直接読み取り、
  // 数万件の Astryx 原子ルールに対する CSSOM ラッパー生成コストを回避する。
  if (sheet.href) {
    try {
      const url = new URL(sheet.href, document.baseURI);
      if (url.origin === window.location.origin) {
        const res = await fetch(url.href, { cache: "force-cache" });
        if (res.ok) {
          const cssText = await res.text();
          const out: ParsedFontFace[] = [];
          for (const match of cssText.matchAll(/@font-face\s*\{([^}]+)\}/giu)) {
            const body = match[1] ?? "";
            const prop = (name: string) => {
              const found = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "iu").exec(body);
              return found?.[1]?.trim() ?? "";
            };
            const rawFamily = prop("font-family");
            const src = prop("src");
            if (!rawFamily || !src) continue;
            const woff2Match = /url\(["']?([^"')]+\.woff2(?:\?[^"')]+)?)["']?\)/iu.exec(src);
            if (!woff2Match?.[1]) continue;
            const woff2Url = new URL(woff2Match[1], url.href).href;
            if (!isSameOriginUrl(woff2Url)) continue;
            out.push({
              family: rawFamily,
              weight: prop("font-weight") || "400",
              style: prop("font-style") || "normal",
              display: prop("font-display"),
              unicodeRange: prop("unicode-range"),
              woff2Url,
            });
          }
          return out;
        }
      }
    } catch {
    }
  }
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    return [];
  }
  const faceRules: CSSFontFaceRule[] = [];
  collectFontFaceRules(rules, faceRules);
  const out: ParsedFontFace[] = [];
  for (const rule of faceRules) {
    const rawFamily = rule.style.getPropertyValue("font-family").trim();
    if (!rawFamily) continue;
    const src = rule.style.getPropertyValue("src");
    const woff2Match = /url\(["']?([^"')]+\.woff2(?:\?[^"')]+)?)["']?\)/iu.exec(src);
    if (!woff2Match?.[1]) continue;
    const woff2Url = new URL(woff2Match[1], rule.parentStyleSheet?.href ?? document.baseURI).href;
    if (!isSameOriginUrl(woff2Url)) continue;
    out.push({
      family: rawFamily,
      weight: rule.style.getPropertyValue("font-weight").trim() || "400",
      style: rule.style.getPropertyValue("font-style").trim() || "normal",
      display: rule.style.getPropertyValue("font-display").trim(),
      unicodeRange: rule.style.getPropertyValue("unicode-range").trim(),
      woff2Url,
    });
  }
  return out;
}

/**
 * 画像の中ではページのフォントを読めないので、ロード済みフォントの .woff2 だけを並列取得して data: URL 化しキャッシュする。
 * modern-screenshot に任せると一時的な <style> を使い、CSP（style-src 'self'）で止まって撮れない。
 */
async function embeddedFontCss(): Promise<string> {
  if (cachedFontCssPromise) return cachedFontCssPromise;
  let pending: Promise<string> | null = null;
  pending = (async () => {
    const loadedFaces = new Set<string>();
    const loadedFamilies = new Set<string>();
    if ("fonts" in document) {
      for (const face of document.fonts) {
        if (face.status !== "loaded") continue;
        const family = normalizeFontFamily(face.family);
        loadedFamilies.add(family);
        loadedFaces.add(`${family}|${face.weight}|${face.style}`);
      }
    }

    const sheetFaces = await Promise.all(
      [...document.styleSheets].map((sheet) => extractFontFacesFromSheet(sheet)),
    );
    const matched: ParsedFontFace[] = [];
    const uniqueUrls = new Set<string>();

    for (const faces of sheetFaces) {
      for (const face of faces) {
        const family = normalizeFontFamily(face.family);
        if (loadedFamilies.size > 0) {
          if (!loadedFamilies.has(family)) continue;
          if (loadedFaces.size > 0 && !loadedFaces.has(`${family}|${face.weight}|${face.style}`)) continue;
        }
        uniqueUrls.add(face.woff2Url);
        matched.push(face);
      }
    }

    if (uniqueUrls.size === 0) {
      if (cachedFontCssPromise === pending) cachedFontCssPromise = null;
      return "";
    }
    let failedCount = 0;
    const entries = await Promise.all(
      [...uniqueUrls].map(async (url) => {
        try {
          return [url, await fetchWoff2DataUrl(url)] as const;
        } catch {
          failedCount += 1;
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
    if ((failedCount > 0 || !css) && cachedFontCssPromise === pending) {
      cachedFontCssPromise = null;
    }
    return css;
  })().catch((error) => {
    if (cachedFontCssPromise === pending) cachedFontCssPromise = null;
    throw error;
  });
  cachedFontCssPromise = pending;
  return pending;
}

export async function captureViewportBlob(): Promise<Blob> {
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
      if (node.hasAttribute("hidden") || node.hasAttribute("inert") || node.classList.contains("vh")) return false;
      if (node.hasAttribute("popover") && !node.matches(":popover-open")) return false;
      if (node.parentElement?.tagName === "DETAILS" && !node.parentElement.hasAttribute("open") && tag !== "SUMMARY") return false;
      if (node instanceof HTMLElement && node !== target && getComputedStyle(node).display === "none") return false;
      return true;
    },
    // 別オリジンの画像（account のアバターなど）は Cookie 付きで配信され fetch では読めず、connect-src でも止まるので、取りに行かず透明な画像にする。
    fetchFn: async (url) => {
      const { protocol, origin } = new URL(url, document.baseURI);
      return (protocol === "https:" || protocol === "http:") && origin !== window.location.origin ? TRANSPARENT_PIXEL : false;
    },
    type: "image/png",
  });
  if (!blob) throw new Error("スクリーンショットを作れませんでした");
  return blob;
}

export async function captureViewport(): Promise<FeedbackScreenshot> {
  const blob = await captureViewportBlob();
  return { blob, data: new Uint8Array(await blob.arrayBuffer()) };
}

export async function sendFeedback(message: string, screenshot: FeedbackScreenshot | null): Promise<void> {
  const user = Sentry.getIsolationScope().getUser();
  await Sentry.sendFeedback(
    { message, name: user?.username, email: user?.email },
    {
      includeReplay: true,
      attachments: screenshot ? [{ filename: "screenshot.png", data: screenshot.data, contentType: "image/png" }] : undefined,
    },
  );
}
