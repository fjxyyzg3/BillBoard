import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  CategoryType,
  ImportDraftRowStatus,
  ImportRowDecision,
  PrismaClient,
  TransactionType,
} from "@prisma/client";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHouseholdCode, createKeyRing, sealKeyRing } from "@/lib/encryption/crypto";
import { runEncryptionContext } from "@/lib/encryption/request-context";
import { upsertImportCategoryMappingRule } from "@/lib/imports/category-mapping-rules";
import {
  createSuiShouJiImportDraft,
  createWechatPayImportDraft,
  getImportDraftSummary,
  saveImportDraftMappings,
  saveImportDraftMemberMappings,
  savePaymentImportDraftOwnerMember,
  setImportDraftRowDecision,
} from "@/lib/imports/drafts";
import {
  ALIPAY_SOURCE,
  CATEGORY_MAPPING_IGNORED,
  CMB_SOURCE,
  SUI_SHOU_JI_SOURCE,
  WECHAT_PAY_SOURCE,
} from "@/lib/imports/types";

if (existsSync(".env")) process.loadEnvFile(".env");
if (existsSync(".env.example")) process.loadEnvFile(".env.example");

let db: typeof import("@/lib/db").db;
const householdIds: string[] = [];
const userIds: string[] = [];

beforeAll(async () => {
  ({ db } = await import("@/lib/db"));
});

