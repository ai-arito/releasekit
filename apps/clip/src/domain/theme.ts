import { useEffect } from "react";
import { THEME_COLORS, type Theme } from "@service-arito/brand";

const THEME_COOKIE = "clip_theme";

function isTheme(value: string | null | undefined): value is Theme {
  return value === "light" || value === "dark" || value === "system";
}

export function storedTheme(): Theme {
  const cookie = document.cookie
    .split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${THEME_COOKIE}=`))
    ?.slice(THEME_COOKIE.length + 1);
  if (isTheme(cookie)) return cookie;
  try {
    const stored = window.localStorage.getItem("arito:theme");
    if (isTheme(stored)) return stored;
  } catch {
  }
  return "system";
}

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

export function useTheme(theme: Theme | null) {
  useEffect(() => {
    if (theme) applyTheme(theme, true);
    else applyTheme(storedTheme());
  }, [theme]);
}
