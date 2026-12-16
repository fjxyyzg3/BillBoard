import { CategoryType, TransactionType } from "@prisma/client";
import { z } from "zod";
import type { HouseholdSession } from "@/lib/auth/household-context";
import { db } from "@/lib/db";

export const MAX_BATCH_UPDATE_TRANSACTIONS = 100;

const optionalIdField = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  })
  .refine((value) => value === undefined || value.length <= 128, {
    message: "Invalid identifier",
  });

const batchUpdateSchema = z
  .object({
    transactionIds: z
      .array(z.string().trim().min(1, "Invalid transaction ID").max(128, "Invalid transaction ID"))
      .min(1, "Select at least one record")
      .max(MAX_BATCH_UPDATE_TRANSACTIONS * 2, "Too many records selected")
      .transform((ids) => Array.from(new Set(ids)))
      .refine(
        (ids) => ids.length >= 1 && ids.length <= MAX_BATCH_UPDATE_TRANSACTIONS,
        `Select between 1 and ${MAX_BATCH_UPDATE_TRANSACTIONS} records`,
      ),
    categoryId: optionalIdField,
    actorMemberId: optionalIdField,
    targetLedgerId: optionalIdField,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.categoryId && !value.actorMemberId && !value.targetLedgerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Select at least one field to update",
      });
    }
  });

export type BatchUpdateTransactionsInput = z.input<typeof batchUpdateSchema>;
export type ParsedBatchUpdateTransactionsInput = {
  transactionIds: string[];
  categoryId?: string;
  actorMemberId?: string;
  targetLedgerId?: string;
};

export type BatchUpdateTransactionsResult = {
  updatedCount: number;
  movedCount: number;
  transactionType?: "income" | "expense";
};

const transactionToCategoryType = {
  [TransactionType.INCOME]: CategoryType.INCOME,
  [TransactionType.EXPENSE]: CategoryType.EXPENSE,
} as const;

export function parseBatchUpdateTransactionsInput(
  input: unknown,
): ParsedBatchUpdateTransactionsInput {
  const parsed = batchUpdateSchema.parse(input);
  return {
    transactionIds: parsed.transactionIds,
    ...(parsed.categoryId ? { categoryId: parsed.categoryId } : {}),
    ...(parsed.actorMemberId ? { actorMemberId: parsed.actorMemberId } : {}),
    ...(parsed.targetLedgerId ? { targetLedgerId: parsed.targetLedgerId } : {}),
  };
}

