import { randomUUID } from "node:crypto";
import {
  CategoryType,
  ImportDraftRowStatus,
  ImportDraftStatus,
  ImportRowDecision,
  PrismaClient,
  TransactionType,
} from "@prisma/client";
import ExcelJS from "exceljs";
import { expect, test, type Page } from "./fixtures";

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function createSafeTestDatabaseClient() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("E2E fixtures must not run with NODE_ENV=production");
  }
  const parsedUrl = new URL(requireEnv("DATABASE_URL"));
  const databaseName = parsedUrl.pathname.replace(/^\//, "");
  const hostIsLocal = parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost";
  if (!hostIsLocal || !/(?:dev|test)/i.test(databaseName)) {
    throw new Error("Refusing to create E2E fixtures in a non-dev/test database");
  }
  return new PrismaClient();
}

async function logIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("邮箱").fill(requireEnv("SEED_USER_A_EMAIL"));
  await page.getByLabel("密码").fill(requireEnv("SEED_USER_A_PASSWORD"));
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function getSeededHouseholdContext(prisma: PrismaClient) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email: requireEnv("SEED_USER_A_EMAIL") },
    include: { householdMember: true },
  });
  const member = user.householdMember.find((entry) => entry.leftAt === null);
  if (!member) throw new Error("Seeded user must belong to an active household");
  const spouse = await prisma.householdMember.findFirstOrThrow({
    where: { householdId: member.householdId, id: { not: member.id }, leftAt: null },
  });
  const defaultLedger = await prisma.ledger.findFirstOrThrow({
    where: { householdId: member.householdId, isDefault: true, archivedAt: null },
  });
  const [dining, shopping, salary] = await Promise.all([
    prisma.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Dining", isActive: true } }),
    prisma.category.findFirstOrThrow({ where: { type: CategoryType.EXPENSE, name: "Shopping", isActive: true } }),
    prisma.category.findFirstOrThrow({ where: { type: CategoryType.INCOME, name: "Salary", isActive: true } }),
  ]);
  return { householdId: member.householdId, member, spouse, defaultLedger, dining, shopping, salary };
}

