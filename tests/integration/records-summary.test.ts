import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { CategoryType, PrismaClient, TransactionType } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHouseholdCode, createKeyRing, sealKeyRing } from "@/lib/encryption/crypto";
import { runEncryptionContext } from "@/lib/encryption/request-context";
import { resolveSearchCategoryIds } from "@/lib/records/filter";
import { queryRecordsPageWithSummary } from "@/lib/records/list-records";

if (existsSync(".env")) process.loadEnvFile(".env");
if (existsSync(".env.example")) process.loadEnvFile(".env.example");

let db: typeof import("@/lib/db").db;
const householdIds: string[] = [];
const userIds: string[] = [];

beforeAll(async () => {
  ({ db } = await import("@/lib/db"));
});

afterAll(async () => {
  const raw = new PrismaClient();
  try {
    if (householdIds.length) {
      await raw.household.deleteMany({ where: { id: { in: householdIds } } });
    }
    if (userIds.length) {
      await raw.user.deleteMany({ where: { id: { in: userIds } } });
    }
  } finally {
    await raw.$disconnect();
  }
});

async function createFixture() {
  const user = await db.user.create({
    data: {
      email: `summary-${randomUUID()}@example.test`,
      displayName: "Summary Owner",
      passwordHash: "not-used",
    },
  });
  userIds.push(user.id);
  const household = await db.household.create({
    data: {
      name: "Summary Household",
      ledgers: { create: [{ name: "Default", isDefault: true }] },
    },
  });
  householdIds.push(household.id);
  const member = await db.householdMember.create({
    data: {
      householdId: household.id,
      userId: user.id,
      memberName: "张三",
      role: "OWNER",
    },
  });
  const ledger = await db.ledger.findFirstOrThrow({ where: { householdId: household.id, isDefault: true } });
  const appSession = await db.appSession.create({
    data: {
      sessionKey: randomUUID(),
      userId: user.id,
      memberId: member.id,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const [dining, salary] = await Promise.all([
    db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } }),
    db.category.findFirstOrThrow({ where: { type: CategoryType.INCOME, name: "Salary", isActive: true } }),
  ]);
  return { user, household, member, ledger, appSession, dining, salary };
}