export async function batchUpdateTransactions(
  input: unknown,
  sessionUser: HouseholdSession,
): Promise<BatchUpdateTransactionsResult> {
  if (!sessionUser?.householdId || !sessionUser.memberId) {
    throw new Error("Unauthorized");
  }

  const parsed = parseBatchUpdateTransactionsInput(input);

  return db.$transaction(
    async (tx) => {
      // Canonical household write lock order: Household -> Member/User -> AppSession -> sorted Ledgers.
      await tx.$queryRaw`SELECT id FROM "Household" WHERE id = ${sessionUser.householdId} FOR UPDATE`;
      await tx.$queryRaw`
        SELECT m.id FROM "HouseholdMember" m JOIN "User" u ON u.id = m.user_id
        WHERE m.id = ${sessionUser.memberId} AND m.household_id = ${sessionUser.householdId}
        FOR UPDATE OF m, u
      `;
      if (sessionUser.appSessionId) {
        await tx.$queryRaw`SELECT id FROM "AppSession" WHERE id = ${sessionUser.appSessionId} FOR SHARE`;
      }

      const currentMember = await tx.householdMember.findFirst({
        where: {
          id: sessionUser.memberId,
          householdId: sessionUser.householdId,
          ...(sessionUser.id ? { userId: sessionUser.id } : {}),
          leftAt: null,
          household: { closedAt: null },
          user: { status: "ACTIVE" },
        },
        select: { id: true, householdId: true, userId: true },
      });
      if (!currentMember) {
        throw new Error("Unauthorized");
      }

      if (
        sessionUser.appSessionId &&
        !(await tx.appSession.findFirst({
          where: {
            id: sessionUser.appSessionId,
            userId: currentMember.userId,
            memberId: currentMember.id,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        }))
      ) {
        throw new Error("Unauthorized");
      }

      const transactions = await tx.transaction.findMany({
        where: {
          id: { in: parsed.transactionIds },
          householdId: sessionUser.householdId,
          deletedAt: null,
        },
        select: {
          id: true,
          ledgerId: true,
          type: true,
          actorMemberId: true,
          categoryId: true,
        },
      });

      if (transactions.length !== parsed.transactionIds.length) {
        throw new Error("Transaction not found");
      }

      const involvedLedgerIds = Array.from(
        new Set([
          ...transactions.map((row) => row.ledgerId),
          ...(parsed.targetLedgerId ? [parsed.targetLedgerId] : []),
        ]),
      ).sort();

      for (const ledgerId of involvedLedgerIds) {
        await tx.$queryRaw`SELECT id FROM "Ledger" WHERE id = ${ledgerId} AND household_id = ${sessionUser.householdId} FOR UPDATE`;
      }

      const activeLedgers = await tx.ledger.findMany({
        where: {
          id: { in: involvedLedgerIds },
          householdId: sessionUser.householdId,
          archivedAt: null,
        },
        select: { id: true },
      });

      if (activeLedgers.length !== involvedLedgerIds.length) {
        throw new Error("Ledger is unavailable");
      }

      if (parsed.actorMemberId) {
        const targetMember = await tx.householdMember.findFirst({
          where: {
            id: parsed.actorMemberId,
            householdId: sessionUser.householdId,
            leftAt: null,
            user: { status: "ACTIVE" },
          },
          select: { id: true },
        });
        if (!targetMember) {
          throw new Error("Actor member must belong to the current household");
        }
      }

      if (parsed.categoryId) {
        const category = await tx.category.findFirst({
          where: {
            id: parsed.categoryId,
            isActive: true,
          },
          select: { id: true, type: true },
        });
        if (!category) {
          throw new Error("Category not found");
        }
        if (transactions.some((row) => transactionToCategoryType[row.type] !== category.type)) {
          throw new Error("Category does not match transaction type");
        }
      }

      const updated = await tx.transaction.updateMany({
        where: {
          id: { in: parsed.transactionIds },
          householdId: sessionUser.householdId,
          deletedAt: null,
        },
        data: {
          ...(parsed.categoryId ? { categoryId: parsed.categoryId } : {}),
          ...(parsed.actorMemberId ? { actorMemberId: parsed.actorMemberId } : {}),
          ...(parsed.targetLedgerId ? { ledgerId: parsed.targetLedgerId } : {}),
        },
      });

      if (updated.count !== parsed.transactionIds.length) {
        throw new Error("Transaction not found");
      }

      let movedCount = 0;
      const auditRows = transactions.map((row) => {
        const moved = Boolean(parsed.targetLedgerId && row.ledgerId !== parsed.targetLedgerId);
        if (moved) {
          movedCount += 1;
        }
        return {
          householdId: sessionUser.householdId,
          memberId: sessionUser.memberId,
          ledgerId: moved ? parsed.targetLedgerId! : row.ledgerId,
          action: moved ? ("TRANSACTION_MOVED" as const) : ("TRANSACTION_UPDATED" as const),
          targetId: row.id,
        };
      });

      await tx.ledgerAuditLog.createMany({ data: auditRows });

      const uniqueTypes = new Set(transactions.map((row) => row.type));
      const transactionType =
        uniqueTypes.size === 1
          ? uniqueTypes.has(TransactionType.INCOME)
            ? ("income" as const)
            : ("expense" as const)
          : undefined;

      return {
        updatedCount: transactions.length,
        movedCount,
        ...(transactionType ? { transactionType } : {}),
      };
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}
