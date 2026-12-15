import { THEMES as BRAND_THEMES, type Theme } from "@service-arito/brand";
export type { Theme } from "@service-arito/brand";

const themeOrder = { system: 0, light: 1, dark: 2 } satisfies Record<Theme, number>;
export const THEMES: readonly Theme[] = [...BRAND_THEMES].sort((left, right) => themeOrder[left] - themeOrder[right]);

export { THEME_COLORS } from "@service-arito/brand";

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}
