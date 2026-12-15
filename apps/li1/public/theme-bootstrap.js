(() => {
  const root = document.documentElement;
  const isTheme = (value) => value === "dark" || value === "light" || value === "system";
  let theme = root.dataset.themeSource === "server" && isTheme(root.dataset.theme) ? root.dataset.theme : null;
  if (!theme) {
    const cookie = document.cookie
      .split("; ")
      .find((entry) => entry.startsWith("__Host-li1_theme="))
      ?.slice("__Host-li1_theme=".length);
    if (isTheme(cookie)) theme = cookie;
  }
  if (!theme) {
    try {
      const stored = window.localStorage.getItem("arito:theme");
      if (isTheme(stored)) theme = stored;
    } catch {
    }
  }
  if (!theme) theme = "system";
  root.dataset.theme = theme;
  const colors = { dark: "#121212", light: "#f0f0f0" };
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = colors[theme === "system" ? scheme : theme];
  }
})();
