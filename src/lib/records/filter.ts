import { Prisma, TransactionType } from "@prisma/client";
import { getCategoryDisplayName, type Locale } from "@/lib/i18n";
import type { RecordAmountFilter } from "@/lib/records/amount-filter";

export type RecordTypeFilter = "income" | "expense";

export type RecordListSummary = {
  totalCount: number;
  expenseCount: number;
  incomeCount: number;
  expenseFen: number;
  incomeFen: number;
  netFen: number;
};

export const MAX_RECORD_SEARCH_LENGTH = 200;

const transactionTypeMap = {
  income: TransactionType.INCOME,
  expense: TransactionType.EXPENSE,
} as const;

export function toPrismaTransactionType(type: RecordTypeFilter): TransactionType {
  return transactionTypeMap[type];
}

export function normalizeRecordSearch(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length > MAX_RECORD_SEARCH_LENGTH) {
    throw new Error("SEARCH_TOO_LONG");
  }
  return normalized;
}

export function resolveSearchCategoryIds(
  categories: Array<{ id: string; name: string }>,
  search: string | undefined,
  locale: Locale,
): string[] | undefined {
  const normalized = search?.trim();
  if (!normalized) {
    return undefined;
  }
  const needle = normalized.toLocaleLowerCase(locale);
  return categories
    .filter((category) =>
      getCategoryDisplayName(category.name, locale).toLocaleLowerCase(locale).includes(needle),
    )
    .map((category) => category.id);
}

export type BuildRecordFilterWhereInput = {
  householdId: string;
  ledgerId?: string;
  memberIds: string[];
  rangeBounds: {
    from: Date;
    to: Date;
  };
  recordId?: string;
  type?: RecordTypeFilter;
  categoryId?: string;
  amountFilter?: RecordAmountFilter;
  search?: string;
  searchCategoryIds?: string[];
};

