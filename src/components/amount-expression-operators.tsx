"use client";

import { useEffect, useRef, type RefObject } from "react";
import { getMessages, type Locale } from "@/lib/i18n";

export const AMOUNT_EXPRESSION_OPERATORS = [
  { key: "plus", symbol: "+", value: "+" },
  { key: "minus", symbol: "−", value: "-" },
  { key: "multiply", symbol: "×", value: "×" },
  { key: "divide", symbol: "÷", value: "÷" },
  { key: "openParen", symbol: "(", value: "(" },
  { key: "closeParen", symbol: ")", value: ")" },
] as const;

export type AmountExpressionOperatorKey =
  (typeof AMOUNT_EXPRESSION_OPERATORS)[number]["key"];

export function insertAmountExpressionToken(
  currentValue: string,
  token: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): { value: string; caret: number } {
  const rawStart =
    typeof selectionStart === "number" && Number.isFinite(selectionStart)
      ? selectionStart
      : currentValue.length;
  const rawEnd =
    typeof selectionEnd === "number" && Number.isFinite(selectionEnd)
      ? selectionEnd
      : rawStart;
  const start = Math.max(0, Math.min(rawStart, currentValue.length));
  const end = Math.max(start, Math.min(rawEnd, currentValue.length));

  return {
    value: `${currentValue.slice(0, start)}${token}${currentValue.slice(end)}`,
    caret: start + token.length,
  };
}

type AmountExpressionOperatorsProps = {
  disabled?: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  locale: Locale;
  onChange: (nextValue: string) => void;
  value: string;
};

type CapturedSelection = {
  end: number | null;
  start: number | null;
  value: string;
};

export function AmountExpressionOperators({
  disabled = false,
  inputRef,
  locale,
  onChange,
  value,
}: AmountExpressionOperatorsProps) {
  const pendingCaretRef = useRef<number | null>(null);
  const capturedSelectionRef = useRef<CapturedSelection | null>(null);
  const ui = getMessages(locale).ui;

  useEffect(() => {
    if (pendingCaretRef.current === null) {
      return;
    }

    const caret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const input = inputRef.current;

    if (!input) {
      return;
    }

    try {
      input.setSelectionRange(caret, caret);
    } catch {
      // Ignore detached or non-selectable inputs.
    }
  }, [inputRef, value]);

  function captureFocusedSelection() {
    const input = inputRef.current;

    if (typeof document !== "undefined" && input !== null && document.activeElement === input) {
      capturedSelectionRef.current = {
        end: input.selectionEnd,
        start: input.selectionStart,
        value,
      };
      return;
    }

    capturedSelectionRef.current = null;
  }

  function handleInsert(token: string) {
    if (disabled) {
      return;
    }

    const input = inputRef.current;
    const isInputFocused =
      typeof document !== "undefined" && input !== null && document.activeElement === input;
    const captured =
      capturedSelectionRef.current && capturedSelectionRef.current.value === value
        ? capturedSelectionRef.current
        : null;
    capturedSelectionRef.current = null;

    const selectionStart = isInputFocused
      ? input.selectionStart
      : (captured?.start ?? value.length);
    const selectionEnd = isInputFocused
      ? input.selectionEnd
      : (captured?.end ?? value.length);
    const next = insertAmountExpressionToken(value, token, selectionStart, selectionEnd);

    pendingCaretRef.current = next.caret;
    input?.focus({ preventScroll: true });
    onChange(next.value);
  }

  return (
    <div
      aria-label={ui.amountExpressionOperators}
      className="grid grid-cols-6 gap-1.5"
      role="group"
    >
      {AMOUNT_EXPRESSION_OPERATORS.map((operator) => (
        <button
          aria-label={ui.amountOperatorLabels[operator.key]}
          className="flex min-h-11 select-none touch-manipulation items-center justify-center rounded-xl border border-[var(--bb-warm-line)] bg-[var(--bb-warm-surface)]/55 text-lg font-medium text-[var(--bb-ink)] transition-colors hover:bg-[var(--bb-warm-surface)] active:scale-[0.97] active:border-[var(--bb-accent)]/45 active:bg-[var(--bb-accent-soft)] active:text-[var(--bb-accent-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bb-primary)] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 motion-reduce:active:scale-100"
          disabled={disabled}
          key={operator.key}
          onClick={() => handleInsert(operator.value)}
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={captureFocusedSelection}
          type="button"
        >
          <span aria-hidden="true">{operator.symbol}</span>
        </button>
      ))}
    </div>
  );
}
