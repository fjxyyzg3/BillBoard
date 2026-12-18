"use client";

import Link from "next/link";
import { useAmountVisibility } from "@/components/amount-visibility-provider";
import { useTheme } from "@/components/christmas-theme";
import { MASKED_AMOUNT_TEXT } from "@/lib/privacy/amount-visibility";
import { isWinterTheme } from "@/lib/theme";

type SummaryCardProps = {
  featured?: boolean;
  fullWidth?: boolean;
  href: string;
  title: string;
  tone: "income" | "expense" | "neutral" | "deficit";
  value: string;
  viewLabel: string;
};

const toneClasses = {
  expense: "text-[var(--bb-ink)]",
  income: "text-[var(--bb-income)]",
  neutral: "text-[var(--bb-ink)]",
  deficit: "text-[var(--bb-danger)]",
} as const;

export function SummaryCard({
  featured = false,
  fullWidth = false,
  href,
  title,
  tone,
  value,
  viewLabel,
}: SummaryCardProps) {
  const { hidden } = useAmountVisibility();
  const winter = isWinterTheme(useTheme());
  const displayValue = hidden ? MASKED_AMOUNT_TEXT : winter ? value.replace(/\B(?=(\d{3})+\.)/g, ",") : value;
  const decimal = winter && featured && !hidden ? displayValue.lastIndexOf(".") : -1;
  const effectiveTone = hidden ? "neutral" : tone;
  const border = featured
    ? "border-b border-[var(--bb-warm-line)]"
    : tone === "income"
      ? fullWidth ? "border-b border-[var(--bb-warm-line)] sm:border-b-0 sm:border-r" : "border-r border-[var(--bb-warm-line)]"
      : "";
  let fontSize;
  if (featured) {
    fontSize = winter
      ? `clamp(1rem, calc((100cqw - 3rem) / ${Math.max(7, displayValue.length * 0.65 + 1.75)}), 2.75rem)`
      : `clamp(1.375rem, calc((100vw - 3rem) / ${Math.max(9, displayValue.length * 0.65 + 2)}), 2.125rem)`;
  } else if (!fullWidth) {
    fontSize = winter
      ? `clamp(0.75rem, calc((50cqw - 2 * var(--summary-pad)) / ${displayValue.length * 0.6 + 1.2}), 1.25rem)`
      : `clamp(0.875rem, calc((100vw - 6rem) / ${Math.max(14, displayValue.length + 4)}), 1.125rem)`;
  }

  return (
    <Link
      className={`${border} bb-summary-card bb-tap relative block min-w-0 p-4 hover:bg-[var(--bb-warm-surface)] ${featured ? "bb-summary-featured col-span-2" : fullWidth ? "col-span-2 sm:col-span-1" : ""}`}
      data-summary={tone === "income" ? "income" : featured ? "expense" : "balance"}
      data-long-amount={featured && displayValue.length > 7 ? "" : undefined}
      data-testid="summary-card"
      href={href}
    >
      <div className="relative z-10 min-w-0">
        <div className="min-w-0 space-y-2">
          <p className={`bb-summary-title ${featured ? "pr-24 " : ""}text-xs text-[var(--bb-muted)]`}>{title}</p>
          <p
            className={`ios-amount bb-summary-value ${featured ? "bb-summary-value--featured" : ""} ${toneClasses[effectiveTone]}`}
            style={{ fontSize }}
          >
            {hidden ? null : <span className="mr-1 text-[0.7em]">¥</span>}
            {decimal < 0 ? displayValue : <>{displayValue.slice(0, decimal)}<span className="text-[0.72em]">{displayValue.slice(decimal)}</span></>}
          </p>
        </div>
        <span className="sr-only">{viewLabel}</span>
      </div>
      {winter && featured ? <span aria-hidden="true" className="bb-summary-rule" /> : null}
    </Link>
  );
}
