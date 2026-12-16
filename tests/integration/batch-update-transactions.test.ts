import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { AppEventType, CategoryType, PrismaClient, TransactionType } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHouseholdCode, createKeyRing, sealKeyRing } from "@/lib/encryption/crypto";
import { runEncryptionContext } from "@/lib/encryption/request-context";
import { recordAppEvent } from "@/lib/ops/record-event";
import { batchUpdateTransactions } from "@/lib/transactions/batch-update-transactions";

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

async function createHouseholdFixture() {
  const [ownerUser, partnerUser, formerUser] = await Promise.all([
    db.user.create({
      data: { email: `batch-owner-${randomUUID()}@example.test`, displayName: "Owner", passwordHash: "not-used" },
    }),
    db.user.create({
      data: { email: `batch-partner-${randomUUID()}@example.test`, displayName: "Partner", passwordHash: "not-used" },
    }),
    db.user.create({
      data: { email: `batch-former-${randomUUID()}@example.test`, displayName: "Former", passwordHash: "not-used" },
    }),
  ]);
  userIds.push(ownerUser.id, partnerUser.id, formerUser.id);

  const household = await db.household.create({
    data: {
      name: "Batch Household",
      ledgers: {
        create: [
          { name: "Default", isDefault: true },
          { name: "Travel", isDefault: false },
          { name: "Old Archived", isDefault: false, archivedAt: new Date("2026-01-01T00:00:00Z") },
        ],
      },
    },
  });
  householdIds.push(household.id);

  const [ownerMember, partnerMember, formerMember] = await Promise.all([
    db.householdMember.create({
      data: { householdId: household.id, userId: ownerUser.id, memberName: "爸爸", role: "OWNER" },
    }),
    db.householdMember.create({
      data: { householdId: household.id, userId: partnerUser.id, memberName: "妈妈", role: "MEMBER" },
    }),
    db.householdMember.create({
      data: {
        householdId: household.id,
        userId: formerUser.id,
        memberName: "已退出成员",
        role: "MEMBER",
        leftAt: new Date("2026-02-01T00:00:00Z"),
      },
    }),
  ]);

  const ledgers = await db.ledger.findMany({ where: { householdId: household.id } });
  const defaultLedger = ledgers.find((l) => l.isDefault)!;
  const travelLedger = ledgers.find((l) => l.name === "Travel")!;
  const archivedLedger = ledgers.find((l) => l.archivedAt !== null)!;

  const appSession = await db.appSession.create({
    data: {
      sessionKey: randomUUID(),
      userId: ownerUser.id,
      memberId: ownerMember.id,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  const [dining, shopping, salary] = await Promise.all([
    db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } }),
    db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Shopping", isActive: true } }),
    db.category.findFirstOrThrow({ where: { type: CategoryType.INCOME, name: "Salary", isActive: true } }),
  ]);

  const session = {
    id: ownerUser.id,
    householdId: household.id,
    memberId: ownerMember.id,
    appSessionId: appSession.id,
  };

  return {
    household,
    ownerMember,
    partnerMember,
    formerMember,
    defaultLedger,
    travelLedger,
    archivedLedger,
    dining,
    shopping,
    salary,
    session,
  };
}

