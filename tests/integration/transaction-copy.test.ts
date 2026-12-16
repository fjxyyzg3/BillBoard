import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { CategoryType, TransactionType } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

if (existsSync(".env")) process.loadEnvFile(".env");
if (existsSync(".env.example")) process.loadEnvFile(".env.example");

const state = vi.hoisted(() => ({ session: undefined as unknown }));
vi.mock("@/lib/auth/session", () => ({
  requireAppSession: vi.fn(async () => {
    if (!state.session) throw new Error("Unauthorized");
    return state.session;
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("@/lib/i18n-server", () => ({
  getServerLocale: vi.fn(async () => "zh-CN"),
}));

let db: typeof import("@/lib/db").db;
let loadAddPage: typeof import("@/app/(app)/add/loader").loadAddPage;
const householdIds: string[] = [];
const userIds: string[] = [];
const categoryIds: string[] = [];

beforeAll(async () => {
  ({ db } = await import("@/lib/db"));
  ({ loadAddPage } = await import("@/app/(app)/add/loader"));
});

afterAll(async () => {
  if (householdIds.length) await db.household.deleteMany({ where: { id: { in: householdIds } } });
  if (userIds.length) await db.user.deleteMany({ where: { id: { in: userIds } } });
  if (categoryIds.length) await db.category.deleteMany({ where: { id: { in: categoryIds } } });
});

async function createCopyFixture() {
  const ownerUser = await db.user.create({
    data: { email: `copy-owner-${randomUUID()}@example.test`, displayName: "Owner", passwordHash: "not-used" },
  });
  const formerUser = await db.user.create({
    data: { email: `copy-former-${randomUUID()}@example.test`, displayName: "Former", passwordHash: "not-used" },
  });
  const foreignUser = await db.user.create({
    data: { email: `copy-foreign-${randomUUID()}@example.test`, displayName: "Foreign", passwordHash: "not-used" },
  });
  userIds.push(ownerUser.id, formerUser.id, foreignUser.id);

  const household = await db.household.create({
    data: {
      name: "Copy Household",
      ledgers: {
        create: [
          { name: "Default", isDefault: true },
          { name: "Archived Ledger", archivedAt: new Date() },
        ],
      },
    },
  });
  const foreignHousehold = await db.household.create({
    data: {
      name: "Foreign Household",
      ledgers: { create: [{ name: "Default", isDefault: true }] },
    },
  });
  householdIds.push(household.id, foreignHousehold.id);

  const owner = await db.householdMember.create({
    data: { householdId: household.id, userId: ownerUser.id, memberName: "Owner", role: "OWNER" },
  });
  const former = await db.householdMember.create({
    data: { householdId: household.id, userId: formerUser.id, memberName: "Former", role: "MEMBER", leftAt: new Date() },
  });
  const foreignMember = await db.householdMember.create({
    data: { householdId: foreignHousehold.id, userId: foreignUser.id, memberName: "Foreign", role: "OWNER" },
  });

  const ledgers = await db.ledger.findMany({ where: { householdId: household.id } });
  const defaultLedger = ledgers.find((item) => item.isDefault)!;
  const archivedLedger = ledgers.find((item) => item.archivedAt !== null)!;
  const foreignLedger = await db.ledger.findFirstOrThrow({ where: { householdId: foreignHousehold.id } });

  const dining = await db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } });
  const inactiveCategory = await db.category.create({
    data: { type: CategoryType.EXPENSE, name: `Inactive-${randomUUID()}`, sortOrder: 999, isActive: false },
  });
  categoryIds.push(inactiveCategory.id);

  const appSession = await db.appSession.create({
    data: { sessionKey: randomUUID(), userId: ownerUser.id, memberId: owner.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });

  state.session = {
    id: ownerUser.id,
    email: ownerUser.email,
    name: ownerUser.displayName,
    householdId: household.id,
    memberId: owner.id,
    appSessionId: appSession.id,
    role: "OWNER" as const,
  };

  return {
    household,
    foreignHousehold,
    owner,
    former,
    foreignMember,
    defaultLedger,
    archivedLedger,
    foreignLedger,
    dining,
    inactiveCategory,
  };
}

describe("loadAddPage copyFrom prefill", () => {
  it("prefills from valid record, falls back archived entryLedger/inactive member/inactive category, and hides foreign or deleted records", async () => {
    const f = await createCopyFixture();

    const normalTx = await db.transaction.create({
      data: {
        householdId: f.household.id,
        ledgerId: f.defaultLedger.id,
        type: TransactionType.EXPENSE,
        actorMemberId: f.owner.id,
        createdByMemberId: f.owner.id,
        categoryId: f.dining.id,
        amountFen: 4250,
        occurredAt: new Date("2026-01-10T04:00:00.000Z"),
        note: "Lunch noodles",
        source: "wechat_pay",
        sourceFingerprint: "fp-copy-source",
      },
    });

    const archivedFallbackTx = await db.transaction.create({
      data: {
        householdId: f.household.id,
        ledgerId: f.archivedLedger.id,
        type: TransactionType.EXPENSE,
        actorMemberId: f.former.id,
        createdByMemberId: f.former.id,
        categoryId: f.inactiveCategory.id,
        amountFen: 9900,
        occurredAt: new Date("2026-02-10T04:00:00.000Z"),
        note: "Old archived record",
      },
    });

    const deletedTx = await db.transaction.create({
      data: {
        householdId: f.household.id,
        ledgerId: f.defaultLedger.id,
        type: TransactionType.EXPENSE,
        actorMemberId: f.owner.id,
        createdByMemberId: f.owner.id,
        categoryId: f.dining.id,
        amountFen: 1500,
        occurredAt: new Date("2026-02-10T04:00:00.000Z"),
        note: "Deleted record",
        deletedAt: new Date(),
      },
    });

    const foreignTx = await db.transaction.create({
      data: {
        householdId: f.foreignHousehold.id,
        ledgerId: f.foreignLedger.id,
        type: TransactionType.EXPENSE,
        actorMemberId: f.foreignMember.id,
        createdByMemberId: f.foreignMember.id,
        categoryId: f.dining.id,
        amountFen: 8888,
        occurredAt: new Date("2026-02-10T04:00:00.000Z"),
        note: "Foreign secret",
      },
    });

    const copiedNormal = await loadAddPage({
      searchParams: Promise.resolve({ entryLedger: f.defaultLedger.id, copyFrom: normalTx.id }),
    });
    expect(copiedNormal.form.context.ledgerId).toBe(f.defaultLedger.id);
    expect(copiedNormal.form.initialCopy).toMatchObject({
      sourceTransactionId: normalTx.id,
      type: "expense",
      amount: "42.50",
      categoryId: f.dining.id,
      actorMemberId: f.owner.id,
      note: "Lunch noodles",
    });

    // Archived entryLedger race falls back cleanly to default active ledger; inactive member/category fall back safely.
    const copiedArchived = await loadAddPage({
      searchParams: Promise.resolve({ entryLedger: f.archivedLedger.id, copyFrom: archivedFallbackTx.id }),
    });
    expect(copiedArchived.form.context.ledgerId).toBe(f.defaultLedger.id);
    expect(copiedArchived.form.initialCopy).toMatchObject({
      sourceTransactionId: archivedFallbackTx.id,
      type: "expense",
      amount: "99.00",
      categoryId: copiedArchived.form.defaultCategoryIds.expense,
      actorMemberId: f.owner.id,
      note: "Old archived record",
    });

    const copiedDeleted = await loadAddPage({
      searchParams: Promise.resolve({ copyFrom: deletedTx.id }),
    });
    expect(copiedDeleted.form.initialCopy).toBeNull();

    const copiedForeign = await loadAddPage({
      searchParams: Promise.resolve({ copyFrom: foreignTx.id }),
    });
    expect(copiedForeign.form.initialCopy).toBeNull();

    const copiedArray = await loadAddPage({
      searchParams: Promise.resolve({ copyFrom: [normalTx.id, archivedFallbackTx.id] }),
    });
    expect(copiedArray.form.initialCopy).toBeNull();
  });
});
