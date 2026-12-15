import { THEME_COLORS, type Theme } from "../../shared/theme";

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    if (theme === "system") window.localStorage.removeItem("arito:theme");
    else window.localStorage.setItem("arito:theme", theme);
  } catch {
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLORS[theme === "system" ? scheme : theme];
  }
}
