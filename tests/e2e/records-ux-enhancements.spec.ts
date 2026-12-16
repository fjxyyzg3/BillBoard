import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import { clearTransactions } from "./db-cleanup";
import { expect, test, type Page } from "./fixtures";

const prefix = "E2E UX ";
const createdLedgerNames: string[] = [];

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function client() {
  const url = new URL(env("DATABASE_URL"));
  if (
    process.env.NODE_ENV === "production" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    !/dev|test/i.test(url.pathname)
  ) {
    throw new Error("E2E UX fixtures require a local dev/test database");
  }
  return new PrismaClient();
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("邮箱", { exact: true }).fill(env("SEED_USER_A_EMAIL"));
  await page.getByLabel("密码", { exact: true }).fill(env("SEED_USER_A_PASSWORD"));
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/home$/, { timeout: 15_000 });
}

test.beforeEach(async () => {
  await clearTransactions();
});

test.afterEach(async () => {
  await clearTransactions();
  const prisma = client();
  try {
    await prisma.resourceLease.deleteMany({ where: { kind: "export" } });
    await prisma.resourceWindow.deleteMany({ where: { kind: "export" } });
    if (createdLedgerNames.length > 0) {
      await prisma.ledger.deleteMany({ where: { name: { in: createdLedgerNames.splice(0) } } });
    }
  } finally {
    await prisma.$disconnect();
  }
});

test("shows cross-page records summary and supports filtered Excel export with full-export toggle", async ({ page }) => {
  const prisma = client();
  try {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: env("SEED_USER_A_EMAIL") },
      select: { householdMember: { where: { leftAt: null }, take: 1 } },
    });
    const member = user.householdMember[0]!;
    const defaultLedger = await prisma.ledger.findFirstOrThrow({
      where: { householdId: member.householdId, isDefault: true },
    });
    const dining = await prisma.category.findFirstOrThrow({ where: { name: "Dining", type: "EXPENSE" } });
    const salary = await prisma.category.findFirstOrThrow({ where: { name: "Salary", type: "INCOME" } });

    await prisma.transaction.createMany({
      data: [
        {
          householdId: member.householdId,
          ledgerId: defaultLedger.id,
          actorMemberId: member.id,
          createdByMemberId: member.id,
          categoryId: dining.id,
          type: "EXPENSE",
          amountFen: 4500,
          occurredAt: new Date("2026-10-10T04:00:00Z"),
          note: "咖啡拿铁",
        },
        {
          householdId: member.householdId,
          ledgerId: defaultLedger.id,
          actorMemberId: member.id,
          createdByMemberId: member.id,
          categoryId: dining.id,
          type: "EXPENSE",
          amountFen: 5500,
          occurredAt: new Date("2026-10-11T04:00:00Z"),
          note: "午饭面条",
        },
        {
          householdId: member.householdId,
          ledgerId: defaultLedger.id,
          actorMemberId: member.id,
          createdByMemberId: member.id,
          categoryId: salary.id,
          type: "INCOME",
          amountFen: 30000,
          occurredAt: new Date("2026-10-12T04:00:00Z"),
          note: "兼职收入",
        },
      ],
    });
  } finally {
    await prisma.$disconnect();
  }

  await login(page);
  await page.goto("/records?ledger=all&mode=custom&start=2026-10-01&end=2026-10-31");

  const summaryBar = page.getByTestId("records-summary-bar");
  await expect(summaryBar.getByTestId("records-summary-count")).toContainText("3");
  await expect(summaryBar.getByTestId("records-summary-expense")).toContainText("100.00");
  await expect(summaryBar.getByTestId("records-summary-income")).toContainText("300.00");
  await expect(summaryBar.getByTestId("records-summary-net")).toContainText("+¥200.00");

  // Search for 咖啡 and verify summary narrows to matching record only.
  await page.getByPlaceholder("备注、分类或记账人").fill("咖啡");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(summaryBar.getByTestId("records-summary-count")).toContainText("1");
  await expect(summaryBar.getByTestId("records-summary-expense")).toContainText("45.00");

  // Open export dialog: filters should be checked by default and export only matching row.
  await page.getByTestId("records-export-button").click();
  const dialog = page.getByRole("dialog", { name: "导出账目", exact: true });
  const applyFilters = dialog.getByTestId("records-export-apply-filters");
  await expect(applyFilters).toBeChecked();
  await expect(dialog).toContainText("咖啡");

  const [filteredDownload] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "下载 Excel", exact: true }).click(),
  ]);
  const filteredWorkbook = new ExcelJS.Workbook();
  await filteredWorkbook.xlsx.load(await readFile((await filteredDownload.path())!));
  expect(filteredWorkbook.worksheets[0].rowCount).toBe(2);
  expect(filteredWorkbook.worksheets[0].getRow(2).getCell(7).value).toBe(4500);

  // Uncheck filters and export full range (all 3 rows).
  await applyFilters.uncheck();
  const [fullDownload] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "下载 Excel", exact: true }).click(),
  ]);
  const fullWorkbook = new ExcelJS.Workbook();
  await fullWorkbook.xlsx.load(await readFile((await fullDownload.path())!));
  expect(fullWorkbook.worksheets[0].rowCount).toBe(4);
});

