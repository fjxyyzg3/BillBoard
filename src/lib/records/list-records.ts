import { Buffer } from "node:buffer";
import { Prisma, TransactionType } from "@prisma/client";
import { db } from "@/lib/db";
import { financialSnapshotOptions, MAX_FINANCIAL_SCAN_BYTES } from "@/lib/encryption/financial-queries";
import { isEncryptedRequest } from "@/lib/encryption/request-context";
import { EncryptionRequestError } from "@/lib/encryption/types";
import { authorizeLedgerReadScope } from "@/lib/ledgers/server";
import type { RecordAmountFilter } from "@/lib/records/amount-filter";
import {
  buildRecordFilterWhere,
  matchesRecordFilter,
  summarizeRecordGroups,
  summarizeRecordRows,
  type RecordListSummary,
  type RecordTypeFilter,
} from "@/lib/records/filter";
import { selectMemberIds } from "@/lib/records/member-filter";
import type { RecordSort } from "@/lib/records/sort";

export type { RecordListSummary, RecordTypeFilter };

export type RecordListItem = {
  id: string;
  ledgerId: string;
  ledgerName: string;
  ledgerArchivedAt: Date | null;
  amountFen: number;
  actorMemberId: string;
  actorMemberName: string;
  actorMemberInactive: boolean;
  categoryId: string;
  categoryName: string;
  createdByMemberId: string;
  createdByMemberName: string;
  createdByMemberInactive: boolean;
  note: string | null;
  occurredAt: Date;
  type: RecordTypeFilter;
};

export const RECORDS_PAGE_SIZE = 100;
const ENCRYPTED_SCAN_BATCH_SIZE = 500;

type ListRecordsInput = {
  householdId: string;
  currentMemberId: string;
  ledgerId?: string;
  actorMemberId?: string;
  categoryId?: string;
  rangeBounds: {
    from: Date;
    to: Date;
  };
  limit?: number;
  offset?: number;
  recordId?: string;
  search?: string;
  searchCategoryIds?: string[];
  amountFilter?: RecordAmountFilter;
  type?: RecordTypeFilter;
  sort?: RecordSort;
};

const recordListSelect = {
  id: true,
  ledgerId: true,
  ledger: { select: { name: true, archivedAt: true } },
  amountFen: true,
  occurredAt: true,
  createdAt: true,
  note: true,
  type: true,
  categoryId: true,
  category: { select: { id: true, name: true } },
  actorMember: { select: { id: true, memberName: true, leftAt: true, user: { select: { status: true } } } },
  createdByMember: { select: { id: true, memberName: true, leftAt: true, user: { select: { status: true } } } },
} satisfies Prisma.TransactionSelect;

type SelectedTransactionRow = Prisma.TransactionGetPayload<{ select: typeof recordListSelect }>;

function toRecordType(type: TransactionType): RecordTypeFilter {
  return type === TransactionType.INCOME ? "income" : "expense";
}

function mapTransactionToRecordListItem(transaction: SelectedTransactionRow): RecordListItem {
  return {
    id: transaction.id,
    ledgerId: transaction.ledgerId,
    ledgerName: transaction.ledger.name,
    ledgerArchivedAt: transaction.ledger.archivedAt,
    amountFen: transaction.amountFen,
    actorMemberId: transaction.actorMember.id,
    actorMemberName: transaction.actorMember.memberName,
    actorMemberInactive: transaction.actorMember.leftAt !== null || transaction.actorMember.user.status !== "ACTIVE",
    categoryId: transaction.category.id,
    categoryName: transaction.category.name,
    createdByMemberId: transaction.createdByMember.id,
    createdByMemberName: transaction.createdByMember.memberName,
    createdByMemberInactive: transaction.createdByMember.leftAt !== null || transaction.createdByMember.user.status !== "ACTIVE",
    note: transaction.note,
    occurredAt: transaction.occurredAt,
    type: toRecordType(transaction.type),
  };
}