describe("batchUpdateTransactions", () => {
  it("atomically updates category, member, and ledger with per-row moved/updated audit logs and whitelisted AppEvent", async () => {
    const fx = await createHouseholdFixture();
    const [tx1, tx2] = await Promise.all([
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.defaultLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: fx.dining.id,
          amountFen: 3200,
          occurredAt: new Date("2026-06-10T12:00:00+08:00"),
          note: "Lunch",
        },
      }),
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.travelLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: fx.dining.id,
          amountFen: 4800,
          occurredAt: new Date("2026-06-11T12:00:00+08:00"),
          note: "Already in travel",
        },
      }),
    ]);

    const result = await batchUpdateTransactions(
      {
        transactionIds: [tx1.id, tx2.id],
        categoryId: fx.shopping.id,
        actorMemberId: fx.partnerMember.id,
        targetLedgerId: fx.travelLedger.id,
      },
      fx.session,
    );

    expect(result).toEqual({
      updatedCount: 2,
      movedCount: 1,
      transactionType: "expense",
    });

    await recordAppEvent({
      eventType: AppEventType.TRANSACTION_UPDATED,
      householdId: fx.household.id,
      memberId: fx.ownerMember.id,
      metadata: { count: result.updatedCount, transactionType: result.transactionType },
      summary: `批量编辑 ${result.updatedCount} 笔记录`,
    });

    const [updated1, updated2, audits, events] = await Promise.all([
      db.transaction.findUniqueOrThrow({ where: { id: tx1.id } }),
      db.transaction.findUniqueOrThrow({ where: { id: tx2.id } }),
      db.ledgerAuditLog.findMany({ where: { targetId: { in: [tx1.id, tx2.id] } } }),
      db.appEvent.findMany({
        where: { householdId: fx.household.id, eventType: AppEventType.TRANSACTION_UPDATED },
      }),
    ]);

    expect(updated1).toMatchObject({
      categoryId: fx.shopping.id,
      actorMemberId: fx.partnerMember.id,
      ledgerId: fx.travelLedger.id,
    });
    expect(updated2).toMatchObject({
      categoryId: fx.shopping.id,
      actorMemberId: fx.partnerMember.id,
      ledgerId: fx.travelLedger.id,
    });

    const auditByTarget = new Map(audits.map((row) => [row.targetId, row]));
    expect(auditByTarget.get(tx1.id)).toMatchObject({
      action: "TRANSACTION_MOVED",
      ledgerId: fx.travelLedger.id,
    });
    expect(auditByTarget.get(tx2.id)).toMatchObject({
      action: "TRANSACTION_UPDATED",
      ledgerId: fx.travelLedger.id,
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.summary).toBe("批量编辑 2 笔记录");
    expect(events[0]?.metadata).toEqual({ count: 2, transactionType: "expense" });
  });

  it("preserves historical inactive actorMemberId when only updating category/ledger, and allows mixed-direction member/ledger updates", async () => {
    const fx = await createHouseholdFixture();
    const [expenseRow, incomeRow] = await Promise.all([
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.defaultLedger.id,
          actorMemberId: fx.formerMember.id,
          createdByMemberId: fx.formerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: fx.dining.id,
          amountFen: 2000,
          occurredAt: new Date("2026-06-12T12:00:00+08:00"),
        },
      }),
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.defaultLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.INCOME,
          categoryId: fx.salary.id,
          amountFen: 5000,
          occurredAt: new Date("2026-06-12T13:00:00+08:00"),
        },
      }),
    ]);

    const moved = await batchUpdateTransactions(
      { transactionIds: [expenseRow.id, incomeRow.id], targetLedgerId: fx.travelLedger.id },
      fx.session,
    );
    expect(moved).toEqual({ updatedCount: 2, movedCount: 2 });

    const reloaded = await db.transaction.findUniqueOrThrow({ where: { id: expenseRow.id } });
    expect(reloaded.ledgerId).toBe(fx.travelLedger.id);
    expect(reloaded.actorMemberId).toBe(fx.formerMember.id);

    await recordAppEvent({
      eventType: AppEventType.TRANSACTION_UPDATED,
      householdId: fx.household.id,
      memberId: fx.ownerMember.id,
      metadata: { count: moved.updatedCount },
      summary: `批量编辑 ${moved.updatedCount} 笔记录`,
    });
    const event = await db.appEvent.findFirstOrThrow({
      where: { householdId: fx.household.id, eventType: AppEventType.TRANSACTION_UPDATED },
    });
    expect(event.summary).toBe("批量编辑 2 笔记录");
    expect(event.metadata).toEqual({ count: 2 });
  });

  it("rejects mixed-direction category edits, archived ledgers, inactive target members, soft-deleted and cross-household rows with zero partial writes", async () => {
    const fx = await createHouseholdFixture();
    const other = await createHouseholdFixture();

    const [expenseRow, incomeRow, archivedRow, deletedRow, otherRow] = await Promise.all([
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.defaultLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: fx.dining.id,
          amountFen: 1000,
          occurredAt: new Date("2026-06-12T12:00:00+08:00"),
        },
      }),
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.defaultLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.INCOME,
          categoryId: fx.salary.id,
          amountFen: 2000,
          occurredAt: new Date("2026-06-12T12:10:00+08:00"),
        },
      }),
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.archivedLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: fx.dining.id,
          amountFen: 3000,
          occurredAt: new Date("2026-06-12T12:20:00+08:00"),
        },
      }),
      db.transaction.create({
        data: {
          householdId: fx.household.id,
          ledgerId: fx.defaultLedger.id,
          actorMemberId: fx.ownerMember.id,
          createdByMemberId: fx.ownerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: fx.dining.id,
          amountFen: 4000,
          occurredAt: new Date("2026-06-12T12:30:00+08:00"),
          deletedAt: new Date(),
        },
      }),
      db.transaction.create({
        data: {
          householdId: other.household.id,
          ledgerId: other.defaultLedger.id,
          actorMemberId: other.ownerMember.id,
          createdByMemberId: other.ownerMember.id,
          type: TransactionType.EXPENSE,
          categoryId: other.dining.id,
          amountFen: 5000,
          occurredAt: new Date("2026-06-12T12:40:00+08:00"),
        },
      }),
    ]);

    await expect(
      batchUpdateTransactions(
        { transactionIds: [expenseRow.id, incomeRow.id], categoryId: fx.shopping.id },
        fx.session,
      ),
    ).rejects.toThrow("Category does not match transaction type");

    await expect(
      batchUpdateTransactions(
        { transactionIds: [expenseRow.id, archivedRow.id], actorMemberId: fx.partnerMember.id },
        fx.session,
      ),
    ).rejects.toThrow("Ledger is unavailable");

    await expect(
      batchUpdateTransactions(
        { transactionIds: [expenseRow.id], targetLedgerId: fx.archivedLedger.id },
        fx.session,
      ),
    ).rejects.toThrow("Ledger is unavailable");

    await expect(
      batchUpdateTransactions(
        { transactionIds: [expenseRow.id], actorMemberId: fx.formerMember.id },
        fx.session,
      ),
    ).rejects.toThrow("Actor member must belong to the current household");

    await expect(
      batchUpdateTransactions(
        { transactionIds: [expenseRow.id, deletedRow.id], targetLedgerId: fx.travelLedger.id },
        fx.session,
      ),
    ).rejects.toThrow("Transaction not found");

    await expect(
      batchUpdateTransactions(
        { transactionIds: [expenseRow.id, otherRow.id], targetLedgerId: fx.travelLedger.id },
        fx.session,
      ),
    ).rejects.toThrow("Transaction not found");

    const unchanged = await db.transaction.findUniqueOrThrow({ where: { id: expenseRow.id } });
    expect(unchanged).toMatchObject({
      categoryId: fx.dining.id,
      actorMemberId: fx.ownerMember.id,
      ledgerId: fx.defaultLedger.id,
    });
  });

  it("re-seals encrypted household transactions cleanly when moving ledgers and updating category/member", async () => {
    const [ownerUser, partnerUser] = await Promise.all([
      db.user.create({
        data: { email: `batch-enc-owner-${randomUUID()}@example.test`, displayName: "Enc Owner", passwordHash: "not-used" },
      }),
      db.user.create({
        data: { email: `batch-enc-partner-${randomUUID()}@example.test`, displayName: "Enc Partner", passwordHash: "not-used" },
      }),
    ]);
    userIds.push(ownerUser.id, partnerUser.id);

    const household = await db.household.create({ data: { name: "Encrypted Batch Household" } });
    householdIds.push(household.id);

    const [ownerMember, partnerMember] = await Promise.all([
      db.householdMember.create({
        data: { householdId: household.id, userId: ownerUser.id, memberName: "加密爸爸", role: "OWNER" },
      }),
      db.householdMember.create({
        data: { householdId: household.id, userId: partnerUser.id, memberName: "加密妈妈", role: "MEMBER" },
      }),
    ]);
    const appSession = await db.appSession.create({
      data: {
        sessionKey: randomUUID(),
        userId: ownerUser.id,
        memberId: ownerMember.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const code = createHouseholdCode(household.id);
    const ring = createKeyRing(code);
    await db.householdEncryption.create({
      data: {
        householdId: household.id,
        mode: "ENCRYPTED",
        revision: 1,
        generation: ring.generation,
        keyVersion: ring.currentKeyVersion,
        sealedKeyRing: await sealKeyRing(code, ring),
      },
    });

    const [dining, shopping] = await Promise.all([
      db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } }),
      db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Shopping", isActive: true } }),
    ]);

    const session = {
      id: ownerUser.id,
      householdId: household.id,
      memberId: ownerMember.id,
      appSessionId: appSession.id,
      role: "OWNER" as const,
    };

    const verified = await runEncryptionContext(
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
        const defaultLedger = await db.ledger.create({
          data: { householdId: household.id, name: "默认账本", isDefault: true },
        });
        const travelLedger = await db.ledger.create({
          data: { householdId: household.id, name: "旅行账本", isDefault: false },
        });
        const [t1, t2] = await Promise.all([
          db.transaction.create({
            data: {
              householdId: household.id,
              ledgerId: defaultLedger.id,
              actorMemberId: ownerMember.id,
              createdByMemberId: ownerMember.id,
              type: TransactionType.EXPENSE,
              categoryId: dining.id,
              amountFen: 4200,
              occurredAt: new Date("2026-06-15T10:00:00+08:00"),
              note: "加密午餐",
            },
          }),
          db.transaction.create({
            data: {
              householdId: household.id,
              ledgerId: defaultLedger.id,
              actorMemberId: ownerMember.id,
              createdByMemberId: ownerMember.id,
              type: TransactionType.EXPENSE,
              categoryId: dining.id,
              amountFen: 6800,
              occurredAt: new Date("2026-06-15T18:00:00+08:00"),
              note: "加密晚餐",
            },
          }),
        ]);

        const res = await batchUpdateTransactions(
          {
            transactionIds: [t1.id, t2.id],
            categoryId: shopping.id,
            actorMemberId: partnerMember.id,
            targetLedgerId: travelLedger.id,
          },
          session,
        );
        const rows = await db.transaction.findMany({
          where: { id: { in: [t1.id, t2.id] } },
          orderBy: { amountFen: "asc" },
        });
        return { res, rows, travelLedgerId: travelLedger.id };
      },
    );

    expect(verified.res).toEqual({
      updatedCount: 2,
      movedCount: 2,
      transactionType: "expense",
    });
    expect(verified.rows.map((r) => ({
      categoryId: r.categoryId,
      actorMemberId: r.actorMemberId,
      ledgerId: r.ledgerId,
      amountFen: r.amountFen,
      note: r.note,
    }))).toEqual([
      {
        categoryId: shopping.id,
        actorMemberId: partnerMember.id,
        ledgerId: verified.travelLedgerId,
        amountFen: 4200,
        note: "加密午餐",
      },
      {
        categoryId: shopping.id,
        actorMemberId: partnerMember.id,
        ledgerId: verified.travelLedgerId,
        amountFen: 6800,
        note: "加密晚餐",
      },
    ]);
  });
});
