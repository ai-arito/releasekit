import {
  CHANGELOG_PLATFORMS,
  optionLabel,
  type ChangelogLocale,
} from "./changelog";
import { resolvePublicPageLocale, type PublicChangelogData } from "./public-changelog";

export const PUBLIC_HTML_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatPublicDate(iso: string, locale: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return escapeHtml(iso);
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "Asia/Tokyo",
    }).format(timestamp);
  } catch {
    return new Intl.DateTimeFormat("ja-JP", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "Asia/Tokyo",
    }).format(timestamp);
  }
}

function localeDisplayName(locale: ChangelogLocale, displayLocale: string): string {
  try {
    return new Intl.DisplayNames([displayLocale], { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

function pickEntryLocalization(
  localizations: Record<string, { title?: string | null; content: string }>,
  activeLocale: string,
  primaryLocale: string,
): { locale: string; title?: string | null; content: string } {
  const exact = localizations[activeLocale];
  if (exact) return { locale: activeLocale, ...exact };
  const primary = localizations[primaryLocale];
  if (primary) return { locale: primaryLocale, ...primary };
  const firstKey = Object.keys(localizations)[0] ?? primaryLocale;
  const first = localizations[firstKey];
  return { locale: firstKey, title: first?.title ?? null, content: first?.content ?? "" };
}

const BASE_CSS = `:root{color-scheme:light dark;--bg:#f1f1f1;--surface:#ffffff;--surface-2:#f1f1f1;--ink:#000000;--ink-2:#474747;--ink-3:#595959;--line:#d4d4d4;--rule:rgba(0,0,0,.08);--accent:#1b1b1b;--btn-fg:#ffffff;--ring:0 0 0 1px rgba(0,0,0,.08);--shadow-sm:0 1px 2px rgba(0,0,0,.05)}
@media (prefers-color-scheme:dark){:root{--bg:#1b1b1b;--surface:#262626;--surface-2:#1b1b1b;--ink:#ffffff;--ink-2:#9e9e9e;--ink-3:#9e9e9e;--line:#525252;--rule:rgba(255,255,255,.1);--accent:#f1f1f1;--btn-fg:#1b1b1b;--ring:0 0 0 1px rgba(255,255,255,.1);--shadow-sm:0 1px 2px rgba(0,0,0,.28)}}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;font-size:15px;line-height:1.75;-webkit-font-smoothing:antialiased}
.vh{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.wrap{max-width:780px;margin:0 auto;padding:40px 24px 72px}
.head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:16px;padding-bottom:24px;border-bottom:1px solid var(--rule);margin-bottom:24px}
.head__titles{min-width:0;display:flex;flex-direction:column;gap:4px}
.head__eyebrow{display:inline-flex;align-items:center;gap:8px;margin:0;color:var(--ink-2);font-size:13px;font-weight:500;line-height:1.4}
.head__title{margin:0;font-size:28px;font-weight:600;line-height:1.35;font-feature-settings:"palt";word-break:auto-phrase;text-wrap:balance}
.langs{display:flex;flex-wrap:wrap;gap:6px}
.langs a{display:inline-flex;align-items:center;min-height:36px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--ink-2);text-decoration:none;font-size:13px;font-weight:500}
.langs a:hover{color:var(--ink);border-color:var(--ink)}
.langs a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.langs a[aria-current="page"]{background:var(--accent);border-color:var(--accent);color:var(--btn-fg);font-weight:600}
.filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:20px}
.filters a{display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--ink-2);text-decoration:none;font-size:13px;font-weight:500;line-height:1.3}
.filters a:hover{color:var(--ink);border-color:var(--ink)}
.filters a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.filters a[data-active="true"]{background:var(--accent);border-color:var(--accent);color:var(--btn-fg);font-weight:600}
.filters a[data-active="true"]:hover{opacity:.88;color:var(--btn-fg);border-color:var(--accent)}
.filters__dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:none;border:1.75px solid var(--ink-2);background:transparent}
.filters a[data-active="true"] .filters__dot{border-color:var(--btn-fg);background:var(--btn-fg)}
.filters a.filters__reset{border-style:dashed;background:transparent;color:var(--ink-2)}
.filters a.filters__reset:hover{color:var(--ink);border-color:var(--ink)}
.list{display:flex;flex-direction:column;gap:16px;list-style:none;margin:0;padding:0}
.card{background:var(--surface);border-radius:12px;box-shadow:var(--ring),var(--shadow-sm);padding:24px}
.card__top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding-bottom:12px;border-bottom:1px solid var(--rule);margin-bottom:14px}
.card__ver-group{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.card__ver{margin:0;font-size:20px;font-weight:600;line-height:1.35;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.card__date{color:var(--ink-2);font-size:13px;font-variant-numeric:tabular-nums}
.tag{display:inline-flex;align-items:center;padding:2px 8px;border-radius:6px;background:var(--surface-2);box-shadow:inset 0 0 0 1px var(--rule);color:var(--ink-2);font-size:12px;font-weight:500;line-height:1.4}
.tag--accent{background:var(--accent);box-shadow:none;color:var(--btn-fg);font-weight:600}
.card__title{margin:0 0 8px;font-size:16px;font-weight:600;line-height:1.45;font-feature-settings:"palt";word-break:auto-phrase;overflow-wrap:anywhere}
.card__body{margin:0;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere;font-size:15px;line-height:1.75}
.card__meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:16px;padding-top:12px;border-top:1px solid var(--rule)}
.empty{background:var(--surface);border-radius:12px;box-shadow:var(--ring),var(--shadow-sm);padding:40px 24px;text-align:center;color:var(--ink-2)}
.empty__text{margin:0}
.empty__reset{display:inline-flex;align-items:center;justify-content:center;min-height:36px;margin-top:14px;padding:0 14px;border-radius:10px;border:1px solid var(--line);background:var(--surface-2);color:var(--ink);text-decoration:none;font-size:13px;font-weight:500}
.empty__reset:hover{border-color:var(--ink)}
.empty__reset:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.foot{margin-top:40px;padding-top:16px;border-top:1px solid var(--rule);text-align:center;color:var(--ink-3);font-size:12px}
@media (forced-colors:active){.filters__dot{forced-color-adjust:none;border-color:CanvasText;background:Canvas}.filters a[data-active="true"] .filters__dot{border-color:CanvasText;background:CanvasText}}
@media (max-width:640px){.wrap{padding:24px 16px 48px}.card{padding:18px 16px}.head__title{font-size:22px}.card__ver{font-size:18px}.langs a,.filters a,.empty__reset{min-height:44px}}`;

export function renderPublicChangelogHtml(
  data: Omit<PublicChangelogData, "etag">,
  options: { requestedLocale?: string; basePath: string; channel?: string; platform?: string; hiddenTypes?: readonly string[] },
): string {
  const { output, value, hiddenPublicUpdateTypes } = data;
  const activeLocale = resolvePublicPageLocale(value.locales, value.primaryLocale, options.requestedLocale);
  const showLocaleSwitcher = value.locales.length > 1;
  const isJa = activeLocale.toLowerCase().startsWith("ja");
  const pageHeading = isJa ? `${output.workName} 更新履歴` : `${output.workName} Changelog`;
  const emptyText = isJa ? "まだ公開されている更新履歴はありません。" : "No published updates yet.";
  const filteredEmptyText = isJa ? "選択中の種別に一致する更新履歴はありません。" : "No updates match the selected types.";
  const resetAllLabel = isJa ? "すべて表示" : "Show all";

  const makerHiddenSet = new Set(hiddenPublicUpdateTypes);
  const visibleUpdateTypes = value.updateTypes.filter((type) => !makerHiddenSet.has(type));
  const visibleTypeSet = new Set(visibleUpdateTypes);
  const viewerHidden = (options.hiddenTypes ?? []).filter((type) => visibleTypeSet.has(type));
  const viewerHiddenSet = new Set(viewerHidden);

  const publicEntries = makerHiddenSet.size === 0
    ? value.entries
    : value.entries.filter((entry) => !entry.updateType || !makerHiddenSet.has(entry.updateType));
  const filteredEntries = viewerHiddenSet.size === 0
    ? publicEntries
    : publicEntries.filter((entry) => !entry.updateType || !viewerHiddenSet.has(entry.updateType));

  const buildPageHref = (locale: string, nextHidden: readonly string[]): string => {
    const params = new URLSearchParams();
    if (locale !== value.primaryLocale) params.set("lang", locale);
    if (options.channel) params.set("channel", options.channel);
    if (options.platform) params.set("platform", options.platform);
    const nextHiddenSet = new Set(nextHidden);
    for (const type of visibleUpdateTypes) {
      if (nextHiddenSet.has(type)) params.append("hide", type);
    }
    const qs = params.toString();
    return qs ? `${options.basePath}?${qs}` : options.basePath;
  };

  const langNav = showLocaleSwitcher
    ? `<nav class="langs" aria-label="${isJa ? "言語切替" : "Language"}">${value.locales
        .map((locale) => {
          const label = escapeHtml(localeDisplayName(locale, activeLocale));
          const current = locale === activeLocale ? ' aria-current="page"' : "";
          return `<a href="${escapeHtml(buildPageHref(locale, viewerHidden))}" hreflang="${escapeHtml(locale)}"${current}>${label}</a>`;
        })
        .join("")}</nav>`
    : "";

  const filterNav = visibleUpdateTypes.length >= 2
    ? `<nav class="filters" aria-label="${isJa ? "更新種別の絞り込み" : "Filter by type"}">${visibleUpdateTypes
        .map((type) => {
          const active = !viewerHiddenSet.has(type);
          const nextHidden = active
            ? [...viewerHidden, type]
            : viewerHidden.filter((item) => item !== type);
          const title = isJa
            ? `${type}：${active ? "表示中（押すと非表示）" : "非表示（押すと表示）"}`
            : `${type}: ${active ? "shown (click to hide)" : "hidden (click to show)"}`;
          const srState = isJa
            ? (active ? "（表示中・押すと非表示）" : "（非表示・押すと表示）")
            : (active ? " (shown, click to hide)" : " (hidden, click to show)");
          const activeAttr = active ? ' data-active="true"' : "";
          return `<a href="${escapeHtml(buildPageHref(activeLocale, nextHidden))}"${activeAttr} title="${escapeHtml(title)}"><span class="filters__dot" aria-hidden="true"></span>${escapeHtml(type)}<span class="vh">${escapeHtml(srState)}</span></a>`;
        })
        .join("")}${viewerHiddenSet.size > 0
        ? `<a class="filters__reset" href="${escapeHtml(buildPageHref(activeLocale, []))}" title="${escapeHtml(resetAllLabel)}">${escapeHtml(isJa ? "すべて" : "All")}</a>`
        : ""}</nav>`
    : "";

  const entriesHtml = filteredEntries.length === 0
    ? (viewerHiddenSet.size > 0 && publicEntries.length > 0
        ? `<div class="empty"><p class="empty__text">${escapeHtml(filteredEmptyText)}</p><a class="empty__reset" href="${escapeHtml(buildPageHref(activeLocale, []))}">${escapeHtml(resetAllLabel)}</a></div>`
        : `<div class="empty"><p class="empty__text">${escapeHtml(emptyText)}</p></div>`)
    : `<ol class="list">${filteredEntries
        .map((entry) => {
          const loc = pickEntryLocalization(entry.localizations, activeLocale, value.primaryLocale);
          const dateLabel = escapeHtml(formatPublicDate(entry.publishedAt, activeLocale));
          const typeTag = entry.updateType
            ? `<span class="tag tag--accent">${escapeHtml(entry.updateType)}</span>`
            : "";
          const titleHtml = loc.title
            ? `<h3 class="card__title" lang="${escapeHtml(loc.locale)}">${escapeHtml(loc.title)}</h3>`
            : "";
          const platformsHtml = entry.platforms && entry.platforms.length > 0
            ? `<div class="card__meta">${entry.platforms
                .map((p) => {
                  let label: string = p;
                  try { label = optionLabel(CHANGELOG_PLATFORMS, p); } catch {}
                  return `<span class="tag">${escapeHtml(label)}</span>`;
                })
                .join("")}</div>`
            : "";
          return `<li class="card"><article><div class="card__top"><div class="card__ver-group"><h2 class="card__ver">${escapeHtml(entry.version)}</h2>${typeTag}</div><time class="card__date" datetime="${escapeHtml(entry.publishedAt)}">${dateLabel}</time></div>${titleHtml}<p class="card__body" lang="${escapeHtml(loc.locale)}">${escapeHtml(loc.content)}</p>${platformsHtml}</article></li>`;
        })
        .join("")}</ol>`;

  return `<!doctype html>
<html lang="${escapeHtml(activeLocale)}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(pageHeading)}</title>
<style>${BASE_CSS}</style>
</head>
<body>
<div class="wrap">
<header class="head">
<div class="head__titles">
<p class="head__eyebrow">${escapeHtml(output.circleName)}</p>
<h1 class="head__title">${escapeHtml(pageHeading)}</h1>
</div>
${langNav}
</header>
${filterNav}
<main>
${entriesHtml}
</main>
<footer class="foot">logset by arito</footer>
</div>
</body>
</html>`;
}

export function renderPublicNotFoundHtml(): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>更新履歴が見つかりません</title>
<style>${BASE_CSS}</style>
</head>
<body>
<div class="wrap">
<main class="empty">
<h1 class="head__title" style="margin-bottom:8px">更新履歴が見つかりません</h1>
<p>URL を確認するか、制作者の案内ページからもう一度開いてください。</p>
</main>
</div>
</body>
</html>`;
}
