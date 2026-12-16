import { TransactionType } from "@prisma/client";
import { formatFen } from "@/lib/money";
import type { DefaultCategoryIds } from "@/lib/transactions/category-preferences";
import { getCurrentShanghaiDateTimeLocal } from "@/lib/transactions/datetime";

export type TransactionCopySeed = {
  sourceTransactionId: string;
  type: "income" | "expense";
  amount: string;
  categoryId: string;
  actorMemberId: string;
  note: string;
  occurredAt: string;
};

const MAX_COPY_ID_LENGTH = 128;

export function normalizeCopyFromParam(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_COPY_ID_LENGTH) {
    return undefined;
  }
  return trimmed;
}

export function buildTransactionCopySeed(input: {
  source: {
    id: string;
    type: TransactionType;
    amountFen: number;
    categoryId: string;
    actorMemberId: string;
    note: string | null;
  };
  categories: Array<{ id: string; type: "income" | "expense" }>;
  defaultCategoryIds: DefaultCategoryIds;
  activeMemberIds: string[];
  currentMemberId: string;
  now?: Date;
}): TransactionCopySeed {
  const type = input.source.type === TransactionType.INCOME ? "income" : "expense";
  const categoryValid = input.categories.some(
    (category) => category.id === input.source.categoryId && category.type === type,
  );
  const memberValid = input.activeMemberIds.includes(input.source.actorMemberId);

  return {
    sourceTransactionId: input.source.id,
    type,
    amount: formatFen(input.source.amountFen),
    categoryId: categoryValid ? input.source.categoryId : input.defaultCategoryIds[type],
    actorMemberId: memberValid ? input.source.actorMemberId : input.currentMemberId,
    note: input.source.note ?? "",
    occurredAt: getCurrentShanghaiDateTimeLocal(input.now),
  };
}

export function buildCopyRecordHref(input: {
  recordId: string;
  sourceLedgerId: string;
  sourceLedgerArchived: boolean;
  fallbackEntryLedgerId: string;
  viewLedgerId?: string;
}): string {
  const params = new URLSearchParams();
  params.set("ledger", input.viewLedgerId ?? "all");
  params.set(
    "entryLedger",
    input.sourceLedgerArchived ? input.fallbackEntryLedgerId : input.sourceLedgerId,
  );
  params.set("copyFrom", input.recordId);
  return `/add?${params.toString()}`;
}