async function buildWechatBuffer(rows: string[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");
  sheet.addRows(rows);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("records page batch edit enforces mixed-direction and archived guards while respecting amount masking", async ({ page }) => {
  const prisma = createSafeTestDatabaseClient();
  const createdLedgerIds: string[] = [];

  try {
    const ctx = await getSeededHouseholdContext(prisma);
    const [travelLedger, archivedLedger] = await Promise.all([
      prisma.ledger.create({ data: { householdId: ctx.householdId, name: "E2E旅行账本", isDefault: false } }),
      prisma.ledger.create({
        data: {
          householdId: ctx.householdId,
          name: "E2E归档账本",
          isDefault: false,
          archivedAt: new Date("2026-01-01T00:00:00Z"),
        },
      }),
    ]);
    createdLedgerIds.push(travelLedger.id, archivedLedger.id);

    const now = new Date();
    const [expA, expB, incC, archivedD] = await Promise.all([
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 2350,
          occurredAt: new Date(now.getTime() - 3 * 60_000),
          note: "批量支出A",
        },
      }),
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 4650,
          occurredAt: new Date(now.getTime() - 2 * 60_000),
          note: "批量支出B",
        },
      }),
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.INCOME,
          categoryId: ctx.salary.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 10000,
          occurredAt: new Date(now.getTime() - 60_000),
          note: "批量收入C",
        },
      }),
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: archivedLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 1500,
          occurredAt: new Date(now.getTime() - 4 * 60_000),
          note: "归档只读D",
        },
      }),
    ]);

    await logIn(page);
    await page.goto("/records?mode=all&ledger=all");

    // Verify amount masking in batch edit mode
    await page.getByTestId("desktop-amount-visibility-toggle").click();
    await page.getByRole("button", { name: "批量修改", exact: true }).click();
    const expARow = page.locator('[data-testid="records-batch-row"]', { hasText: "批量支出A" });
    await expect(expARow).toContainText("••••");
    await expect(expARow).not.toContainText("23.50");
    await page.getByTestId("desktop-amount-visibility-toggle").click();
    await expect(expARow).toContainText("23.50");

    // Archived row is disabled and excluded from select-all
    const archivedRow = page.locator('[data-testid="records-batch-row"]', { hasText: "归档只读D" });
    await expect(archivedRow).toHaveAttribute("data-archived", "true");
    await expect(archivedRow).toContainText("归档账本只读");
    await expect(archivedRow.locator('input[type="checkbox"]')).toBeDisabled();

    // Select all editable rows (2 expenses + 1 income = 3) -> mixed direction disables category
    await page.getByTestId("records-batch-select-all").click();
    await expect(page.getByTestId("records-batch-selected-count")).toContainText("已选 3 笔");
    await page.getByTestId("records-batch-open").click();
    await expect(page.getByTestId("records-batch-category")).toBeDisabled();
    await expect(page.getByTestId("records-batch-mixed-hint")).toBeVisible();
    await page.getByRole("button", { name: "关闭", exact: true }).click();

    // Clear and select only the 2 expenses -> category enabled, apply category + member + ledger
    await page.getByTestId("records-batch-clear").click();
    await expARow.click();
    await page.locator('[data-testid="records-batch-row"]', { hasText: "批量支出B" }).click();
    await expect(page.getByTestId("records-batch-selected-count")).toContainText("已选 2 笔");

    await page.getByTestId("records-batch-open").click();
    await expect(page.getByTestId("records-batch-category")).toBeEnabled();
    await page.getByTestId("records-batch-category").selectOption(ctx.shopping.id);
    await page.getByTestId("records-batch-member").selectOption(ctx.spouse.id);
    await page.getByTestId("records-batch-ledger").selectOption(travelLedger.id);
    await expect(page.getByTestId("records-batch-preview")).toContainText("将修改 2 笔记录");
    await page.getByTestId("records-batch-confirm").click();

    await expect(page.getByTestId("records-batch-success")).toContainText("已批量修改 2 笔记录");

    const updated = await prisma.transaction.findMany({
      where: { id: { in: [expA.id, expB.id, incC.id, archivedD.id] } },
    });
    const byId = new Map(updated.map((row) => [row.id, row]));
    expect(byId.get(expA.id)).toMatchObject({
      categoryId: ctx.shopping.id,
      actorMemberId: ctx.spouse.id,
      ledgerId: travelLedger.id,
    });
    expect(byId.get(expB.id)).toMatchObject({
      categoryId: ctx.shopping.id,
      actorMemberId: ctx.spouse.id,
      ledgerId: travelLedger.id,
    });
    expect(byId.get(incC.id)?.ledgerId).toBe(ctx.defaultLedger.id);
    expect(byId.get(archivedD.id)?.ledgerId).toBe(archivedLedger.id);
  } finally {
    await prisma.transaction.deleteMany({ where: { ledgerId: { in: createdLedgerIds } } });
    await prisma.ledgerAuditLog.deleteMany({ where: { ledgerId: { in: createdLedgerIds } } });
    await prisma.ledger.deleteMany({ where: { id: { in: createdLedgerIds } } });
    await prisma.$disconnect();
  }
});

