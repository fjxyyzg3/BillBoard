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
import ExcelJS from "exceljs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHouseholdCode, createKeyRing, encodeHouseholdCode, sealKeyRing } from "@/lib/encryption/crypto";
import { runEncryptionContext } from "@/lib/encryption/request-context";
import { encodeViewData } from "@/lib/encryption/view-data";
import { parseRecordExportInput, RecordExportError } from "@/lib/exports/input";
import { generateRecordExport } from "@/lib/exports/service";
import {
  resolveCompletedImportBatchQuery,
  type ImportBatchBanner,
} from "@/lib/imports/history";
import { WECHAT_PAY_SOURCE } from "@/lib/imports/types";
import { queryRecordsPageWithSummary } from "@/lib/records/list-records";

if (existsSync(".env")) process.loadEnvFile(".env");
if (existsSync(".env.example")) process.loadEnvFile(".env.example");

const mockState = vi.hoisted(() => ({
  session: null as {
    id: string;
    householdId: string;
    memberId: string;
    appSessionId: string;
    role: "OWNER";
  } | null,
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/auth/session", () => ({
  requireAppSession: vi.fn(async () => {
    if (!mockState.session) throw new Error("Unauthorized");
    return mockState.session;
  }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: () => undefined,
  })),
  headers: vi.fn(
    async () =>
      new Headers({
        origin: "http://127.0.0.1:2500",
        host: "127.0.0.1:2500",
        "x-forwarded-proto": "http",
        "sec-fetch-site": "same-origin",
      }),
  ),
}));

vi.mock("@/lib/i18n-server", () => ({
  getServerLocale: vi.fn(async () => "zh-CN" as const),
}));

let db: typeof import("@/lib/db").db;
let viewRoutePost: typeof import("@/app/api/household/view/route").POST;
let searchRoutePost: typeof import("@/app/(app)/records/search/route").POST;
const householdIds: string[] = [];
const userIds: string[] = [];
const artifacts: Array<Awaited<ReturnType<typeof generateRecordExport>>> = [];

beforeAll(async () => {
  ({ db } = await import("@/lib/db"));
  ({ POST: viewRoutePost } = await import("@/app/api/household/view/route"));
  ({ POST: searchRoutePost } = await import("@/app/(app)/records/search/route"));
});

beforeEach(async () => {
  await db.resourceLease.deleteMany();
  await db.resourceWindow.deleteMany();
});

