import { THEME_COLORS, type Theme } from "@service-arito/brand";

const themeCookie = "__Host-logset_theme";

export function readTheme(): Theme {
  const value = document.cookie.split("; ").find(cookie => cookie.startsWith(`${themeCookie}=`))?.slice(themeCookie.length + 1);
  if (value === "light" || value === "dark" || value === "system") return value;
  try {
    const stored = window.localStorage.getItem("arito:theme");
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
  }
  return "system";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLORS[theme === "system" ? scheme : theme];
  }
}

export function persistTheme(theme: Theme): void {
  try {
    if (theme === "system") window.localStorage.removeItem("arito:theme");
    else window.localStorage.setItem("arito:theme", theme);
  } catch {
  }
  document.cookie = `${themeCookie}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
}
