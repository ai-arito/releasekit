const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // GA4（gtag.js と計測の送信。Google シグナル有効時は www.google.com にも送る）と Sentry（エラーとフィードバックの送信）を許可する。
  "connect-src 'self' https://clip.releasekit.example.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.google.com",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data: blob: https://account.releasekit.example.com https://*.google-analytics.com https://www.googletagmanager.com",
  "object-src 'none'",
  // Hash of Vite's fixed React refresh preamble; production assets remain external.
  "script-src 'self' 'sha256-Z2/iFzh9VMlVkEOar1f/oSHWwQk3ve1qk/C2WdsC4Xk=' https://static.cloudflareinsights.com https://www.googletagmanager.com",
  "style-src 'self'",
  // Sentry の Session Replay は記録の圧縮に blob: URL の Web Worker を使う。
  "worker-src 'self' blob:",
].join("; ");

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "X-Download-Options": "noopen",
  "X-Frame-Options": "DENY",
  "X-Permitted-Cross-Domain-Policies": "none",
  "X-XSS-Protection": "0",
};

// Assets answer text/markdown and text/plain without a charset, and browsers then read the Japanese text as Latin-1.
const STATIC_TEXT_TYPES = [
  "/assets/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "/docs/*.md",
  "  Content-Type: text/markdown; charset=utf-8",
  "/llms.txt",
  "  Content-Type: text/plain; charset=utf-8",
  "/health.txt",
  "  Content-Type: text/plain; charset=utf-8",
];

export function staticHeadersFile(): string {
  return ["/*", ...Object.entries(SECURITY_HEADERS).map(([name, value]) => `  ${name}: ${value}`), ...STATIC_TEXT_TYPES, ""].join("\n");
}
