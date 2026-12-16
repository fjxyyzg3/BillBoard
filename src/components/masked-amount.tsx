"use client";

import type { ReactNode } from "react";
import { useAmountVisibility } from "@/components/amount-visibility-provider";
import { formatLocaleNumber, getMessages, type Locale } from "@/lib/i18n";
import { formatFen } from "@/lib/money";
import { MASKED_AMOUNT_TEXT } from "@/lib/privacy/amount-visibility";

type MaskedAmountProps = {
  children: ReactNode;
  className?: string;
  hiddenClassName?: string;
  "data-testid"?: string;
};

export function MaskedAmount({
  children,
  className,
  hiddenClassName,
  "data-testid": testId,
}: MaskedAmountProps) {
  const { hidden } = useAmountVisibility();
  return (
    <span className={hidden && hiddenClassName ? hiddenClassName : className} data-testid={testId}>
      {hidden ? MASKED_AMOUNT_TEXT : children}
    </span>
  );
}

export function CategorySummaryText({
  type,
  totalFen,
  transactionCount,
  locale,
}: {
  type: "income" | "expense";
  totalFen: number;
  transactionCount: number;
  locale: Locale;
}) {
  const { hidden } = useAmountVisibility();
  const labels = getMessages(locale).home.categories;
  const amountLabel = hidden ? MASKED_AMOUNT_TEXT : formatFen(totalFen);
  const countLabel = formatLocaleNumber(transactionCount, locale);
  return (
    <>
      {type === "income"
        ? labels.totalIncome(amountLabel, countLabel, transactionCount)
        : labels.totalExpense(amountLabel, countLabel, transactionCount)}
    </>
  );
}
