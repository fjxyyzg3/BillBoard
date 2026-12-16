"use client";

import { useAmountVisibility } from "@/components/amount-visibility-provider";
import { formatLocaleNumber, getMessages, type Locale } from "@/lib/i18n";
import { formatFen } from "@/lib/money";
import { MASKED_AMOUNT_TEXT } from "@/lib/privacy/amount-visibility";
import type { RecordListSummary, RecordTypeFilter } from "@/lib/records/filter";

type RecordsSummaryBarProps = {
  summary: RecordListSummary;
  typeFilter?: RecordTypeFilter;
  locale: Locale;
};

function formatSignedYuan(fen: number) {
  const prefix = fen > 0 ? "+" : fen < 0 ? "-" : "";
  return `${prefix}¥${formatFen(Math.abs(fen))}`;
}

export function RecordsSummaryBar({ summary, typeFilter, locale }: RecordsSummaryBarProps) {
  const { hidden } = useAmountVisibility();
  const labels = getMessages(locale).records.summary;
  const countLabel = formatLocaleNumber(summary.totalCount, locale);
  const countText = labels.count(countLabel, summary.totalCount);

  if (typeFilter === "expense" || typeFilter === "income") {
    const isIncome = typeFilter === "income";
    const totalFen = isIncome ? summary.incomeFen : summary.expenseFen;
    return (
      <section
        aria-label={labels.label}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl border border-[var(--bb-warm-line)] bg-[var(--bb-surface)] px-4 py-3"
        data-testid="records-summary-bar"
      >
        <p className="text-xs font-medium text-[var(--bb-muted)]" data-testid="records-summary-count">
          {countText}
        </p>
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-xs text-[var(--bb-muted)]">
            {isIncome ? labels.income : labels.expense}
          </span>
          <span
            className={`ios-amount text-base font-semibold tabular-nums ${!hidden && isIncome ? "text-[var(--bb-income)]" : "text-[var(--bb-ink)]"}`}
            data-testid={isIncome ? "records-summary-income" : "records-summary-expense"}
          >
            {hidden ? MASKED_AMOUNT_TEXT : `¥${formatFen(totalFen)}`}
          </span>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label={labels.label}
      className="space-y-2 rounded-2xl border border-[var(--bb-warm-line)] bg-[var(--bb-surface)] px-4 py-3"
      data-testid="records-summary-bar"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--bb-muted)]">{labels.label}</span>
        <span className="text-xs font-medium text-[var(--bb-muted)]" data-testid="records-summary-count">
          {countText}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-3">
        <div className="min-w-0">
          <dt className="text-xs text-[var(--bb-muted)]">{labels.expense}</dt>
          <dd
            className="ios-amount mt-0.5 break-all text-sm font-semibold tabular-nums text-[var(--bb-ink)] sm:text-base"
            data-testid="records-summary-expense"
          >
            {hidden ? MASKED_AMOUNT_TEXT : `¥${formatFen(summary.expenseFen)}`}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-[var(--bb-muted)]">{labels.income}</dt>
          <dd
            className={`ios-amount mt-0.5 break-all text-sm font-semibold tabular-nums sm:text-base ${hidden ? "text-[var(--bb-ink)]" : "text-[var(--bb-income)]"}`}
            data-testid="records-summary-income"
          >
            {hidden ? MASKED_AMOUNT_TEXT : `¥${formatFen(summary.incomeFen)}`}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-[var(--bb-muted)]">{labels.net}</dt>
          <dd
            className={`ios-amount mt-0.5 break-all text-sm font-semibold tabular-nums sm:text-base ${!hidden && summary.netFen < 0 ? "text-[var(--bb-danger)]" : "text-[var(--bb-ink)]"}`}
            data-testid="records-summary-net"
          >
            {hidden ? MASKED_AMOUNT_TEXT : formatSignedYuan(summary.netFen)}
          </dd>
        </div>
      </dl>
    </section>
  );
}
