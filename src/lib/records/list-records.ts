import { Prisma, TransactionType } from "@prisma/client";
import { db } from "@/lib/db";
import { authorizeLedgerReadScope } from "@/lib/ledgers/server";
import type { CompletedImportBatchQuery } from "@/lib/imports/history";
import type { RecordAmountFilter } from "@/lib/records/amount-filter";
import {
  buildRecordFilterWhere,
  summarizeRecordGroups,
  toPrismaTransactionType,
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
  importBatch?: CompletedImportBatchQuery;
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

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function buildImportBatchExistsSql(draftId: string): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1
    FROM "ImportDraftRow" r
    WHERE r.draft_id = ${draftId}
      AND r.status IN ('READY', 'POSSIBLE_DUPLICATE')
      AND r.user_decision = 'KEEP'
      AND r.source_fingerprint = t.source_fingerprint
  )`;
}

function buildImportBatchOrderSql(sort: RecordSort | undefined): Prisma.Sql {
  if (sort === "amount-desc") {
    return Prisma.sql`t.amount_fen DESC, t.occurred_at DESC, t.created_at DESC, t.id ASC`;
  }
  if (sort === "amount-asc") {
    return Prisma.sql`t.amount_fen ASC, t.occurred_at DESC, t.created_at DESC, t.id ASC`;
  }
  return Prisma.sql`t.occurred_at DESC, t.created_at DESC, t.id ASC`;
}

function buildUnencryptedBatchWhereSql(input: {
  householdId: string;
  importBatch: CompletedImportBatchQuery;
  ledgerId?: string;
  memberIds: string[];
  rangeBounds: { from: Date; to: Date };
  type?: RecordTypeFilter;
  categoryId?: string;
  amountFilter?: RecordAmountFilter;
  search?: string;
  searchCategoryIds?: string[];
}): Prisma.Sql {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`t.household_id = ${input.householdId}`,
    Prisma.sql`t.deleted_at IS NULL`,
    Prisma.sql`t.source = ${input.importBatch.source}`,
    buildImportBatchExistsSql(input.importBatch.draftId),
    Prisma.sql`t.occurred_at >= ${input.rangeBounds.from}`,
    Prisma.sql`t.occurred_at <= ${input.rangeBounds.to}`,
    Prisma.sql`t.actor_member_id IN (${Prisma.join(input.memberIds)})`,
  ];

  if (input.ledgerId) {
    conditions.push(Prisma.sql`t.ledger_id = ${input.ledgerId}`);
  }
  if (input.type) {
    conditions.push(Prisma.sql`t.type = ${toPrismaTransactionType(input.type)}::"TransactionType"`);
  }
  if (input.categoryId) {
    conditions.push(Prisma.sql`t.category_id = ${input.categoryId}`);
  }
  if (input.amountFilter) {
    if (input.amountFilter.mode === "exact") {
      conditions.push(Prisma.sql`t.amount_fen = ${input.amountFilter.valueFen}`);
    } else {
      if (input.amountFilter.minFen !== undefined) {
        conditions.push(Prisma.sql`t.amount_fen >= ${input.amountFilter.minFen}`);
      }
      if (input.amountFilter.maxFen !== undefined) {
        conditions.push(Prisma.sql`t.amount_fen <= ${input.amountFilter.maxFen}`);
      }
    }
  }

  const normalizedSearch = input.search?.trim();
  if (normalizedSearch) {
    const pattern = `%${escapeLikePattern(normalizedSearch)}%`;
    const searchBranches: Prisma.Sql[] = [
      Prisma.sql`t.note ILIKE ${pattern} ESCAPE '\\'`,
      Prisma.sql`m.member_name ILIKE ${pattern} ESCAPE '\\'`,
    ];
    if (input.searchCategoryIds && input.searchCategoryIds.length > 0) {
      searchBranches.push(Prisma.sql`t.category_id IN (${Prisma.join(input.searchCategoryIds)})`);
    }
    conditions.push(Prisma.sql`(${Prisma.join(searchBranches, " OR ")})`);
  }

  return Prisma.join(conditions, " AND ");
}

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
  batchActiveCount?: number;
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
  importBatch,
  pageSize,
  pageNumber,
  selectedRecordId,
}: QueryRecordsPageWithSummaryInput): Promise<QueryRecordsPageWithSummaryResult> {
  const offset = (pageNumber - 1) * pageSize;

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

    if (importBatch) {
      const batchActiveRows = await tx.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS "count"
        FROM "Transaction" t
        WHERE t.household_id = ${householdId}
          AND t.deleted_at IS NULL
          AND t.source = ${importBatch.source}
          AND ${buildImportBatchExistsSql(importBatch.draftId)}
      `);
      const batchActiveCount = Number(batchActiveRows[0]?.count ?? 0);

      if (memberIds.length === 0) {
        return {
          records: [],
          hasNextPage: false,
          summary: {
            totalCount: 0,
            expenseCount: 0,
            incomeCount: 0,
            expenseFen: 0,
            incomeFen: 0,
            netFen: 0,
          },
          selectedRecord: null,
          batchActiveCount,
        };
      }

      const whereSql = buildUnencryptedBatchWhereSql({
        householdId,
        importBatch,
        ledgerId,
        memberIds,
        rangeBounds,
        type,
        categoryId,
        amountFilter,
        search,
        searchCategoryIds,
      });
      const orderSql = buildImportBatchOrderSql(sort);

      const [pageIdRows, groupedRows, selectedIdRows] = await Promise.all([
        tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT t.id
          FROM "Transaction" t
          JOIN "HouseholdMember" m ON m.id = t.actor_member_id
          WHERE ${whereSql}
          ORDER BY ${orderSql}
          OFFSET ${offset}
          LIMIT ${pageSize + 1}
        `),
        tx.$queryRaw<Array<{ type: TransactionType; count: number; sum: bigint }>>(Prisma.sql`
          SELECT t.type, COUNT(*)::int AS "count", COALESCE(SUM(t.amount_fen), 0)::bigint AS "sum"
          FROM "Transaction" t
          JOIN "HouseholdMember" m ON m.id = t.actor_member_id
          WHERE ${whereSql}
          GROUP BY t.type
        `),
        selectedRecordId
          ? tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
              SELECT t.id
              FROM "Transaction" t
              JOIN "HouseholdMember" m ON m.id = t.actor_member_id
              WHERE ${whereSql}
                AND t.id = ${selectedRecordId}
              LIMIT 1
            `)
          : Promise.resolve([] as Array<{ id: string }>),
      ]);

      const hasNextPage = pageIdRows.length > pageSize;
      const pageIds = pageIdRows.slice(0, pageSize).map((row) => row.id);
      const selectedId = selectedIdRows[0]?.id ?? null;
      const hydrateIds = Array.from(new Set([...pageIds, ...(selectedId ? [selectedId] : [])]));

      const hydratedRows =
        hydrateIds.length > 0
          ? await tx.transaction.findMany({
              where: { id: { in: hydrateIds } },
              select: recordListSelect,
            })
          : [];
      const rowById = new Map(hydratedRows.map((row) => [row.id, row]));
      const records = pageIds
        .map((id) => rowById.get(id))
        .filter((row): row is SelectedTransactionRow => Boolean(row))
        .map(mapTransactionToRecordListItem);
      const selectedRecord =
        selectedId && rowById.has(selectedId)
          ? mapTransactionToRecordListItem(rowById.get(selectedId)!)
          : null;
      const summary = summarizeRecordGroups(
        groupedRows.map((group) => {
          const sum = Number(group.sum);
          if (!Number.isSafeInteger(sum)) {
            throw new Error("Record summary exceeds safe integer range");
          }
          return {
            type: group.type,
            _sum: { amountFen: sum },
            _count: { _all: Number(group.count) },
          };
        }),
      );

      return { records, hasNextPage, summary, selectedRecord, batchActiveCount };
    }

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