beforeEach(async () => {
  await db.resourceLease.deleteMany();
  await db.resourceWindow.deleteMany();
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

async function workbookBuffer(sheetName: string, rows: string[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) {
    sheet.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function createFixture(encrypted: boolean) {
  const [ownerUser, partnerUser] = await Promise.all([
    db.user.create({
      data: {
        email: `dedupe-owner-${randomUUID()}@example.test`,
        displayName: "Owner",
        passwordHash: "not-used",
      },
    }),
    db.user.create({
      data: {
        email: `dedupe-partner-${randomUUID()}@example.test`,
        displayName: "Partner",
        passwordHash: "not-used",
      },
    }),
  ]);
  userIds.push(ownerUser.id, partnerUser.id);

  const household = await db.household.create({
    data: {
      name: encrypted ? "Encrypted Dedupe Household" : "Plain Dedupe Household",
    },
  });
  householdIds.push(household.id);

  const [ownerMember, partnerMember] = await Promise.all([
    db.householdMember.create({
      data: { householdId: household.id, userId: ownerUser.id, memberName: "爸爸", role: "OWNER" },
    }),
    db.householdMember.create({
      data: { householdId: household.id, userId: partnerUser.id, memberName: "妈妈", role: "MEMBER" },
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

  const defaultLedger = await run(() =>
    db.ledger.create({
      data: { householdId: household.id, name: "Default", isDefault: true },
    }),
  );

  const [dining, shopping, salary] = await Promise.all([
    db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } }),
    db.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Shopping", isActive: true } }),
    db.category.findFirstOrThrow({ where: { type: CategoryType.INCOME, name: "Salary", isActive: true } }),
  ]);

  const context = {
    householdId: household.id,
    memberId: ownerMember.id,
    ledgerId: defaultLedger.id,
  };

  return {
    household,
    ownerMember,
    partnerMember,
    defaultLedger,
    dining,
    shopping,
    salary,
    session,
    context,
    run,
  };
}

describe("cross-source import dedupe two-tier scoring and recomputation", () => {
  for (const encrypted of [false, true]) {
    const label = encrypted ? "encrypted" : "unencrypted";

    it(`scores opposite-direction, channel match, credit-card exclusion, time precision, and member diffs (${label})`, async () => {
      const f = await createFixture(encrypted);

      await f.run(async () => {
        const counterparties = [
          "面包店",
          "无重合商户A",
          "无重合商户B",
          "快餐店",
          "奶茶店",
          "便捷支付",
          "小馆",
        ];
        await db.$transaction(async (tx) => {
          for (const secondaryCategory of counterparties) {
            await upsertImportCategoryMappingRule(tx, {
              householdId: f.household.id,
              source: WECHAT_PAY_SOURCE,
              transactionType: TransactionType.EXPENSE,
              primaryCategory: "商户消费",
              secondaryCategory,
              categoryId: f.dining.id,
            });
          }
        });

        // Existing transactions on 2026-06-10 (Asia/Shanghai)
        await db.transaction.createMany({
          data: [
            // 1. Opposite direction: INCOME 88.00 -> should NOT match EXPENSE 88.00
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.INCOME,
              categoryId: f.salary.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 8800,
              occurredAt: new Date("2026-06-10T04:00:00.000Z"), // 12:00 Shanghai
              note: "Bonus refund",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `opposite-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            // 2. CMB debit record 55.00 mentioning 财付通 -> matches WeChat CMB debit (high)
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 5500,
              occurredAt: new Date("2026-06-09T16:00:00.000Z"), // 2026-06-10 00:00 Shanghai (CMB date-only)
              note: "招商银行：银联快捷支付；对手信息：财付通-咖啡店",
              source: CMB_SOURCE,
              sourceFingerprint: `cmb-debit-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            // 3. CMB debit record 66.00 mentioning 财付通, tested against WeChat CMB credit card -> low
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 6600,
              occurredAt: new Date("2026-06-09T16:00:00.000Z"),
              note: "招商银行：银联快捷支付；对手信息：财付通",
              source: CMB_SOURCE,
              sourceFingerprint: `cmb-credit-check-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            // 4. Alipay same-member near time (12:05 Shanghai) 32.00 -> high
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 3200,
              occurredAt: new Date("2026-06-10T04:05:00.000Z"),
              note: "午饭",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `alipay-near-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            // 5. Alipay different-member (partner) near time 20.00 -> low
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.partnerMember.id,
              createdByMemberId: f.partnerMember.id,
              amountFen: 2000,
              occurredAt: new Date("2026-06-10T04:05:00.000Z"),
              note: "奶茶",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `alipay-partner-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            // 6. Alipay same-member far time (08:00 Shanghai vs 15:00 Shanghai) generic stopwords only 41.00 -> low
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 4100,
              occurredAt: new Date("2026-06-10T00:00:00.000Z"), // 08:00 Shanghai
              note: "银联快捷支付消费",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `alipay-far-generic-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            // 7. Manual date-only record (00:00 Shanghai) 73.00 -> high
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 7300,
              occurredAt: new Date("2026-06-09T16:00:00.000Z"), // 00:00:00 Shanghai
              note: "手工记账",
              source: null,
            },
          ],
        });

        const wechatBuffer = await workbookBuffer("Sheet1", [
          ["微信支付账单明细"],
          ["微信昵称：[爸爸]"],
          [
            "交易时间",
            "交易类型",
            "交易对方",
            "商品",
            "收/支",
            "金额(元)",
            "支付方式",
            "当前状态",
            "交易单号",
            "商户单号",
            "备注",
          ],
          ["2026-06-10 12:00:00", "商户消费", "面包店", "法棍", "支出", "88.00", "零钱", "支付成功", "WX-OPP-1", "M-1", "/"],
          ["2026-06-10 12:00:00", "商户消费", "无重合商户A", "饮品", "支出", "55.00", "招商银行储蓄卡(1234)", "支付成功", "WX-CMB-DEBIT", "M-2", "/"],
          ["2026-06-10 12:00:00", "商户消费", "无重合商户B", "糕点", "支出", "66.00", "招商银行信用卡(5678)", "支付成功", "WX-CMB-CREDIT", "M-3", "/"],
          ["2026-06-10 12:10:00", "商户消费", "快餐店", "套餐", "支出", "32.00", "零钱", "支付成功", "WX-NEAR-1", "M-4", "/"],
          ["2026-06-10 12:06:00", "商户消费", "奶茶店", "奶茶", "支出", "20.00", "零钱", "支付成功", "WX-PARTNER-1", "M-5", "/"],
          ["2026-06-10 15:00:00", "商户消费", "便捷支付", "快捷支付", "支出", "41.00", "零钱", "支付成功", "WX-FAR-1", "M-6", "/"],
          ["2026-06-10 18:30:00", "商户消费", "小馆", "晚餐", "支出", "73.00", "零钱", "支付成功", "WX-MANUAL-1", "M-7", "/"],
        ]);

        const draft = await createWechatPayImportDraft({
          buffer: wechatBuffer,
          fileName: "wechat.xlsx",
          context: f.context,
          sessionUser: f.session,
        });

        const summary = await getImportDraftSummary(draft.id, f.session);
        expect(summary.counts).toMatchObject({
          possibleDuplicate: 6,
          possibleDuplicateHigh: 3,
          possibleDuplicateLow: 3,
          ready: 1,
          importable: 4, // 1 READY + 3 low-confidence KEEP
        });

        const byAmount = new Map(summary.rows.map((row) => [row.amountFen, row]));

        // Opposite direction excluded
        expect(byAmount.get(8800)).toMatchObject({
          status: ImportDraftRowStatus.READY,
          userDecision: ImportRowDecision.KEEP,
          duplicateCandidates: [],
        });

        // CMB debit channel match -> HIGH / SKIP
        const cmbDebitRow = byAmount.get(5500)!;
        expect(cmbDebitRow.status).toBe(ImportDraftRowStatus.POSSIBLE_DUPLICATE);
        expect(cmbDebitRow.userDecision).toBe(ImportRowDecision.SKIP);
        expect(cmbDebitRow.duplicateCandidates[0]).toMatchObject({
          confidence: "high",
          channelMatched: true,
          actorMemberId: f.ownerMember.id,
          ledgerId: f.defaultLedger.id,
        });
        expect(cmbDebitRow.duplicateCandidates[0]?.reasons).toEqual(
          expect.arrayContaining(["SAME_MEMBER", "DATE_ONLY_SOURCE", "CHANNEL_MATCH"]),
        );

        // CMB credit card excluded -> LOW / KEEP
        const cmbCreditRow = byAmount.get(6600)!;
        expect(cmbCreditRow.status).toBe(ImportDraftRowStatus.POSSIBLE_DUPLICATE);
        expect(cmbCreditRow.userDecision).toBe(ImportRowDecision.KEEP);
        expect(cmbCreditRow.duplicateCandidates[0]).toMatchObject({
          confidence: "low",
        });
        expect(cmbCreditRow.duplicateCandidates[0]?.reasons).not.toContain("CHANNEL_MATCH");

        // Card digits never persisted anywhere in serialized rows
        const serializedRows = JSON.stringify(summary.rows);
        expect(serializedRows).not.toContain("1234");
        expect(serializedRows).not.toContain("5678");

        // Near time -> HIGH / SKIP
        expect(byAmount.get(3200)).toMatchObject({
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.SKIP,
        });
        expect(byAmount.get(3200)?.duplicateCandidates[0]?.confidence).toBe("high");
        expect(byAmount.get(3200)?.duplicateCandidates[0]?.reasons).toContain("TIME_CLOSE");

        // Different member -> LOW / KEEP
        expect(byAmount.get(2000)).toMatchObject({
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.KEEP,
        });
        expect(byAmount.get(2000)?.duplicateCandidates[0]?.confidence).toBe("low");
        expect(byAmount.get(2000)?.duplicateCandidates[0]?.reasons).toContain("DIFFERENT_MEMBER");

        // Far time generic stopwords -> LOW / KEEP without NOTE_SIMILAR
        expect(byAmount.get(4100)).toMatchObject({
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.KEEP,
        });
        expect(byAmount.get(4100)?.duplicateCandidates[0]?.reasons).not.toContain("NOTE_SIMILAR");
        expect(byAmount.get(4100)?.duplicateCandidates[0]?.reasons).toContain("TIME_FAR");

        // Manual midnight date-only -> HIGH / SKIP
        expect(byAmount.get(7300)).toMatchObject({
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.SKIP,
        });
        expect(byAmount.get(7300)?.duplicateCandidates[0]?.confidence).toBe("high");
        expect(byAmount.get(7300)?.duplicateCandidates[0]?.reasons).toEqual(
          expect.arrayContaining(["SAME_MEMBER", "DATE_ONLY_SOURCE", "MANUAL_RECORD"]),
        );
      });
    }, 30_000);

    it(`recomputes candidates on payment owner change preserving overrides and syncing ignored rows (${label})`, async () => {
      const f = await createFixture(encrypted);

      await f.run(async () => {
        await db.$transaction(async (tx) => {
          await upsertImportCategoryMappingRule(tx, {
            householdId: f.household.id,
            source: WECHAT_PAY_SOURCE,
            transactionType: TransactionType.EXPENSE,
            primaryCategory: "商户消费",
            secondaryCategory: "面馆",
            categoryId: f.dining.id,
          });
          await upsertImportCategoryMappingRule(tx, {
            householdId: f.household.id,
            source: WECHAT_PAY_SOURCE,
            transactionType: TransactionType.EXPENSE,
            primaryCategory: "忽略类目",
            secondaryCategory: "商店",
            categoryId: null,
          });
        });

        await db.transaction.createMany({
          data: [
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.partnerMember.id,
              createdByMemberId: f.partnerMember.id,
              amountFen: 2500,
              occurredAt: new Date("2026-06-11T04:00:00.000Z"),
              note: "Partner lunch",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `p-25-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.ownerMember.id,
              createdByMemberId: f.ownerMember.id,
              amountFen: 3500,
              occurredAt: new Date("2026-06-11T04:00:00.000Z"),
              note: "Owner lunch",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `o-35-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
            {
              householdId: f.household.id,
              ledgerId: f.defaultLedger.id,
              type: TransactionType.EXPENSE,
              categoryId: f.dining.id,
              actorMemberId: f.partnerMember.id,
              createdByMemberId: f.partnerMember.id,
              amountFen: 4500,
              occurredAt: new Date("2026-06-11T04:00:00.000Z"),
              note: "Ignored item",
              source: ALIPAY_SOURCE,
              sourceFingerprint: `p-45-${randomUUID()}`,
              sourceImportedAt: new Date(),
            },
          ],
        });

        const wechatBuffer = await workbookBuffer("Sheet1", [
          ["微信支付账单明细"],
          ["微信昵称：[爸爸]"],
          [
            "交易时间",
            "交易类型",
            "交易对方",
            "商品",
            "收/支",
            "金额(元)",
            "支付方式",
            "当前状态",
            "交易单号",
            "商户单号",
            "备注",
          ],
          ["2026-06-11 12:02:00", "商户消费", "面馆", "牛肉面", "支出", "25.00", "零钱", "支付成功", "WX-R1", "MR-1", "/"],
          ["2026-06-11 12:02:00", "商户消费", "面馆", "大碗面", "支出", "35.00", "零钱", "支付成功", "WX-R2", "MR-2", "/"],
          ["2026-06-11 12:03:00", "商户消费", "面馆", "小碗面", "支出", "35.00", "零钱", "支付成功", "WX-R3", "MR-3", "/"],
          ["2026-06-11 12:02:00", "忽略类目", "商店", "日用品", "支出", "45.00", "零钱", "支付成功", "WX-R4", "MR-4", "/"],
        ]);

        const draft = await createWechatPayImportDraft({
          buffer: wechatBuffer,
          fileName: "wechat-recompute.xlsx",
          context: f.context,
          sessionUser: f.session,
        });

        const initial = await getImportDraftSummary(draft.id, f.session);
        const row1 = initial.rows.find((row) => row.note?.includes("牛肉面"))!;
        const row2 = initial.rows.find((row) => row.note?.includes("大碗面"))!;
        const row3 = initial.rows.find((row) => row.note?.includes("小碗面"))!;
        const row4 = initial.rows.find((row) => row.note?.includes("日用品"))!;

        expect(row1).toMatchObject({ status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.KEEP });
        expect(row1.duplicateCandidates[0]?.confidence).toBe("low");
        expect(row2).toMatchObject({ status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.SKIP });
        expect(row3).toMatchObject({ status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.SKIP });
        expect(row4).toMatchObject({
          status: ImportDraftRowStatus.USER_SKIPPED,
          userDecision: ImportRowDecision.SKIP,
          skipReason: CATEGORY_MAPPING_IGNORED,
          actorMemberId: f.ownerMember.id,
        });
        expect(row4.duplicateCandidates[0]?.confidence).toBe("low");

        // User manually overrides row2 from SKIP -> KEEP
        await setImportDraftRowDecision(draft.id, row2.id, ImportRowDecision.KEEP, f.session);

        // Switch bill owner to partnerMember
        await savePaymentImportDraftOwnerMember(draft.id, f.partnerMember.id, f.session);

        const afterSwitch = await getImportDraftSummary(draft.id, f.session);
        const nextRow1 = afterSwitch.rows.find((row) => row.id === row1.id)!;
        const nextRow2 = afterSwitch.rows.find((row) => row.id === row2.id)!;
        const nextRow3 = afterSwitch.rows.find((row) => row.id === row3.id)!;
        const nextRow4 = afterSwitch.rows.find((row) => row.id === row4.id)!;

        // Row 1: partner transaction now same member -> HIGH, auto-flipped KEEP -> SKIP
        expect(nextRow1.actorMemberId).toBe(f.partnerMember.id);
        expect(nextRow1.duplicateCandidates[0]?.confidence).toBe("high");
        expect(nextRow1.userDecision).toBe(ImportRowDecision.SKIP);

        // Row 2: manual override KEEP preserved even as confidence changed HIGH -> LOW
        expect(nextRow2.actorMemberId).toBe(f.partnerMember.id);
        expect(nextRow2.duplicateCandidates[0]?.confidence).toBe("low");
        expect(nextRow2.userDecision).toBe(ImportRowDecision.KEEP);

        // Row 3: unmodified HIGH (SKIP) -> LOW (KEEP)
        expect(nextRow3.actorMemberId).toBe(f.partnerMember.id);
        expect(nextRow3.duplicateCandidates[0]?.confidence).toBe("low");
        expect(nextRow3.userDecision).toBe(ImportRowDecision.KEEP);

        // Row 4: CATEGORY_MAPPING_IGNORED synced actorMemberId + candidates to HIGH while staying USER_SKIPPED
        expect(nextRow4).toMatchObject({
          actorMemberId: f.partnerMember.id,
          status: ImportDraftRowStatus.USER_SKIPPED,
          userDecision: ImportRowDecision.SKIP,
          skipReason: CATEGORY_MAPPING_IGNORED,
        });
        expect(nextRow4.duplicateCandidates[0]?.confidence).toBe("high");

        // Restore ignored category mapping -> row 4 becomes POSSIBLE_DUPLICATE with HIGH default SKIP
        await saveImportDraftMappings(
          draft.id,
          [{ mappingKey: nextRow4.mappingKey!, categoryId: f.shopping.id }],
          f.session,
        );
        const afterRestore = await getImportDraftSummary(draft.id, f.session);
        const restoredRow4 = afterRestore.rows.find((row) => row.id === row4.id)!;
        expect(restoredRow4).toMatchObject({
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.SKIP,
          categoryId: f.shopping.id,
        });
      });
    }, 30_000);

    it(`recomputes candidates on SuiShouJi member mapping change and handles legacy candidates (${label})`, async () => {
      const f = await createFixture(encrypted);

      await f.run(async () => {
        await db.$transaction(async (tx) => {
          await upsertImportCategoryMappingRule(tx, {
            householdId: f.household.id,
            source: SUI_SHOU_JI_SOURCE,
            transactionType: TransactionType.EXPENSE,
            primaryCategory: "餐饮",
            secondaryCategory: "午餐",
            categoryId: f.dining.id,
          });
        });

        await db.transaction.create({
          data: {
            householdId: f.household.id,
            ledgerId: f.defaultLedger.id,
            type: TransactionType.EXPENSE,
            categoryId: f.dining.id,
            actorMemberId: f.partnerMember.id,
            createdByMemberId: f.partnerMember.id,
            amountFen: 1800,
            occurredAt: new Date("2026-06-12T04:05:00.000Z"),
            note: "Existing lunch",
            source: ALIPAY_SOURCE,
            sourceFingerprint: `ssj-partner-${randomUUID()}`,
            sourceImportedAt: new Date(),
          },
        });

        const ssjBuffer = await workbookBuffer("支出", [
          ["交易类型", "日期", "一级分类", "二级分类", "账户1", "账户币种", "金额", "成员", "商家", "记账人", "备注"],
          ["支出", "2026-06-12 12:08:00", "餐饮", "午餐", "现金", "CNY", "18.00", "外部配偶", "食堂", "外部配偶", "工作餐"],
        ]);

        const draft = await createSuiShouJiImportDraft({
          buffer: ssjBuffer,
          fileName: "ssj-member-recompute.xlsx",
          context: f.context,
          sessionUser: f.session,
        });

        // Initially external name falls back to ownerMember -> LOW / KEEP
        const before = await getImportDraftSummary(draft.id, f.session);
        expect(before.rows[0]).toMatchObject({
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.KEEP,
        });
        expect(before.rows[0]?.duplicateCandidates[0]?.confidence).toBe("low");

        // Map "外部配偶" to partnerMember -> recomputes to HIGH / SKIP
        await saveImportDraftMemberMappings(
          draft.id,
          [{ externalName: "外部配偶", memberId: f.partnerMember.id }],
          f.session,
        );

        const after = await getImportDraftSummary(draft.id, f.session);
        expect(after.rows[0]).toMatchObject({
          actorMemberId: f.partnerMember.id,
          status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          userDecision: ImportRowDecision.SKIP,
        });
        expect(after.rows[0]?.duplicateCandidates[0]?.confidence).toBe("high");

        // Legacy candidate without confidence field is conservatively treated as high
        await db.importDraftRow.update({
          where: { id: after.rows[0]!.id },
          data: {
            duplicateCandidates: [
              {
                id: "legacy-candidate-id",
                amountFen: 1800,
                categoryId: f.dining.id,
                occurredAt: "2026-06-12T04:05:00.000Z",
                source: ALIPAY_SOURCE,
                type: TransactionType.EXPENSE,
              },
            ],
          },
        });

        const legacySummary = await getImportDraftSummary(draft.id, f.session);
        expect(legacySummary.counts.possibleDuplicateHigh).toBe(1);
        expect(legacySummary.counts.possibleDuplicateLow).toBe(0);
      });
    }, 30_000);
  }
});