function getRecordOrderBy(sort: RecordSort | undefined) {
  if (sort === "amount-desc") {
    return [
      { amountFen: "desc" as const },
      { occurredAt: "desc" as const },
      { createdAt: "desc" as const },
    ];
  }

  if (sort === "amount-asc") {
    return [
      { amountFen: "asc" as const },
      { occurredAt: "desc" as const },
      { createdAt: "desc" as const },
    ];
  }

  return [{ occurredAt: "desc" as const }, { createdAt: "desc" as const }];
}

function compareSelectedRows(
  left: Pick<SelectedTransactionRow, "amountFen" | "occurredAt" | "createdAt">,
  right: Pick<SelectedTransactionRow, "amountFen" | "occurredAt" | "createdAt">,
  sort: RecordSort | undefined,
): number {
  if (sort === "amount-desc" && left.amountFen !== right.amountFen) {
    return right.amountFen - left.amountFen;
  }
  if (sort === "amount-asc" && left.amountFen !== right.amountFen) {
    return left.amountFen - right.amountFen;
  }
  const occurredDiff = right.occurredAt.getTime() - left.occurredAt.getTime();
  if (occurredDiff !== 0) {
    return occurredDiff;
  }
  return right.createdAt.getTime() - left.createdAt.getTime();
}

export async function listRecords({
  householdId,
  currentMemberId,
  ledgerId,
  actorMemberId,
  rangeBounds,
  type,
  categoryId,
  sort,
  limit,
  offset,
  recordId,
  search,
  searchCategoryIds,
  amountFilter,
}: ListRecordsInput): Promise<RecordListItem[]> {
  await authorizeLedgerReadScope(db, { householdId, memberId: currentMemberId }, ledgerId);
  const householdMembers = await db.householdMember.findMany({
    where: { householdId },
    select: { id: true },
  });
  if (!householdMembers.some((member) => member.id === currentMemberId)) {
    throw new Error("Unauthorized");
  }
  const memberIds = selectMemberIds(householdMembers, actorMemberId);
  const transactionWhere = buildRecordFilterWhere({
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
  });

  const transactions = await db.transaction.findMany({
    where: transactionWhere,
    orderBy: getRecordOrderBy(sort),
    ...(typeof offset === "number" ? { skip: offset } : {}),
    ...(typeof limit === "number" ? { take: limit } : {}),
    select: recordListSelect,
  });

  return transactions.map(mapTransactionToRecordListItem);
}

export type QueryRecordsPageWithSummaryInput = Omit<ListRecordsInput, "limit" | "offset" | "recordId"> & {
  pageSize: number;
  pageNumber: number;
  selectedRecordId?: string;
};

export type QueryRecordsPageWithSummaryResult = {
  records: RecordListItem[];
  hasNextPage: boolean;
  summary: RecordListSummary;
  selectedRecord: RecordListItem | null;
};

