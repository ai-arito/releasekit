import { THEME_COLORS, type Theme } from "@service-arito/brand";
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
    document.cookie = `banner_theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
  }
}
export function initializeTheme(): void {
  const theme = document.documentElement.dataset.theme;
  applyTheme(
    theme === "dark" || theme === "light" || theme === "system"
      ? theme
      : "system",
  );
}
