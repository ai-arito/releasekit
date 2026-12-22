import { normalizeLocale } from "@service-arito/banner-core/worker";

const PUBLIC_WORK_BANNERS_PATH = /^\/public\/v1\/works\/([^/]+)\/banners\.json$/u;
const PUBLIC_MEDIA_PATH = /^\/public\/v2\/media\/([^/]+)\/([^/]+)$/u;

function normalizedVersion(value: string | null): string | null {
  if (value === null || !/^\d+$/u.test(value)) return null;
  return value.replace(/^0+(?=\d)/u, "");
}

export function normalizePublicCacheRequest(request: Request): Request {
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) return request;

  const url = new URL(request.url);
  const workMatch = PUBLIC_WORK_BANNERS_PATH.exec(url.pathname);
  const mediaMatch = PUBLIC_MEDIA_PATH.exec(url.pathname);

  if (workMatch) {
    const requestedLocale = url.searchParams.get("locale");
    url.pathname = `/public/v1/works/${workMatch[1]?.toLowerCase()}/banners.json`;
    url.search = "";
    if (requestedLocale !== null) {
      try {
        url.searchParams.set("locale", normalizeLocale(requestedLocale));
      } catch {
        url.searchParams.set("locale", requestedLocale);
      }
    }
  } else if (mediaMatch) {
    const version = normalizedVersion(url.searchParams.get("v"));
    let locale = mediaMatch[2] ?? "";
    try {
      locale = normalizeLocale(decodeURIComponent(locale));
    } catch {
    }
    url.pathname = `/public/v2/media/${mediaMatch[1]?.toLowerCase()}/${encodeURIComponent(locale)}`;
    url.search = "";
    if (version !== null) url.searchParams.set("v", version);
  }

  const headers = new Headers(request.headers);
  headers.delete("Origin");
  return new Request(url.toString(), {
    method: request.method,
    headers,
    redirect: request.redirect,
    signal: request.signal,
  });
}