test("copies a historical record from archived ledger to /add, strips copyFrom, and saves as fresh manual entry", async ({ page }) => {
  const archivedName = `${prefix}归档-${randomUUID().slice(0, 6)}`;
  createdLedgerNames.push(archivedName);

  const prisma = client();
  try {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: env("SEED_USER_A_EMAIL") },
      select: { householdMember: { where: { leftAt: null }, take: 1 } },
    });
    const member = user.householdMember[0]!;
    const archivedLedger = await prisma.ledger.create({
      data: { householdId: member.householdId, name: archivedName, archivedAt: new Date() },
    });
    const dining = await prisma.category.findFirstOrThrow({ where: { name: "Dining", type: "EXPENSE" } });
    await prisma.transaction.create({
      data: {
        householdId: member.householdId,
        ledgerId: archivedLedger.id,
        actorMemberId: member.id,
        createdByMemberId: member.id,
        categoryId: dining.id,
        type: "EXPENSE",
        amountFen: 2850,
        occurredAt: new Date("2026-10-15T04:00:00Z"),
        note: "早餐豆浆油条",
        source: "wechat_pay",
        sourceFingerprint: `copy-e2e-${randomUUID()}`,
      },
    });
  } finally {
    await prisma.$disconnect();
  }

  await login(page);
  await page.goto("/records?ledger=all&mode=custom&start=2026-10-01&end=2026-10-31");
  await page.getByRole("link", { name: /早餐豆浆油条/ }).click();

  const copyBtn = page.getByTestId("copy-record-button");
  await expect(copyBtn).toBeEnabled();
  await copyBtn.click();

  await expect(page).toHaveURL(/\/add\?/);
  // copyFrom must be stripped after consumption and URL must never contain plaintext amount or note.
  await expect(page).not.toHaveURL(/copyFrom=/);
  expect(page.url()).not.toContain("28.50");
  expect(page.url()).not.toContain("早餐");

  const amountInput = page.getByLabel("金额", { exact: true });
  await expect(amountInput).toHaveValue("28.50");
  await expect(page.getByLabel("备注", { exact: true })).toHaveValue("早餐豆浆油条");

  // Modify amount, refresh, verify user edit is NOT overwritten by stale copyFrom.
  await amountInput.fill("31.00");
  await page.reload();
  await expect(page.getByLabel("金额", { exact: true })).toHaveValue("31.00");

  await page.getByRole("button", { name: "保存记录", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "记录已保存" })).toBeVisible();

  const verifyPrisma = client();
  try {
    const saved = await verifyPrisma.transaction.findFirst({
      where: { amountFen: 3100, note: "早餐豆浆油条", deletedAt: null },
    });
    expect(saved).not.toBeNull();
    expect(saved?.source).toBeNull();
    expect(saved?.sourceFingerprint).toBeNull();
  } finally {
    await verifyPrisma.$disconnect();
  }
});

test("toggles global read-only amount hiding, persists across refresh, keeps inputs editable, and resets after sign-out", async ({ page }) => {
  const prisma = client();
  try {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: env("SEED_USER_A_EMAIL") },
      select: { householdMember: { where: { leftAt: null }, take: 1 } },
    });
    const member = user.householdMember[0]!;
    const defaultLedger = await prisma.ledger.findFirstOrThrow({
      where: { householdId: member.householdId, isDefault: true },
    });
    const dining = await prisma.category.findFirstOrThrow({ where: { name: "Dining", type: "EXPENSE" } });
    await prisma.transaction.create({
      data: {
        householdId: member.householdId,
        ledgerId: defaultLedger.id,
        actorMemberId: member.id,
        createdByMemberId: member.id,
        categoryId: dining.id,
        type: "EXPENSE",
        amountFen: 6789,
        occurredAt: new Date(),
        note: "隐私测试消费",
      },
    });
  } finally {
    await prisma.$disconnect();
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);

  await expect(page.getByTestId("summary-grid")).toContainText("67.89");
  const toggle = page.getByTestId("desktop-amount-visibility-toggle");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("summary-grid")).toContainText("••••");
  await expect(page.getByTestId("summary-grid")).not.toContainText("67.89");

  // Persists across reload and navigation to /records.
  await page.reload();
  await expect(page.getByTestId("summary-grid")).toContainText("••••");
  await expect(page.getByTestId("summary-grid")).not.toContainText("67.89");

  await page.goto("/records");
  await expect(page.getByTestId("records-summary-bar")).toContainText("••••");
  await expect(page.getByTestId("records-summary-bar")).not.toContainText("67.89");

  // Active amount input on /add stays editable plaintext while hidden mode is active.
  await page.goto("/add");
  const amountInput = page.getByLabel("金额", { exact: true });
  await amountInput.fill("12.34");
  await expect(amountInput).toHaveValue("12.34");

  // Sign out and sign back in: amount hiding resets to visible.
  await page.goto("/account");
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });

  await login(page);
  await expect(page.getByTestId("desktop-amount-visibility-toggle")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("summary-grid")).toContainText("67.89");
});
