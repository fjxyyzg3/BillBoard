"use client";

import { Eye, EyeOff } from "lucide-react";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { getMessages, type Locale } from "@/lib/i18n";
import {
  AMOUNT_VISIBILITY_COOKIE,
  MASKED_AMOUNT_TEXT,
  serializeAmountVisibilityCookie,
} from "@/lib/privacy/amount-visibility";

type AmountVisibilityContextValue = {
  hidden: boolean;
  toggle: () => void;
  mask: (formatted: string) => string;
};

const defaultContextValue: AmountVisibilityContextValue = {
  hidden: false,
  toggle: () => undefined,
  mask: (formatted) => formatted,
};

const AmountVisibilityContext = createContext<AmountVisibilityContextValue>(defaultContextValue);

function writeVisibilityCookie(scope: string, hidden: boolean) {
  if (typeof document === "undefined") return;
  const secure = typeof window !== "undefined" && window.location.protocol === "https:" ? "; Secure" : "";
  const encoded = serializeAmountVisibilityCookie(scope, hidden);
  document.cookie = `${AMOUNT_VISIBILITY_COOKIE}=${encoded}; Path=/; Max-Age=2592000; SameSite=Lax${secure}`;
}

export function AmountVisibilityProvider({
  scope,
  initialHidden = false,
  children,
}: {
  scope?: string;
  initialHidden?: boolean;
  children: ReactNode;
}) {
  const [hidden, setHidden] = useState(initialHidden);

  const toggle = useCallback(() => {
    setHidden((previous) => {
      const next = !previous;
      if (scope) {
        writeVisibilityCookie(scope, next);
      }
      return next;
    });
  }, [scope]);

  const mask = useCallback(
    (formatted: string) => (hidden ? MASKED_AMOUNT_TEXT : formatted),
    [hidden],
  );

  return (
    <AmountVisibilityContext.Provider value={{ hidden, toggle, mask }}>
      {children}
    </AmountVisibilityContext.Provider>
  );
}

export function useAmountVisibility() {
  return useContext(AmountVisibilityContext);
}

export function AmountVisibilityToggle({
  locale,
  testId = "amount-visibility-toggle",
}: {
  locale: Locale;
  testId?: string;
}) {
  const { hidden, toggle } = useAmountVisibility();
  const ui = getMessages(locale).ui;
  const label = hidden ? ui.showAmounts : ui.hideAmounts;

  return (
    <button
      aria-pressed={hidden}
      className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--bb-ink)] transition hover:bg-[var(--bb-accent-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ios-blue)]"
      data-testid={testId}
      onClick={toggle}
      title={label}
      type="button"
    >
      <span className="sr-only">{label}</span>
      {hidden ? (
        <EyeOff aria-hidden="true" className="h-5 w-5" strokeWidth={1.6} />
      ) : (
        <Eye aria-hidden="true" className="h-5 w-5" strokeWidth={1.6} />
      )}
    </button>
  );
}