test("import review shows inline two-tier duplicate diff, respects amount masking, and recomputes on owner change", async ({ page }) => {
  const prisma = createSafeTestDatabaseClient();

  try {
    const ctx = await getSeededHouseholdContext(prisma);
    await prisma.importCategoryMapping.upsert({
      where: {
        household_source_type_primary_secondary: {
          householdId: ctx.householdId,
          source: "wechat_pay",
          transactionType: TransactionType.EXPENSE,
          primaryCategory: "商户消费",
          secondaryCategory: "测试面馆",
        },
      },
      update: { categoryId: ctx.dining.id },
      create: {
        householdId: ctx.householdId,
        source: "wechat_pay",
        transactionType: TransactionType.EXPENSE,
        primaryCategory: "商户消费",
        secondaryCategory: "测试面馆",
        categoryId: ctx.dining.id,
      },
    });

    await prisma.transaction.createMany({
      data: [
        {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 4400,
          occurredAt: new Date("2026-06-18T04:00:00.000Z"), // 12:00 Shanghai
          note: "支付宝牛肉面",
          source: "alipay",
          sourceFingerprint: `e2e-dedupe-a-${randomUUID()}`,
          sourceImportedAt: new Date(),
        },
        {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.spouse.id,
          createdByMemberId: ctx.spouse.id,
          amountFen: 5500,
          occurredAt: new Date("2026-06-18T04:00:00.000Z"), // 12:00 Shanghai
          note: "配偶排骨面",
          source: "alipay",
          sourceFingerprint: `e2e-dedupe-b-${randomUUID()}`,
          sourceImportedAt: new Date(),
        },
      ],
    });

    const buffer = await buildWechatBuffer([
      ["微信支付账单明细"],
      ["起始时间：[2026-06-18 00:00:00] 终止时间：[2026-06-18 23:59:59]"],
      ["交易时间", "交易类型", "交易对方", "商品", "收/支", "金额(元)", "支付方式", "当前状态", "交易单号", "商户单号", "备注"],
      ["2026-06-18 12:05:00", "商户消费", "测试面馆", "牛肉面", "支出", "44.00", "零钱", "支付成功", `WX-E2E-1-${randomUUID()}`, "M1", "/"],
      ["2026-06-18 12:05:00", "商户消费", "测试面馆", "排骨面", "支出", "55.00", "零钱", "支付成功", `WX-E2E-2-${randomUUID()}`, "M2", "/"],
    ]);

    await logIn(page);
    await page.goto("/records/import");
    await page.getByLabel("微信支付").check();
    await page.locator('input[name="file"]').setInputFiles({
      name: "wechat-dedupe.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer,
    });
    await page.getByRole("button", { name: "上传并解析" }).click();
    await expect(page).toHaveURL(/\/records\/import\?draft=/);

    // Summary shows high/low duplicate breakdown
    await expect(page.getByText("高度 1 · 低度 1")).toBeVisible();

    const row44 = page.locator('[data-testid="import-review-row"]', { hasText: "牛肉面" });
    const row55 = page.locator('[data-testid="import-review-row"]', { hasText: "排骨面" });

    // Inline candidate cards visible directly without opening <details>
    await expect(row44).toContainText("高度疑似重复");
    await expect(row44.getByTestId("import-duplicate-candidate")).toContainText("同成员");
    await expect(row44.getByTestId("import-duplicate-candidate")).toContainText("支付宝牛肉面");
    await expect(row44.getByLabel("不导入", { exact: true })).toBeChecked();

    await expect(row55).toContainText("低度疑似重复");
    await expect(row55.getByTestId("import-duplicate-candidate")).toContainText("不同成员");
    await expect(row55.getByLabel("导入", { exact: true })).toBeChecked();

    // Global amount hiding masks candidate card amounts
    await page.getByTestId("desktop-amount-visibility-toggle").click();
    await expect(row44.getByTestId("import-duplicate-candidate")).toContainText("••••");
    await expect(row44.getByTestId("import-duplicate-candidate")).not.toContainText("44.00");
    await page.getByTestId("desktop-amount-visibility-toggle").click();

    // Switch bill owner member to spouse -> recomputes confidence and flips default decisions
    await page.locator('select[name="ownerMemberId"]').selectOption(ctx.spouse.id);
    await page.getByRole("button", { name: "保存成员", exact: true }).click();

    await expect(row44).toContainText("低度疑似重复");
    await expect(row44.getByLabel("导入", { exact: true })).toBeChecked();
    await expect(row55).toContainText("高度疑似重复");
    await expect(row55.getByLabel("不导入", { exact: true })).toBeChecked();
  } finally {
    const uploadedDraftId = new URL(page.url()).searchParams.get("draft");
    if (uploadedDraftId) {
      await prisma.importDraft.deleteMany({ where: { id: uploadedDraftId } });
    }
    await prisma.$disconnect();
  }
});

