import Link from "next/link";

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
  const border = featured
    ? "border-b border-[var(--bb-warm-line)]"
    : tone === "income"
      ? fullWidth ? "border-b border-[var(--bb-warm-line)] sm:border-b-0 sm:border-r" : "border-r border-[var(--bb-warm-line)]"
      : "";
  const fontSize = featured
    ? `clamp(1.375rem, calc((100vw - 3rem) / ${Math.max(9, value.length * 0.65 + 2)}), 2.125rem)`
    : fullWidth ? undefined : `clamp(0.875rem, calc((100vw - 6rem) / ${Math.max(14, value.length + 4)}), 1.125rem)`;

  return (
    <Link
      className={`${border} bb-tap relative block min-w-0 p-4 hover:bg-[var(--bb-warm-surface)] ${featured ? "col-span-2" : fullWidth ? "col-span-2 sm:col-span-1" : ""}`}
      data-testid="summary-card"
      href={href}
    >
      <div className="relative z-10 min-w-0">
        <div className="min-w-0 space-y-2">
          <p className={`${featured ? "pr-24 " : ""}text-xs text-[var(--bb-muted)]`}>{title}</p>
          <p
            className={`ios-amount bb-summary-value ${featured ? "bb-summary-value--featured" : ""} ${toneClasses[tone]}`}
            style={{ fontSize }}
          >
            <span className="mr-1 text-[0.7em]">¥</span>
            {value}
          </p>
        </div>
        <span className="sr-only">{viewLabel}</span>
      </div>
    </Link>
  );
}
