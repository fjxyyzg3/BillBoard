import { describe, expect, it } from "vitest";
import {
  sanitizeAppEventMetadata,
  sanitizeAppEventPath,
  sanitizeAppEventSummary,
} from "@/lib/ops/event-metadata";
import {
  MAX_BATCH_UPDATE_TRANSACTIONS,
  parseBatchUpdateTransactionsInput,
} from "@/lib/transactions/batch-update-transactions";

describe("parseBatchUpdateTransactionsInput", () => {
  it("parses deduplicated transaction IDs and any combination of patch fields", () => {
    const parsed = parseBatchUpdateTransactionsInput({
      transactionIds: ["tx-1", "tx-2", "tx-1"],
      categoryId: "cat-1",
      actorMemberId: "mem-1",
      targetLedgerId: "led-1",
    });

    expect(parsed).toEqual({
      transactionIds: ["tx-1", "tx-2"],
      categoryId: "cat-1",
      actorMemberId: "mem-1",
      targetLedgerId: "led-1",
    });
  });

  it("allows single-field patches and strips empty optional strings", () => {
    expect(
      parseBatchUpdateTransactionsInput({
        transactionIds: ["tx-1"],
        categoryId: "  ",
        actorMemberId: "mem-2",
        targetLedgerId: "",
      }),
    ).toEqual({
      transactionIds: ["tx-1"],
      actorMemberId: "mem-2",
    });
  });

  it("rejects empty transaction list or more than 100 unique transactions", () => {
    expect(() =>
      parseBatchUpdateTransactionsInput({
        transactionIds: [],
        categoryId: "cat-1",
      }),
    ).toThrow();

    const tooMany = Array.from(
      { length: MAX_BATCH_UPDATE_TRANSACTIONS + 1 },
      (_, index) => `tx-${index + 1}`,
    );
    expect(() =>
      parseBatchUpdateTransactionsInput({
        transactionIds: tooMany,
        categoryId: "cat-1",
      }),
    ).toThrow();
  });

  it("rejects requests with no fields to update", () => {
    expect(() =>
      parseBatchUpdateTransactionsInput({
        transactionIds: ["tx-1"],
      }),
    ).toThrow();
  });

  it("rejects blank or overlong IDs", () => {
    expect(() =>
      parseBatchUpdateTransactionsInput({
        transactionIds: [" "],
        categoryId: "cat-1",
      }),
    ).toThrow();

    expect(() =>
      parseBatchUpdateTransactionsInput({
        transactionIds: ["a".repeat(129)],
        categoryId: "cat-1",
      }),
    ).toThrow();
  });
});

describe("batch edit and import history app event whitelist", () => {
  it("allows batch edit summaries and count-only metadata for mixed directions", () => {
    expect(sanitizeAppEventSummary("批量编辑 1 笔记录")).toBe("批量编辑 1 笔记录");
    expect(sanitizeAppEventSummary("批量编辑 100 笔记录")).toBe("批量编辑 100 笔记录");
    expect(sanitizeAppEventMetadata({ count: 12 })).toEqual({ count: 12 });
    expect(
      sanitizeAppEventMetadata({ count: 12, transactionType: "expense" }),
    ).toEqual({ count: 12, transactionType: "expense" });
  });

  it("rejects malformed batch edit summaries", () => {
    expect(() => sanitizeAppEventSummary("批量编辑 0 笔记录")).toThrow(
      "Unsupported app event summary",
    );
    expect(() => sanitizeAppEventSummary("批量编辑 1000 笔记录")).toThrow(
      "Unsupported app event summary",
    );
    expect(() => sanitizeAppEventSummary("批量编辑 10 笔")).toThrow(
      "Unsupported app event summary",
    );
  });

  it("allows import history page view path and summary", () => {
    expect(sanitizeAppEventPath("/records/import/history?page=2")).toBe(
      "/records/import/history",
    );
    expect(sanitizeAppEventSummary("访问 导入历史")).toBe("访问 导入历史");
  });
});
