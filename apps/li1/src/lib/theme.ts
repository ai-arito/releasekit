import { THEME_COLORS, type Theme } from "@service-arito/brand";

const THEME_COOKIE = "__Host-li1_theme";

export function applyTheme(theme: Theme, persist = false): void {
  document.documentElement.dataset.theme = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLORS[theme === "system" ? scheme : theme];
  }
  if (persist) {
    try {
      if (theme === "system") window.localStorage.removeItem("arito:theme");
      else window.localStorage.setItem("arito:theme", theme);
    } catch {
    }
    document.cookie = `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
  }
}

export function storedTheme(): Theme {
  const value = document.cookie.split("; ").find(cookie => cookie.startsWith(`${THEME_COOKIE}=`))?.slice(THEME_COOKIE.length + 1);
  if (value === "light" || value === "dark" || value === "system") return value;
  try {
    const stored = window.localStorage.getItem("arito:theme");
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
  }
  return "system";
}