afterEach(async () => {
  for (const artifact of artifacts.splice(0)) {
    await artifact.dispose().catch(() => undefined);
  }
  mockState.session = null;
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

async function readWorkbookNotes(
  artifact: Awaited<ReturnType<typeof generateRecordExport>>,
  session: NonNullable<typeof mockState.session>,
): Promise<string[]> {
  const download = await artifact.claim(session);
  const bytes = Buffer.from(await new Response(download.body).arrayBuffer());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.worksheets[0]!;
  const notes: string[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    // Column 8 in BillBoard export workbook is note; collect full row string for deterministic matching.
    const values = Array.isArray(row.values) ? row.values.slice(1).map((v) => String(v ?? "")) : [];
    notes.push(values.join(" | "));
  });
  return notes;
}

async function createBatchFixture(encrypted: boolean) {
  const [ownerUser, outsiderUser] = await Promise.all([
    db.user.create({
      data: { email: `batch-view-owner-${randomUUID()}@example.test`, displayName: "Owner", passwordHash: "not-used" },
    }),
    db.user.create({
      data: { email: `batch-view-out-${randomUUID()}@example.test`, displayName: "Out", passwordHash: "not-used" },
    }),
  ]);
  userIds.push(ownerUser.id, outsiderUser.id);

  const [household, otherHousehold] = await Promise.all([
    db.household.create({ data: { name: encrypted ? "Enc Batch View" : "Plain Batch View" } }),
    db.household.create({ data: { name: "Foreign Batch Household" } }),
  ]);
  householdIds.push(household.id, otherHousehold.id);

  const [ownerMember, outsiderMember] = await Promise.all([
    db.householdMember.create({
      data: { householdId: household.id, userId: ownerUser.id, memberName: "爸爸", role: "OWNER" },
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

  let encodedCode: string | null = null;
  let ring: ReturnType<typeof createKeyRing> | null = null;
  if (encrypted) {
    const code = createHouseholdCode(household.id);
    encodedCode = encodeHouseholdCode(code);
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

  const [defaultLedger, travelLedger] = await run(() =>
    Promise.all([
      db.ledger.create({ data: { householdId: household.id, name: "Default", isDefault: true } }),
      db.ledger.create({ data: { householdId: household.id, name: "Travel", isDefault: false } }),
    ]),
  );

  const otherLedger = await db.ledger.create({
    data: { householdId: otherHousehold.id, name: "Other Default", isDefault: true },
  });
  const foreignCompletedDraft = await db.importDraft.create({
    data: {
      householdId: otherHousehold.id,
      ledgerId: otherLedger.id,
      createdByMemberId: outsiderMember.id,
      source: WECHAT_PAY_SOURCE,
      status: ImportDraftStatus.COMPLETED,
      completedAt: new Date("2026-06-10T00:00:00Z"),
      fileName: "wechat_pay.xlsx",
    },
  });

  const dining = await db.category.findFirstOrThrow({
    where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true },
  });

  const fp1 = `batch-fp-1-${randomUUID()}`;
  const fp2 = `batch-fp-2-${randomUUID()}`;
  const fpDeleted = `batch-fp-del-${randomUUID()}`;

  const { completedDraft, pendingDraft } = await run(async () => {
    const completed = await db.importDraft.create({
      data: {
        householdId: household.id,
        ledgerId: defaultLedger.id,
        createdByMemberId: ownerMember.id,
        source: WECHAT_PAY_SOURCE,
        status: ImportDraftStatus.COMPLETED,
        completedAt: new Date("2026-06-12T08:00:00Z"),
        fileName: "wechat_pay.xlsx",
      },
    });
    const pending = await db.importDraft.create({
      data: {
        householdId: household.id,
        ledgerId: defaultLedger.id,
        createdByMemberId: ownerMember.id,
        source: WECHAT_PAY_SOURCE,
        status: ImportDraftStatus.PENDING,
        fileName: "wechat_pay.xlsx",
      },
    });

    await db.importDraftRow.createMany({
      data: [
        { draftId: completed.id, rowNumber: 1, status: ImportDraftRowStatus.READY, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp1 },
        { draftId: completed.id, rowNumber: 2, status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp2 },
        { draftId: completed.id, rowNumber: 3, status: ImportDraftRowStatus.READY, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fpDeleted },
      ],
    });

    await db.transaction.createMany({
      data: [
        {
          householdId: household.id,
          ledgerId: defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: dining.id,
          actorMemberId: ownerMember.id,
          createdByMemberId: ownerMember.id,
          amountFen: 2000,
          occurredAt: new Date("2026-06-10T04:00:00.000Z"),
          note: "批次咖啡",
          source: WECHAT_PAY_SOURCE,
          sourceFingerprint: fp1,
          sourceImportedAt: new Date("2026-06-12T08:00:00Z"),
        },
        {
          householdId: household.id,
          ledgerId: travelLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: dining.id,
          actorMemberId: ownerMember.id,
          createdByMemberId: ownerMember.id,
          amountFen: 3500,
          occurredAt: new Date("2026-06-11T04:00:00.000Z"),
          note: "批次车票",
          source: WECHAT_PAY_SOURCE,
          sourceFingerprint: fp2,
          sourceImportedAt: new Date("2026-06-12T08:00:00Z"),
        },
        {
          householdId: household.id,
          ledgerId: defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: dining.id,
          actorMemberId: ownerMember.id,
          createdByMemberId: ownerMember.id,
          amountFen: 5000,
          occurredAt: new Date("2026-06-11T05:00:00.000Z"),
          note: "已删批次记录",
          source: WECHAT_PAY_SOURCE,
          sourceFingerprint: fpDeleted,
          sourceImportedAt: new Date("2026-06-12T08:00:00Z"),
          deletedAt: new Date("2026-06-12T09:00:00Z"),
        },
        {
          householdId: household.id,
          ledgerId: defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: dining.id,
          actorMemberId: ownerMember.id,
          createdByMemberId: ownerMember.id,
          amountFen: 9900,
          occurredAt: new Date("2026-06-10T05:00:00.000Z"),
          note: "非本批手工记录",
          source: null,
        },
      ],
    });

    return { completedDraft: completed, pendingDraft: pending };
  });

  return {
    household,
    ownerMember,
    defaultLedger,
    travelLedger,
    completedDraft,
    pendingDraft,
    foreignCompletedDraft,
    fp1,
    fp2,
    code: encodedCode,
    session,
    run,
  };
}

describe("records import batch filter, 404 pass-through, and batch export", () => {
  for (const encrypted of [false, true]) {
    const label = encrypted ? "encrypted" : "unencrypted";

    it(`filters records & summary by completed batch, preserves household activeCount, and exports batch (${label})`, async () => {
      const f = await createBatchFixture(encrypted);

      await f.run(async () => {
        const importBatch = await resolveCompletedImportBatchQuery(f.completedDraft.id, f.session);
        expect(importBatch).not.toBeNull();

        const rangeBounds = {
          from: new Date("2026-06-01T00:00:00.000+08:00"),
          to: new Date("2026-06-30T23:59:59.999+08:00"),
        };

        // 1. Household-wide batch view
        const allBatch = await queryRecordsPageWithSummary({
          householdId: f.household.id,
          currentMemberId: f.ownerMember.id,
          rangeBounds,
          importBatch: importBatch!,
          pageSize: 100,
          pageNumber: 1,
        });
        expect(allBatch.batchActiveCount).toBe(2);
        expect(allBatch.summary).toMatchObject({ totalCount: 2, expenseFen: 5500 });
        expect(allBatch.records.map((r) => r.note)).toEqual(["批次车票", "批次咖啡"]);
        // Never expose source or sourceFingerprint on RecordListItem
        for (const item of allBatch.records) {
          expect("source" in item).toBe(false);
          expect("sourceFingerprint" in item).toBe(false);
        }

        // 2. Narrowed ledger + search inside same batch: batchActiveCount stays household-wide (2)
        const narrowed = await queryRecordsPageWithSummary({
          householdId: f.household.id,
          currentMemberId: f.ownerMember.id,
          ledgerId: f.defaultLedger.id,
          rangeBounds,
          search: "咖啡",
          importBatch: importBatch!,
          pageSize: 100,
          pageNumber: 1,
        });
        expect(narrowed.batchActiveCount).toBe(2);
        expect(narrowed.summary).toMatchObject({ totalCount: 1, expenseFen: 2000 });
        expect(narrowed.records.map((r) => r.note)).toEqual(["批次咖啡"]);

        // 3. Pure-scalar banner DTO passes encodeViewData cleanly
        const banner: ImportBatchBanner = {
          draftId: importBatch!.draftId,
          source: importBatch!.source,
          completedAt: importBatch!.completedAt,
          ledgerId: importBatch!.ledgerId,
          ledgerName: importBatch!.ledgerName,
          ledgerArchivedAt: importBatch!.ledgerArchivedAt,
          importedCount: importBatch!.importedCount,
          activeCount: narrowed.batchActiveCount!,
        };
        const encoded = JSON.stringify(encodeViewData(banner));
        expect(encoded).not.toContain(f.fp1);
        expect(encoded).not.toContain(f.fp2);

        // 4. Export pre-lease validation rejects invalid/pending/foreign draft with invalid_input & ZERO quota deduction
        for (const badDraftId of [f.pendingDraft.id, f.foreignCompletedDraft.id, "missing-draft-id"]) {
          await expect(
            generateRecordExport(
              f.session,
              parseRecordExportInput({
                from: "2026-06-01",
                to: "2026-06-30",
                locale: "zh-CN",
                filters: { importDraftId: badDraftId },
              }),
            ),
          ).rejects.toSatisfy((error: unknown) => error instanceof RecordExportError && error.code === "invalid_input");
        }
        expect(await db.resourceWindow.count()).toBe(0);
        expect(await db.resourceLease.count()).toBe(0);

        // 5. Valid batch export exports ONLY matching batch transactions
        const artifact = await generateRecordExport(
          f.session,
          parseRecordExportInput({
            from: "2026-06-01",
            to: "2026-06-30",
            locale: "zh-CN",
            filters: { importDraftId: f.completedDraft.id },
          }),
        );
        artifacts.push(artifact);
        const rows = await readWorkbookNotes(artifact, f.session);
        expect(rows).toHaveLength(2);
        expect(rows.some((line) => line.includes("批次咖啡"))).toBe(true);
        expect(rows.some((line) => line.includes("批次车票"))).toBe(true);
        expect(rows.some((line) => line.includes("非本批手工记录"))).toBe(false);
        expect(rows.some((line) => line.includes("已删批次记录"))).toBe(false);
      });
    }, 30_000);

    it(`returns 404 without existence leaks on /api/household/view and /records/search (${label})`, async () => {
      const f = await createBatchFixture(encrypted);
      mockState.session = f.session;

      const encryptionPayload = encrypted ? { code: f.code!, revision: 1 } : undefined;

      async function callView(search: string) {
        return viewRoutePost(
          new Request("http://127.0.0.1:2500/api/household/view", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://127.0.0.1:2500",
              Host: "127.0.0.1:2500",
              "Sec-Fetch-Site": "same-origin",
            },
            body: JSON.stringify({
              page: "records",
              search,
              ...(encryptionPayload ? { encryption: encryptionPayload } : {}),
            }),
          }),
        );
      }

      // Invalid, pending, foreign, and multi-value importDraft -> 404 { error: "not_found" }
      for (const badSearch of [
        `mode=all&ledger=all&importDraft=${f.pendingDraft.id}`,
        `mode=all&ledger=all&importDraft=${f.foreignCompletedDraft.id}`,
        "mode=all&ledger=all&importDraft=does-not-exist",
        `mode=all&ledger=all&importDraft=${f.completedDraft.id}&importDraft=${f.completedDraft.id}`,
      ]) {
        const res = await callView(badSearch);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "not_found" });
      }

      // Valid completed draft -> 200 with pure-scalar importBatchBanner and zero fingerprints
      const okRes = await callView(`mode=all&ledger=all&importDraft=${f.completedDraft.id}`);
      expect(okRes.status).toBe(200);
      const rawJson = await okRes.text();
      expect(rawJson).toContain("importBatchBanner");
      expect(rawJson).not.toContain(f.fp1);
      expect(rawJson).not.toContain(f.fp2);

      // /records/search validates importDraft similarly
      async function callSearch(returnTo: string) {
        const form = new FormData();
        form.set("returnTo", returnTo);
        form.set("search", "咖啡");
        if (encryptionPayload) {
          form.set("__householdEncryption", JSON.stringify(encryptionPayload));
        }
        return searchRoutePost(
          new Request("http://127.0.0.1:2500/records/search", {
            method: "POST",
            headers: {
              Origin: "http://127.0.0.1:2500",
              Host: "127.0.0.1:2500",
            },
            body: form,
          }),
        );
      }

      expect((await callSearch(`/records?importDraft=${f.pendingDraft.id}`)).status).toBe(404);
      expect((await callSearch(`/records?importDraft=${f.foreignCompletedDraft.id}`)).status).toBe(404);
      expect((await callSearch(`/records?importDraft=${f.completedDraft.id}&importDraft=other`)).status).toBe(404);

      const validSearchRes = await callSearch(`/records?mode=all&ledger=all&importDraft=${f.completedDraft.id}`);
      expect(validSearchRes.status).toBe(303);
      expect(validSearchRes.headers.get("location")).toContain(`importDraft=${f.completedDraft.id}`);
    }, 30_000);
  }
});
