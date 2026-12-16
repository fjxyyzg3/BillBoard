import { describe, expect, it } from "vitest";
import { TransactionType } from "@prisma/client";
import {
  MAX_RECORD_SEARCH_LENGTH,
  buildRecordFilterWhere,
  matchesRecordFilter,
  normalizeRecordSearch,
  resolveSearchCategoryIds,
  summarizeRecordGroups,
  summarizeRecordRows,
} from "@/lib/records/filter";

describe("record filter helpers and summary", () => {
  it("enforces MAX_RECORD_SEARCH_LENGTH = 200", () => {
    expect(MAX_RECORD_SEARCH_LENGTH).toBe(200);
    expect(normalizeRecordSearch("   ")).toBeUndefined();
    expect(normalizeRecordSearch("  coffee  ")).toBe("coffee");
    expect(normalizeRecordSearch("a".repeat(200))).toBe("a".repeat(200));
    expect(() => normalizeRecordSearch("a".repeat(201))).toThrow("SEARCH_TOO_LONG");
  });

  it("matches localized category names case-insensitively", () => {
    const categories = [
      { id: "c-food", name: "Dining" },
      { id: "c-salary", name: "Salary" },
    ];
    expect(resolveSearchCategoryIds(categories, "餐饮", "zh-CN")).toEqual(["c-food"]);
    expect(resolveSearchCategoryIds(categories, "DINING", "en-US")).toEqual(["c-food"]);
    expect(resolveSearchCategoryIds(categories, undefined, "zh-CN")).toBeUndefined();
  });

  it("builds Prisma where and memory predicate with identical semantics", () => {
    const from = new Date("2026-05-01T00:00:00.000+08:00");
    const to = new Date("2026-05-31T23:59:59.999+08:00");
    const where = buildRecordFilterWhere({
      householdId: "hh-1",
      ledgerId: "ledger-1",
      memberIds: ["m-1"],
      rangeBounds: { from, to },
      type: "expense",
      categoryId: "c-food",
      amountFilter: { mode: "range", minFen: 1000, maxFen: 5000 },
      search: "meituan",
      searchCategoryIds: ["c-food"],
    });

    expect(where).toMatchObject({
      householdId: "hh-1",
      ledgerId: "ledger-1",
      deletedAt: null,
      type: TransactionType.EXPENSE,
      categoryId: "c-food",
      amountFen: { gte: 1000, lte: 5000 },
    });

    const baseRow = {
      type: TransactionType.EXPENSE,
      categoryId: "c-food",
      amountFen: 2500,
      occurredAt: new Date("2026-05-10T12:00:00.000+08:00"),
      note: "MeiTuan lunch",
      actorMemberName: "Alice",
    };

    expect(matchesRecordFilter(baseRow, {
      rangeBounds: { from, to },
      type: "expense",
      categoryId: "c-food",
      amountFilter: { mode: "range", minFen: 1000, maxFen: 5000 },
      search: "meituan",
      searchCategoryIds: [],
    })).toBe(true);

    expect(matchesRecordFilter(baseRow, {
      rangeBounds: { from, to },
      search: "alice",
      searchCategoryIds: [],
    })).toBe(true);

    expect(matchesRecordFilter({ ...baseRow, note: null }, {
      rangeBounds: { from, to },
      search: "food",
      searchCategoryIds: ["c-food"],
    })).toBe(true);

    expect(matchesRecordFilter(baseRow, {
      rangeBounds: { from, to },
      amountFilter: { mode: "exact", valueFen: 2600 },
    })).toBe(false);

    expect(matchesRecordFilter(baseRow, {
      rangeBounds: { from, to },
      type: "income",
    })).toBe(false);

    const importBatch = {
      source: "wechat_pay",
      fingerprints: new Set(["fp-1", "fp-2"]),
    };
    expect(matchesRecordFilter({ ...baseRow, source: "wechat_pay", sourceFingerprint: "fp-1" }, {
      rangeBounds: { from, to },
      importBatch,
    })).toBe(true);
    expect(matchesRecordFilter({ ...baseRow, source: "alipay", sourceFingerprint: "fp-1" }, {
      rangeBounds: { from, to },
      importBatch,
    })).toBe(false);
    expect(matchesRecordFilter({ ...baseRow, source: "wechat_pay", sourceFingerprint: "fp-other" }, {
      rangeBounds: { from, to },
      importBatch,
    })).toBe(false);
    expect(matchesRecordFilter({ ...baseRow, source: null, sourceFingerprint: null }, {
      rangeBounds: { from, to },
      importBatch,
    })).toBe(false);
  });

  it("aggregates integer fen totals from rows and groupBy results", () => {
    const rowsSummary = summarizeRecordRows([
      { type: TransactionType.EXPENSE, amountFen: 1250 },
      { type: TransactionType.EXPENSE, amountFen: 750 },
      { type: TransactionType.INCOME, amountFen: 5000 },
    ]);
    expect(rowsSummary).toEqual({
      totalCount: 3,
      expenseCount: 2,
      incomeCount: 1,
      expenseFen: 2000,
      incomeFen: 5000,
      netFen: 3000,
    });

    const groupsSummary = summarizeRecordGroups([
      { type: TransactionType.EXPENSE, _sum: { amountFen: 3200 }, _count: { _all: 4 } },
      { type: TransactionType.INCOME, _sum: { amountFen: 1000 }, _count: { _all: 1 } },
    ]);
    expect(groupsSummary).toEqual({
      totalCount: 5,
      expenseCount: 4,
      incomeCount: 1,
      expenseFen: 3200,
      incomeFen: 1000,
      netFen: -2200,
    });
  });
});