describe("queryRecordsPageWithSummary", () => {
  it("computes full cross-page integer-fen summary consistently across pages and filters", async () => {
    const { household, member, ledger, dining, salary } = await createFixture();
    const base = {
      householdId: household.id,
      ledgerId: ledger.id,
      actorMemberId: member.id,
      createdByMemberId: member.id,
    };

    const batch = Array.from({ length: 105 }, (_, index) => ({
      ...base,
      type: index % 5 === 0 ? TransactionType.INCOME : TransactionType.EXPENSE,
      categoryId: index % 5 === 0 ? salary.id : dining.id,
      amountFen: 1000 + index,
      occurredAt: new Date(Date.UTC(2026, 4, 1, 2, index, 0)),
      note: index % 2 === 0 ? `MeiTuan order ${index}` : `Other order ${index}`,
    }));
    await db.transaction.createMany({ data: batch });
    // Soft-deleted transaction must be excluded.
    await db.transaction.create({
      data: {
        ...base,
        type: TransactionType.EXPENSE,
        categoryId: dining.id,
        amountFen: 999999,
        occurredAt: new Date(Date.UTC(2026, 4, 2, 2, 0, 0)),
        note: "MeiTuan deleted",
        deletedAt: new Date(),
      },
    });

    const rangeBounds = {
      from: new Date("2026-05-01T00:00:00.000+08:00"),
      to: new Date("2026-05-31T23:59:59.999+08:00"),
    };

    const page1 = await queryRecordsPageWithSummary({
      householdId: household.id,
      currentMemberId: member.id,
      rangeBounds,
      pageSize: 100,
      pageNumber: 1,
    });
    const page2 = await queryRecordsPageWithSummary({
      householdId: household.id,
      currentMemberId: member.id,
      rangeBounds,
      pageSize: 100,
      pageNumber: 2,
    });

    expect(page1.records).toHaveLength(100);
    expect(page1.hasNextPage).toBe(true);
    expect(page2.records).toHaveLength(5);
    expect(page2.hasNextPage).toBe(false);
    expect(page1.summary).toEqual(page2.summary);
    expect(page1.summary.totalCount).toBe(105);
    expect(page1.summary.incomeCount).toBe(21);
    expect(page1.summary.expenseCount).toBe(84);
    expect(page1.summary.netFen).toBe(page1.summary.incomeFen - page1.summary.expenseFen);

    const searchExpense = await queryRecordsPageWithSummary({
      householdId: household.id,
      currentMemberId: member.id,
      rangeBounds,
      type: "expense",
      search: "meituan",
      searchCategoryIds: resolveSearchCategoryIds([dining, salary], "meituan", "zh-CN"),
      pageSize: 100,
      pageNumber: 1,
    });
    expect(searchExpense.summary.incomeCount).toBe(0);
    expect(searchExpense.summary.incomeFen).toBe(0);
    expect(searchExpense.summary.expenseCount).toBe(searchExpense.summary.totalCount);
    expect(searchExpense.summary.totalCount).toBeGreaterThan(0);
  });

  it("produces matching cross-page summary in encrypted households within a single decrypt pass", async () => {
    const raw = new PrismaClient();
    const user = await raw.user.create({
      data: { email: `enc-summary-${randomUUID()}@example.test`, displayName: "Enc Summary Owner", passwordHash: "not-used" },
    });
    userIds.push(user.id);
    const household = await raw.household.create({ data: { name: "Enc Summary Household" } });
    householdIds.push(household.id);
    const member = await raw.householdMember.create({
      data: { householdId: household.id, userId: user.id, memberName: "张三", role: "OWNER" },
    });
    const appSession = await raw.appSession.create({
      data: { sessionKey: randomUUID(), userId: user.id, memberId: member.id, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    const [dining, salary] = await Promise.all([
      raw.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } }),
      raw.category.findFirstOrThrow({ where: { type: CategoryType.INCOME, name: "Salary", isActive: true } }),
    ]);

    const code = createHouseholdCode(household.id);
    const ring = createKeyRing(code);
    await raw.householdEncryption.create({
      data: {
        householdId: household.id,
        mode: "ENCRYPTED",
        revision: 1,
        generation: ring.generation,
        keyVersion: ring.currentKeyVersion,
        sealedKeyRing: await sealKeyRing(code, ring),
      },
    });
    await raw.$disconnect();

    const session = {
      id: user.id,
      householdId: household.id,
      memberId: member.id,
      appSessionId: appSession.id,
      role: "OWNER" as const,
    };

    const rangeBounds = {
      from: new Date("2026-06-01T00:00:00.000+08:00"),
      to: new Date("2026-06-30T23:59:59.999+08:00"),
    };
    const encryptedResult = await runEncryptionContext(
      {
        session,
        mode: "ENCRYPTED",
        configMode: "ENCRYPTED",
        revision: 1,
        ring: structuredClone(ring),
        expiresAt: Date.now() + 180_000,
        disposed: false,
        readOnly: false,
      },
      async () => {
        const ledger = await db.ledger.create({ data: { householdId: household.id, name: "Default", isDefault: true } });
        await db.transaction.createMany({
          data: [
            {
              householdId: household.id,
              ledgerId: ledger.id,
              actorMemberId: member.id,
              createdByMemberId: member.id,
              type: TransactionType.EXPENSE,
              categoryId: dining.id,
              amountFen: 2500,
              occurredAt: new Date("2026-06-05T12:00:00.000+08:00"),
              note: "咖啡拿铁",
            },
            {
              householdId: household.id,
              ledgerId: ledger.id,
              actorMemberId: member.id,
              createdByMemberId: member.id,
              type: TransactionType.EXPENSE,
              categoryId: dining.id,
              amountFen: 3500,
              occurredAt: new Date("2026-06-06T12:00:00.000+08:00"),
              note: "咖啡美式",
            },
            {
              householdId: household.id,
              ledgerId: ledger.id,
              actorMemberId: member.id,
              createdByMemberId: member.id,
              type: TransactionType.INCOME,
              categoryId: salary.id,
              amountFen: 10000,
              occurredAt: new Date("2026-06-07T12:00:00.000+08:00"),
              note: "报销咖啡",
            },
          ],
        });
        return queryRecordsPageWithSummary({
          householdId: household.id,
          currentMemberId: member.id,
          rangeBounds,
          search: "咖啡",
          searchCategoryIds: resolveSearchCategoryIds([dining, salary], "咖啡", "zh-CN"),
          pageSize: 2,
          pageNumber: 1,
        });
      },
    );

    expect(encryptedResult.records).toHaveLength(2);
    expect(encryptedResult.hasNextPage).toBe(true);
    expect(encryptedResult.summary).toEqual({
      totalCount: 3,
      expenseCount: 2,
      incomeCount: 1,
      expenseFen: 6000,
      incomeFen: 10000,
      netFen: 4000,
    });
  });
});
