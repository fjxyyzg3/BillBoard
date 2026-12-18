"use client";

import { ChevronDown } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { Messages } from "@/lib/i18n";
import { isWinterTheme, parseTheme, THEME_COOKIE, THEMES, type Theme } from "@/lib/theme";
import styles from "./theme-picker.module.css";

const ThemeContext = createContext<{ theme: Theme; change: (theme: Theme) => void }>({
  theme: "default",
  change: () => undefined,
});

export function useTheme() {
  return useContext(ThemeContext).theme;
}

export function ThemeProvider({ children, initialTheme }: { children: ReactNode; initialTheme: Theme }) {
  const [theme, setTheme] = useState(initialTheme);
  const winter = isWinterTheme(theme);

  function change(next: Theme) {
    const value = next === "default" ? "" : next;
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${THEME_COOKIE}=${value}; Path=/; Max-Age=${value ? 31536000 : 0}; SameSite=Lax${secure}`;
    setTheme(next);
  }

  return (
    <ThemeContext.Provider value={{ theme, change }}>
      <div className={winter ? "bb-winter" : theme === "christmas" ? "bb-christmas" : "contents"} data-theme={winter ? theme : undefined}>
        {children}
      </div>
    </ThemeContext.Provider>
  );
}

export function ThemePicker({ labels }: { labels: Messages["ui"]["theme"] }) {
  const { theme, change } = useContext(ThemeContext);

  return (
    <label className={`${styles.picker} relative flex items-center text-[var(--bb-ink)]`}>
      <span aria-hidden="true" className={styles.swatch} data-palette={theme} />
      <span className="pointer-events-none absolute left-8 top-1 text-xs text-[var(--bb-muted)]">{labels.label}</span>
      <select
        aria-label={labels.label}
        className={`ios-select__native ${styles.select} min-h-11 rounded-lg pb-1 pl-8 pr-5 pt-5 text-base leading-5 md:text-sm`}
        onChange={(event) => change(parseTheme(event.currentTarget.value))}
        value={theme}
      >
        {THEMES.map((value) => (
          <option data-palette={value} key={value} value={value}>{labels[value]}</option>
        ))}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-0 text-[var(--bb-muted)]" size={16} />
    </label>
  );
}