test("import history manages pending drafts, drills into completed batch records, chains batch edit & export, and 404s invalid batches", async ({ page }) => {
  const prisma = createSafeTestDatabaseClient();
  const createdLedgerIds: string[] = [];

  try {
    const ctx = await getSeededHouseholdContext(prisma);
    await prisma.importDraft.deleteMany({ where: { householdId: ctx.householdId } });
    const archivedLedger = await prisma.ledger.create({
      data: {
        householdId: ctx.householdId,
        name: "E2E历史归档账本",
        isDefault: false,
        archivedAt: new Date("2026-01-01T00:00:00Z"),
      },
    });
    createdLedgerIds.push(archivedLedger.id);

    const pendingActive = await prisma.importDraft.create({
      data: {
        householdId: ctx.householdId,
        ledgerId: ctx.defaultLedger.id,
        createdByMemberId: ctx.member.id,
        source: "alipay",
        status: ImportDraftStatus.PENDING,
        fileName: "alipay.csv",
      },
    });
    const pendingBlocked = await prisma.importDraft.create({
      data: {
        householdId: ctx.householdId,
        ledgerId: archivedLedger.id,
        createdByMemberId: ctx.member.id,
        source: "cmb",
        status: ImportDraftStatus.PENDING,
        fileName: "cmb.pdf",
      },
    });

    const fp1 = `hist-e2e-fp-1-${randomUUID()}`;
    const fp2 = `hist-e2e-fp-2-${randomUUID()}`;
    const completedDraft = await prisma.importDraft.create({
      data: {
        householdId: ctx.householdId,
        ledgerId: ctx.defaultLedger.id,
        createdByMemberId: ctx.member.id,
        source: "wechat_pay",
        status: ImportDraftStatus.COMPLETED,
        completedAt: new Date("2026-06-15T08:00:00Z"),
        fileName: "wechat_pay.xlsx",
      },
    });
    await prisma.importDraftRow.createMany({
      data: [
        { draftId: completedDraft.id, rowNumber: 1, status: ImportDraftRowStatus.READY, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp1 },
        { draftId: completedDraft.id, rowNumber: 2, status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.KEEP, sourceFingerprint: fp2 },
        { draftId: completedDraft.id, rowNumber: 3, status: ImportDraftRowStatus.POSSIBLE_DUPLICATE, userDecision: ImportRowDecision.SKIP },
      ],
    });

    const now = new Date();
    const [batchTx1, batchTx2] = await Promise.all([
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 1800,
          occurredAt: new Date(now.getTime() - 120_000),
          note: "历史批次一",
          source: "wechat_pay",
          sourceFingerprint: fp1,
          sourceImportedAt: new Date("2026-06-15T08:00:00Z"),
        },
      }),
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 2900,
          occurredAt: new Date(now.getTime() - 60_000),
          note: "历史批次二",
          source: "wechat_pay",
          sourceFingerprint: fp2,
          sourceImportedAt: new Date("2026-06-15T08:00:00Z"),
        },
      }),
      prisma.transaction.create({
        data: {
          householdId: ctx.householdId,
          ledgerId: ctx.defaultLedger.id,
          type: TransactionType.EXPENSE,
          categoryId: ctx.dining.id,
          actorMemberId: ctx.member.id,
          createdByMemberId: ctx.member.id,
          amountFen: 7700,
          occurredAt: new Date(now.getTime() - 30_000),
          note: "批次外手工记录",
          source: null,
        },
      }),
    ]);

    await logIn(page);

    // 1. /records/import empty state shows pending previews and Import History link
    await page.goto("/records/import");
    await expect(page.getByTestId("import-pending-previews")).toBeVisible();
    await expect(page.getByTestId("import-pending-preview-item")).toHaveCount(2);
    await page.getByRole("link", { name: "导入历史", exact: true }).click();
    await expect(page).toHaveURL(/\/records\/import\/history$/);

    // 2. Discard blocked pending draft with confirmation
    const blockedCard = page.locator(`[data-testid="import-history-pending-item"][data-draft-id="${pendingBlocked.id}"]`);
    await expect(blockedCard).toContainText("目标账本已归档");
    await blockedCard.getByRole("button", { name: "放弃草稿", exact: true }).click();
    await blockedCard.getByRole("button", { name: "确认放弃", exact: true }).click();
    await expect(blockedCard).toHaveCount(0);
    expect(await prisma.importDraft.findUnique({ where: { id: pendingBlocked.id } })).toBeNull();

    // 3. Completed batch card shows conserved counts, no discard button, and drills into /records
    const completedCard = page.locator(`[data-testid="import-history-completed-item"][data-draft-id="${completedDraft.id}"]`);
    await expect(completedCard).toBeVisible();
    await expect(completedCard.getByRole("button", { name: /放弃|删除/ })).toHaveCount(0);
    await completedCard.getByRole("link", { name: "查看入账记录", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/records\\?.*importDraft=${completedDraft.id}`));

    // 4. Batch view shows banner and excludes non-batch transactions
    await expect(page.getByTestId("records-import-batch-banner")).toContainText("原始入账 2 笔 · 全家庭当前有效 2 笔");
    await expect(page.getByText("历史批次一")).toBeVisible();
    await expect(page.getByText("历史批次二")).toBeVisible();
    await expect(page.getByText("批次外手工记录")).toHaveCount(0);

    // 5. Chain batch edit within batch view
    await page.getByRole("button", { name: "批量修改", exact: true }).click();
    await page.getByTestId("records-batch-select-all").click();
    await page.getByTestId("records-batch-open").click();
    await page.getByTestId("records-batch-category").selectOption(ctx.shopping.id);
    await page.getByTestId("records-batch-confirm").click();
    await expect(page.getByTestId("records-batch-success")).toContainText("已批量修改 2 笔记录");
    const updatedBatch = await prisma.transaction.findMany({ where: { id: { in: [batchTx1.id, batchTx2.id] } } });
    expect(updatedBatch.every((tx) => tx.categoryId === ctx.shopping.id)).toBe(true);

    // 6. Export panel includes the import batch filter and downloads HTTP 200 workbook
    await page.getByTestId("records-export-button").click();
    await expect(page.getByTestId("records-export-apply-filters")).toBeChecked();
    await expect(page.getByTestId("records-export-filters")).toContainText("导入批次");
    const exportResponsePromise = page.waitForResponse(
      (res) => res.url().includes("/api/records/export") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "下载 Excel", exact: true }).click();
    const exportResponse = await exportResponsePromise;
    expect(exportResponse.status()).toBe(200);
    expect(exportResponse.headers()["content-type"]).toContain("spreadsheetml");

    // 7. Exit batch view restores unrelated records
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByTestId("records-exit-import-batch").click();
    await expect(page).not.toHaveURL(/importDraft=/);
    await expect(page.getByText("批次外手工记录")).toBeVisible();

    // 8. Pending draft ID on /records?importDraft= triggers 404 without revealing records
    await page.goto(`/records?mode=all&ledger=all&importDraft=${pendingActive.id}`);
    await expect(page.getByRole("heading", { name: "404", exact: true })).toBeVisible();
    await expect(page.getByText("历史批次一")).toHaveCount(0);
    await expect(page.getByText("批次外手工记录")).toHaveCount(0);
  } finally {
    await prisma.importDraft.deleteMany({ where: { ledgerId: { in: createdLedgerIds } } });
    await prisma.ledger.deleteMany({ where: { id: { in: createdLedgerIds } } });
    await prisma.$disconnect();
  }
});
