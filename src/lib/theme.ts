export const THEME_COOKIE = "billboard-theme";
export const THEMES = ["default", "christmas", "pine", "holly", "frost"] as const;
export type Theme = (typeof THEMES)[number];

export function parseTheme(value: string | undefined): Theme {
  return THEMES.find((theme) => theme === value) ?? "default";
}

export function isWinterTheme(theme: Theme): boolean {
  return theme === "pine" || theme === "holly" || theme === "frost";
}
