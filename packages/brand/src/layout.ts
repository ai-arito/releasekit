/** Dimensions shared by the shell, overlays and service layouts. */
export const LAYOUT = {
  sidebar: 244,
  sidebarCollapsed: 60,
  rail: 72,
  mobileBreakpoint: 820,
  contentMax: 1440,
  contentNarrow: 960,
  contextBar: 48,
  mobileHeader: 56,
} as const;
export const MOBILE_SHELL_QUERY = `(max-width: ${LAYOUT.mobileBreakpoint}px)`;
export const THEME_COLORS = { dark: "#1b1b1b", light: "#f1f1f1" } as const;
