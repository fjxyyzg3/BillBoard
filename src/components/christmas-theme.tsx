"use client";

import { Snowflake } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { CHRISTMAS_THEME, THEME_COOKIE } from "@/lib/theme";
import styles from "./processing-preferences-form.module.css";

const ChristmasContext = createContext<{ enabled: boolean; change: (enabled: boolean) => void }>({
  enabled: false,
  change: () => undefined,
});

export function ChristmasTheme({ children, initialEnabled }: { children: ReactNode; initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);

  function change(next: boolean) {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${THEME_COOKIE}=${next ? CHRISTMAS_THEME : ""}; Path=/; Max-Age=${next ? 31536000 : 0}; SameSite=Lax${secure}`;
    setEnabled(next);
  }

  return (
    <ChristmasContext.Provider value={{ enabled, change }}>
      <div className={enabled ? "bb-christmas" : "contents"}>{children}</div>
    </ChristmasContext.Provider>
  );
}

export function ChristmasSwitch({ label }: { label: string }) {
  const { enabled, change } = useContext(ChristmasContext);
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px] text-[var(--bb-ink)]">
      <Snowflake aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--bb-accent)]" strokeWidth={1.7} />
      <span className="flex-1">{label}</span>
      <input checked={enabled} className={styles.choice} onChange={(event) => change(event.currentTarget.checked)} role="switch" type="checkbox" />
    </label>
  );
}
