import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  CategoryType,
  ImportDraftRowStatus,
  ImportDraftStatus,
  ImportRowDecision,
  PrismaClient,
  TransactionType,
} from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHouseholdCode, createKeyRing, sealKeyRing } from "@/lib/encryption/crypto";
import { runEncryptionContext } from "@/lib/encryption/request-context";
import {
  deletePendingImportDraft,
  IMPORT_HISTORY_PAGE_SIZE,
  listImportHistory,
  listPendingImportDraftPreviews,
  resolveCompletedImportBatchQuery,
} from "@/lib/imports/history";
import { ALIPAY_SOURCE, CMB_SOURCE, WECHAT_PAY_SOURCE } from "@/lib/imports/types";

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

async function createFixture(encrypted: boolean) {
  const [ownerUser, formerUser, outsiderUser] = await Promise.all([
    db.user.create({
      data: { email: `hist-owner-${randomUUID()}@example.test`, displayName: "Owner", passwordHash: "not-used" },
    }),
    db.user.create({
      data: { email: `hist-former-${randomUUID()}@example.test`, displayName: "Former", passwordHash: "not-used" },
    }),
    db.user.create({
      data: { email: `hist-outsider-${randomUUID()}@example.test`, displayName: "Outsider", passwordHash: "not-used" },
    }),
  ]);
  userIds.push(ownerUser.id, formerUser.id, outsiderUser.id);

  const [household, otherHousehold] = await Promise.all([
    db.household.create({ data: { name: encrypted ? "Enc History" : "Plain History" } }),
    db.household.create({ data: { name: "Other History Household" } }),
  ]);
  householdIds.push(household.id, otherHousehold.id);

  const [ownerMember, formerMember, outsiderMember] = await Promise.all([
    db.householdMember.create({
      data: { householdId: household.id, userId: ownerUser.id, memberName: "爸爸", role: "OWNER" },
    }),
    db.householdMember.create({
      data: {
        householdId: household.id,
        userId: formerUser.id,
        memberName: "已退出成员",
        role: "MEMBER",
        leftAt: new Date("2026-01-01T00:00:00Z"),
      },
    }),
    db.householdMember.create({
      data: { householdId: otherHousehold.id, userId: outsiderUser.id, memberName: "外人", role: "OWNER" },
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

  const session = {
    id: ownerUser.id,
    householdId: household.id,
    memberId: ownerMember.id,
    appSessionId: appSession.id,
    role: "OWNER" as const,
  };

  let ring: ReturnType<typeof createKeyRing> | null = null;
  if (encrypted) {
    const code = createHouseholdCode(household.id);
    ring = createKeyRing(code);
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
  }

  async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (!encrypted || !ring) return fn();
    return runEncryptionContext(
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
      fn,
    );
  }

  const [defaultLedger, archivedLedger] = await run(() =>
    Promise.all([
      db.ledger.create({ data: { householdId: household.id, name: "Default", isDefault: true } }),
      db.ledger.create({
        data: {
          householdId: household.id,
          name: "Old Archived",
          isDefault: false,
          archivedAt: new Date("2026-01-15T00:00:00Z"),
        },
      }),
    ]),
  );

  const otherLedger = await db.ledger.create({
    data: { householdId: otherHousehold.id, name: "Other Default", isDefault: true },
  });

  const dining = await db.category.findFirstOrThrow({
    where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true },
  });

  return {
    household,
    otherHousehold,
    ownerMember,
    formerMember,
    outsiderMember,
    defaultLedger,
    archivedLedger,
    otherLedger,
    dining,
    session,
    run,
  };
}

describe("import history service", () => {
  for (const encrypted of [false, true]) {
    const label = encrypted ? "encrypted" : "unencrypted";

    it(`lists pending previews, conserved completed counts, active counts, and discards pending drafts (${label})`, async () => {
      const f = await createFixture(encrypted);

      // Create another household's pending & completed drafts outside encrypted context
      const otherPending = await db.importDraft.create({
        data: {
          householdId: f.otherHousehold.id,
          ledgerId: f.otherLedger.id,
          createdByMemberId: f.outsiderMember.id,
          source: WECHAT_PAY_SOURCE,
          status: ImportDraftStatus.PENDING,
          fileName: "wechat_pay.xlsx",
        },
      });
      const otherCompleted = await db.importDraft.create({
        data: {
          householdId: f.otherHousehold.id,
          ledgerId: f.otherLedger.id,
          createdByMemberId: f.outsiderMember.id,
          source: WECHAT_PAY_SOURCE,
          status: ImportDraftStatus.COMPLETED,
          completedAt: new Date("2026-06-10T00:00:00Z"),
          fileName: "wechat_pay.xlsx",
        },
      });

      await f.run(async () => {
        // Create 4 PENDING drafts (including 1 ARCHIVED_LEDGER and 1 INACTIVE_CREATOR)
        const pending1 = await db.importDraft.create({
          data: {
            householdId: f.household.id,
            ledgerId: f.defaultLedger.id,
            createdByMemberId: f.ownerMember.id,
            source: WECHAT_PAY_SOURCE,
            status: ImportDraftStatus.PENDING,
            fileName: "wechat_pay.xlsx",
            createdAt: new Date("2026-06-01T00:00:00Z"),
          },
        });
        const pending2 = await db.importDraft.create({
          data: {
            householdId: f.household.id,
            ledgerId: f.archivedLedger.id,
            createdByMemberId: f.ownerMember.id,
            source: ALIPAY_SOURCE,
            status: ImportDraftStatus.PENDING,
            fileName: "alipay.csv",
            createdAt: new Date("2026-06-02T00:00:00Z"),
          },
        });
        const pending3 = await db.importDraft.create({
          data: {
            householdId: f.household.id,
            ledgerId: f.defaultLedger.id,
            createdByMemberId: f.formerMember.id,
            source: CMB_SOURCE,
            status: ImportDraftStatus.PENDING,
            fileName: "cmb.pdf",
            createdAt: new Date("2026-06-03T00:00:00Z"),
          },
        });
        const pending4 = await db.importDraft.create({
          data: {
            householdId: f.household.id,
            ledgerId: f.defaultLedger.id,
            createdByMemberId: f.ownerMember.id,
            source: WECHAT_PAY_SOURCE,
            status: ImportDraftStatus.PENDING,
            fileName: "wechat_pay.xlsx",
            createdAt: new Date("2026-06-04T00:00:00Z"),
          },
        });

        await db.importDraftRow.createMany({
          data: [
            {
              draftId: pending4.id,
              rowNumber: 1,
              status: ImportDraftRowStatus.NEEDS_MAPPING,
              userDecision: ImportRowDecision.KEEP,
            },
            {
              draftId: pending4.id,
              rowNumber: 2,
              status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
              userDecision: ImportRowDecision.SKIP,
              duplicateCandidates: [{ id: "c1", confidence: "high", amountFen: 100, categoryId: f.dining.id, occurredAt: "2026-06-04T00:00:00Z", source: null, type: TransactionType.EXPENSE }],
            },
            {
              draftId: pending4.id,
              rowNumber: 3,
              status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
              userDecision: ImportRowDecision.KEEP,
              duplicateCandidates: [{ id: "c2", confidence: "low", amountFen: 200, categoryId: f.dining.id, occurredAt: "2026-06-04T00:00:00Z", source: null, type: TransactionType.EXPENSE }],
            },
            {
              draftId: pending4.id,
              rowNumber: 4,
              status: ImportDraftRowStatus.READY,
              userDecision: ImportRowDecision.KEEP,
            },
          ],
        });

        // Create a COMPLETED draft with all row categories to verify count conservation & active count
        const completedDraft = await db.importDraft.create({
          data: {
            householdId: f.household.id,
            ledgerId: f.defaultLedger.id,
            createdByMemberId: f.ownerMember.id,
            source: WECHAT_PAY_SOURCE,
            status: ImportDraftStatus.COMPLETED,
            completedAt: new Date("2026-06-05T08:00:00Z"),
            fileName: "wechat_pay.xlsx",
          },
        });

        const fp1 = `fp-active-1-${randomUUID()}`;
        const fp2 = `fp-deleted-2-${randomUUID()}`;
        const fp3 = `fp-dup-keep-3-${randomUUID()}`;
        const fp4 = `fp-dup-skip-4-${randomUUID()}`;

        await db.importDraftRow.createMany({
          data: [
            { draftId: completedDraft.id, rowNumber: 1, status: ImportDraftRowStatus.READY, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp1 },
            { draftId: completedDraft.id, rowNumber: 2, status: ImportDraftRowStatus.READY, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp2 },
            { draftId: completedDraft.id, rowNumber: 3, status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp3 },
            { draftId: completedDraft.id, rowNumber: 4, status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.SKIP, sourceFingerprint: fp4 },
            { draftId: completedDraft.id, rowNumber: 5, status: ImportDraftRowStatus.USER_SKIPPED, userDecision: ImportRowDecision.SKIP },
            { draftId: completedDraft.id, rowNumber: 6, status: ImportDraftRowStatus.SOURCE_DUPLICATE, userDecision: ImportRowDecision.SKIP },
            { draftId: completedDraft.id, rowNumber: 7, status: ImportDraftRowStatus.INVALID, userDecision: ImportRowDecision.SKIP },
          ],
        });

        await db.transaction.createMany({
          data: [
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 1000,
              occurredAt: new Date("2026-06-05T04:00:00Z"),
              source: WECHAT_PAY_SOURCE,
              sourceFingerprint: fp1,
              sourceImportedAt: new Date("2026-06-05T08:00:00Z"),
            },
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 2000,
              occurredAt: new Date("2026-06-05T04:00:00Z"),
              source: WECHAT_PAY_SOURCE,
              sourceFingerprint: fp2,
              sourceImportedAt: new Date("2026-06-05T08:00:00Z"),
              deletedAt: new Date("2026-06-06T00:00:00Z"), // Soft-deleted later!
            },
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 3000,
              occurredAt: new Date("2026-06-05T04:00:00Z"),
              source: WECHAT_PAY_SOURCE,
              sourceFingerprint: fp3,
              sourceImportedAt: new Date("2026-06-05T08:00:00Z"),
            },
          ],
        });

        // 1. Previews on /records/import empty state: latest 3 of 4
        const previews = await listPendingImportDraftPreviews(f.session, 3);
        expect(previews.totalPendingCount).toBe(4);
        expect(previews.drafts.map((draft) => draft.id)).toEqual([pending4.id, pending3.id, pending2.id]);
        expect(previews.drafts[0]?.counts).toEqual({
          total: 4,
          needsMapping: 1,
          possibleDuplicateHigh: 1,
          possibleDuplicateLow: 1,
          importable: 2, // READY + low-confidence KEEP
        });
        expect(previews.drafts[1]?.blockedReason).toBe("INACTIVE_CREATOR");
        expect(previews.drafts[1]?.createdByMemberInactive).toBe(true);
        expect(previews.drafts[2]?.blockedReason).toBe("ARCHIVED_LEDGER");
        expect(previews.drafts[2]?.ledgerArchivedAt).not.toBeNull();

        // 2. Full history listing & count conservation
        const history = await listImportHistory(f.session, 1);
        expect(history.pending).toHaveLength(4);
        expect(history.pending.map((draft) => draft.id)).toEqual([pending4.id, pending3.id, pending2.id, pending1.id]);
        expect(history.completed).toHaveLength(1);
        const completedItem = history.completed[0]!;
        expect(completedItem.id).toBe(completedDraft.id);
        expect(completedItem.counts).toEqual({
          total: 7,
          imported: 3, // 2 READY KEEP + 1 POSSIBLE_DUPLICATE KEEP
          userSkipped: 2, // 1 USER_SKIPPED + 1 POSSIBLE_DUPLICATE SKIP (conserved!)
          sourceDuplicate: 1,
          invalid: 1,
          activeTransactionCount: 2, // fp1 + fp3 (fp2 soft-deleted)
        });
        expect(
          completedItem.counts.imported +
            completedItem.counts.userSkipped +
            completedItem.counts.sourceDuplicate +
            completedItem.counts.invalid,
        ).toBe(completedItem.counts.total);

        // 3. resolveCompletedImportBatchQuery checks
        const resolved = await resolveCompletedImportBatchQuery(completedDraft.id, f.session);
        expect(resolved).not.toBeNull();
        expect(resolved?.importedCount).toBe(3);
        if (encrypted) {
          expect(resolved?.fingerprints?.has(fp1)).toBe(true);
          expect(resolved?.fingerprints?.has(fp2)).toBe(true);
          expect(resolved?.fingerprints?.has(fp3)).toBe(true);
          expect(resolved?.fingerprints?.has(fp4)).toBe(false);
        }
        expect(await resolveCompletedImportBatchQuery(pending1.id, f.session)).toBeNull();
        expect(await resolveCompletedImportBatchQuery(otherCompleted.id, f.session)).toBeNull();
        expect(await resolveCompletedImportBatchQuery("non-existent-id", f.session)).toBeNull();

        // 4. Discard normal pending draft AND both blocked pending drafts
        await deletePendingImportDraft(pending4.id, f.session);
        await deletePendingImportDraft(pending3.id, f.session);
        await deletePendingImportDraft(pending2.id, f.session);
        expect(await db.importDraftRow.count({ where: { draftId: pending4.id } })).toBe(0);
        const afterDiscard = await listImportHistory(f.session, 1);
        expect(afterDiscard.pending.map((d) => d.id)).toEqual([pending1.id]);

        // 5. Reject deleting COMPLETED or cross-household drafts
        await expect(deletePendingImportDraft(completedDraft.id, f.session)).rejects.toThrow(/completed|not pending/i);
        await expect(deletePendingImportDraft(otherPending.id, f.session)).rejects.toThrow(/not found/i);
        expect(await db.importDraft.findUnique({ where: { id: completedDraft.id } })).not.toBeNull();
      });
    }, 30_000);

    it(`paginates completed drafts by completedAt desc, id desc and clamps out-of-range pages (${label})`, async () => {
      const f = await createFixture(encrypted);

      await f.run(async () => {
        const totalDrafts = IMPORT_HISTORY_PAGE_SIZE + 2;
        const createdIds: string[] = [];
        const tiedTime = new Date("2026-06-15T12:00:00Z");

        for (let index = 0; index < totalDrafts; index += 1) {
          const draft = await db.importDraft.create({
            data: {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              createdByMemberId: f.ownerMember.id,
              source: ALIPAY_SOURCE,
              status: ImportDraftStatus.COMPLETED,
              completedAt: index < 3 ? tiedTime : new Date(tiedTime.getTime() + index * 1000),
              fileName: "alipay.csv",
            },
          });
          createdIds.push(draft.id);
        }

        const page1 = await listImportHistory(f.session, 1);
        expect(page1.page).toBe(1);
        expect(page1.pageCount).toBe(2);
        expect(page1.totalCompleted).toBe(totalDrafts);
        expect(page1.completed).toHaveLength(IMPORT_HISTORY_PAGE_SIZE);

        // Out-of-range high page clamps to page 2
        const clampedHigh = await listImportHistory(f.session, 99);
        expect(clampedHigh.page).toBe(2);
        expect(clampedHigh.completed).toHaveLength(2);

        // Out-of-range low / NaN page clamps to page 1
        const clampedLow = await listImportHistory(f.session, 0);
        expect(clampedLow.page).toBe(1);
        const clampedNaN = await listImportHistory(f.session, Number.NaN);
        expect(clampedNaN.page).toBe(1);

        // Verify secondary tie-break ordering (id desc) on the 3 tied drafts
        const allIdsOrdered = [...page1.completed, ...clampedHigh.completed].map((item) => item.id);
        const tiedInOutput = allIdsOrdered.slice(-3);
        const tiedExpected = [...createdIds.slice(0, 3)].sort((a, b) => b.localeCompare(a));
        expect(tiedInOutput).toEqual(tiedExpected);
      });
    }, 30_000);
  }
});