export async function queryRecordsPageWithSummary({
  householdId,
  currentMemberId,
  ledgerId,
  actorMemberId,
  rangeBounds,
  type,
  categoryId,
  sort,
  search,
  searchCategoryIds,
  amountFilter,
  pageSize,
  pageNumber,
  selectedRecordId,
}: QueryRecordsPageWithSummaryInput): Promise<QueryRecordsPageWithSummaryResult> {
  const offset = (pageNumber - 1) * pageSize;

  if (isEncryptedRequest()) {
    // Single RepeatableRead snapshot and single decrypt pass for encrypted households.
    return db.$transaction(async (tx) => {
      await authorizeLedgerReadScope(tx, { householdId, memberId: currentMemberId }, ledgerId);
      const householdMembers = await tx.householdMember.findMany({
        where: { householdId },
        select: { id: true },
      });
      if (!householdMembers.some((member) => member.id === currentMemberId)) {
        throw new Error("Unauthorized");
      }
      const memberIds = selectMemberIds(householdMembers, actorMemberId);
      const matched: SelectedTransactionRow[] = [];
      let afterId: string | undefined;
      let byteCount = 0;

      while (true) {
        const chunk = await tx.transaction.findMany({
          where: {
            householdId,
            deletedAt: null,
            ...(ledgerId ? { ledgerId } : {}),
            actorMemberId: { in: memberIds },
            ...(afterId ? { id: { gt: afterId } } : {}),
          },
          orderBy: { id: "asc" },
          take: ENCRYPTED_SCAN_BATCH_SIZE,
          select: recordListSelect,
        });
        byteCount += Buffer.byteLength(JSON.stringify(chunk), "utf8");
        if (byteCount > MAX_FINANCIAL_SCAN_BYTES) {
          throw new EncryptionRequestError("ENCRYPTION_BUDGET");
        }
        for (const row of chunk) {
          if (
            matchesRecordFilter(
              {
                type: row.type,
                categoryId: row.categoryId,
                amountFen: row.amountFen,
                occurredAt: row.occurredAt,
                note: row.note,
                actorMemberName: row.actorMember.memberName,
              },
              {
                rangeBounds,
                type,
                categoryId,
                amountFilter,
                search,
                searchCategoryIds,
              },
            )
          ) {
            matched.push(row);
          }
        }
        if (chunk.length < ENCRYPTED_SCAN_BATCH_SIZE) break;
        afterId = chunk[chunk.length - 1].id;
      }

      const summary = summarizeRecordRows(matched);
      matched.sort((left, right) => compareSelectedRows(left, right, sort));
      const pageWindow = matched.slice(offset, offset + pageSize + 1);
      const hasNextPage = pageWindow.length > pageSize;
      const records = pageWindow.slice(0, pageSize).map(mapTransactionToRecordListItem);
      const selectedRow = selectedRecordId
        ? matched.find((row) => row.id === selectedRecordId) ?? null
        : null;

      return {
        records,
        hasNextPage,
        summary,
        selectedRecord: selectedRow ? mapTransactionToRecordListItem(selectedRow) : null,
      };
    }, financialSnapshotOptions);
  }

  return db.$transaction(async (tx) => {
    await authorizeLedgerReadScope(tx, { householdId, memberId: currentMemberId }, ledgerId);
    const householdMembers = await tx.householdMember.findMany({
      where: { householdId },
      select: { id: true },
    });
    if (!householdMembers.some((member) => member.id === currentMemberId)) {
      throw new Error("Unauthorized");
    }
    const memberIds = selectMemberIds(householdMembers, actorMemberId);
    const transactionWhere = buildRecordFilterWhere({
      householdId,
      ledgerId,
      memberIds,
      rangeBounds,
      type,
      categoryId,
      amountFilter,
      search,
      searchCategoryIds,
    });

    const [windowRows, grouped, selectedRows] = await Promise.all([
      tx.transaction.findMany({
        where: transactionWhere,
        orderBy: getRecordOrderBy(sort),
        skip: offset,
        take: pageSize + 1,
        select: recordListSelect,
      }),
      tx.transaction.groupBy({
        by: ["type"],
        where: transactionWhere,
        _sum: { amountFen: true },
        _count: { _all: true },
      }),
      selectedRecordId
        ? tx.transaction.findMany({
            where: {
              ...transactionWhere,
              id: selectedRecordId,
            },
            take: 1,
            select: recordListSelect,
          })
        : Promise.resolve([] as SelectedTransactionRow[]),
    ]);

    const hasNextPage = windowRows.length > pageSize;
    const records = windowRows.slice(0, pageSize).map(mapTransactionToRecordListItem);
    const summary = summarizeRecordGroups(grouped);
    const selectedRecord = selectedRows[0] ? mapTransactionToRecordListItem(selectedRows[0]) : null;

    return { records, hasNextPage, summary, selectedRecord };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 15_000 });
}