export function buildRecordFilterWhere({
  householdId,
  ledgerId,
  memberIds,
  rangeBounds,
  recordId,
  type,
  categoryId,
  amountFilter,
  search,
  searchCategoryIds,
}: BuildRecordFilterWhereInput): Prisma.TransactionWhereInput {
  const normalizedSearch = search?.trim() || undefined;
  const searchWhere: Prisma.TransactionWhereInput = normalizedSearch
    ? {
        OR: [
          { note: { contains: normalizedSearch, mode: "insensitive" } },
          {
            actorMember: {
              memberName: { contains: normalizedSearch, mode: "insensitive" },
            },
          },
          ...(searchCategoryIds && searchCategoryIds.length > 0
            ? [{ categoryId: { in: searchCategoryIds } }]
            : []),
        ],
      }
    : {};

  return {
    householdId,
    ...(ledgerId ? { ledgerId } : {}),
    deletedAt: null,
    occurredAt: { gte: rangeBounds.from, lte: rangeBounds.to },
    actorMemberId: { in: memberIds },
    ...(recordId ? { id: recordId } : {}),
    ...(type ? { type: transactionTypeMap[type] } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(amountFilter
      ? {
          amountFen:
            amountFilter.mode === "exact"
              ? amountFilter.valueFen
              : {
                  ...(amountFilter.minFen !== undefined ? { gte: amountFilter.minFen } : {}),
                  ...(amountFilter.maxFen !== undefined ? { lte: amountFilter.maxFen } : {}),
                },
        }
      : {}),
    ...searchWhere,
  };
}

export type RecordFilterCandidate = {
  type: TransactionType | RecordTypeFilter;
  categoryId: string;
  amountFen: number;
  occurredAt: Date;
  note: string | null;
  actorMemberName: string;
  source?: string | null;
  sourceFingerprint?: string | null;
};

export type RecordImportBatchMemoryFilter = {
  source: string;
  fingerprints?: ReadonlySet<string>;
};

export type RecordMemoryFilter = {
  rangeBounds: {
    from: Date;
    to: Date;
  };
  type?: RecordTypeFilter;
  categoryId?: string;
  amountFilter?: RecordAmountFilter;
  search?: string;
  searchCategoryIds?: string[];
  importBatch?: RecordImportBatchMemoryFilter;
};

export function matchesRecordImportBatch(
  row: Pick<RecordFilterCandidate, "source" | "sourceFingerprint">,
  importBatch: RecordImportBatchMemoryFilter,
): boolean {
  return (
    row.source === importBatch.source &&
    typeof row.sourceFingerprint === "string" &&
    Boolean(importBatch.fingerprints?.has(row.sourceFingerprint))
  );
}

export function matchesRecordFilter(
  row: RecordFilterCandidate,
  filter: RecordMemoryFilter,
): boolean {
  if (filter.importBatch && !matchesRecordImportBatch(row, filter.importBatch)) {
    return false;
  }

  if (row.occurredAt < filter.rangeBounds.from || row.occurredAt > filter.rangeBounds.to) {
    return false;
  }

  if (filter.type) {
    const expected = filter.type;
    const actual = row.type === TransactionType.INCOME || row.type === "income" ? "income" : "expense";
    if (actual !== expected) {
      return false;
    }
  }

  if (filter.categoryId && row.categoryId !== filter.categoryId) {
    return false;
  }

  if (filter.amountFilter) {
    if (filter.amountFilter.mode === "exact") {
      if (row.amountFen !== filter.amountFilter.valueFen) {
        return false;
      }
    } else {
      if (filter.amountFilter.minFen !== undefined && row.amountFen < filter.amountFilter.minFen) {
        return false;
      }
      if (filter.amountFilter.maxFen !== undefined && row.amountFen > filter.amountFilter.maxFen) {
        return false;
      }
    }
  }

  const normalizedSearch = filter.search?.trim();
  if (normalizedSearch) {
    const needle = normalizedSearch.toLocaleLowerCase();
    const noteMatches = typeof row.note === "string" && row.note.toLocaleLowerCase().includes(needle);
    const memberMatches = row.actorMemberName.toLocaleLowerCase().includes(needle);
    const categoryMatches = Boolean(filter.searchCategoryIds?.includes(row.categoryId));
    if (!noteMatches && !memberMatches && !categoryMatches) {
      return false;
    }
  }

  return true;
}

function addSafeInteger(left: number, right: number): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) {
    throw new Error("Record summary exceeds safe integer range");
  }
  return sum;
}

export function summarizeRecordRows(
  rows: Array<{ type: TransactionType | RecordTypeFilter; amountFen: number }>,
): RecordListSummary {
  let expenseCount = 0;
  let incomeCount = 0;
  let expenseFen = 0;
  let incomeFen = 0;

  for (const row of rows) {
    if (row.type === TransactionType.INCOME || row.type === "income") {
      incomeCount += 1;
      incomeFen = addSafeInteger(incomeFen, row.amountFen);
    } else {
      expenseCount += 1;
      expenseFen = addSafeInteger(expenseFen, row.amountFen);
    }
  }

  return {
    totalCount: expenseCount + incomeCount,
    expenseCount,
    incomeCount,
    expenseFen,
    incomeFen,
    netFen: incomeFen - expenseFen,
  };
}

export function summarizeRecordGroups(
  groups: Array<{
    type: TransactionType;
    _sum: { amountFen: number | null };
    _count: { _all: number };
  }>,
): RecordListSummary {
  let expenseCount = 0;
  let incomeCount = 0;
  let expenseFen = 0;
  let incomeFen = 0;

  for (const group of groups) {
    const amount = group._sum.amountFen ?? 0;
    const count = group._count._all;
    if (group.type === TransactionType.INCOME) {
      incomeCount += count;
      incomeFen = addSafeInteger(incomeFen, amount);
    } else {
      expenseCount += count;
      expenseFen = addSafeInteger(expenseFen, amount);
    }
  }

  return {
    totalCount: expenseCount + incomeCount,
    expenseCount,
    incomeCount,
    expenseFen,
    incomeFen,
    netFen: incomeFen - expenseFen,
  };
}
