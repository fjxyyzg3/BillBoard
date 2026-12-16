import { describe, expect, it } from "vitest";
import { TransactionType } from "@prisma/client";
import {
  buildCopyRecordHref,
  buildTransactionCopySeed,
  normalizeCopyFromParam,
} from "@/lib/transactions/copy-seed";
import { resolveLedgerSelection } from "@/lib/ledgers/selection";
import { buildLedgerSelectionHref } from "@/components/ledger-provider";

describe("transaction copy seed and ledger fallback", () => {
  it("normalizes copyFrom query param and rejects arrays or oversized values", () => {
    expect(normalizeCopyFromParam("  tx-123  ")).toBe("tx-123");
    expect(normalizeCopyFromParam("")).toBeUndefined();
    expect(normalizeCopyFromParam(undefined)).toBeUndefined();
    expect(normalizeCopyFromParam(["tx-1", "tx-2"])).toBeUndefined();
    expect(normalizeCopyFromParam("x".repeat(200))).toBeUndefined();
  });

  it("builds a copy seed with current Shanghai time and safe member/category fallbacks", () => {
    const now = new Date("2026-12-16T04:15:00.000Z"); // 2026-12-16T12:15 Asia/Shanghai
    const seed = buildTransactionCopySeed({
      source: {
        id: "tx-1",
        type: TransactionType.EXPENSE,
        amountFen: 1850,
        categoryId: "cat-inactive",
        actorMemberId: "member-left",
        note: "Breakfast bun",
      },
      categories: [
        { id: "cat-dining", type: "expense" },
        { id: "cat-salary", type: "income" },
      ],
      defaultCategoryIds: { expense: "cat-dining", income: "cat-salary" },
      activeMemberIds: ["member-current"],
      currentMemberId: "member-current",
      now,
    });

    expect(seed).toEqual({
      sourceTransactionId: "tx-1",
      type: "expense",
      amount: "18.50",
      categoryId: "cat-dining",
      actorMemberId: "member-current",
      note: "Breakfast bun",
      occurredAt: "2026-12-16T12:15",
    });
  });

  it("preserves active category and active member when valid", () => {
    const now = new Date("2026-12-16T04:15:00.000Z");
    const seed = buildTransactionCopySeed({
      source: {
        id: "tx-2",
        type: TransactionType.INCOME,
        amountFen: 50000,
        categoryId: "cat-salary",
        actorMemberId: "member-spouse",
        note: null,
      },
      categories: [
        { id: "cat-dining", type: "expense" },
        { id: "cat-salary", type: "income" },
      ],
      defaultCategoryIds: { expense: "cat-dining", income: "cat-salary" },
      activeMemberIds: ["member-current", "member-spouse"],
      currentMemberId: "member-current",
      now,
    });

    expect(seed).toEqual({
      sourceTransactionId: "tx-2",
      type: "income",
      amount: "500.00",
      categoryId: "cat-salary",
      actorMemberId: "member-spouse",
      note: "",
      occurredAt: "2026-12-16T12:15",
    });
  });

  it("builds copy href without plaintext amount/note and falls back archived source ledger", () => {
    const activeHref = buildCopyRecordHref({
      recordId: "tx-1",
      sourceLedgerId: "ledger-travel",
      sourceLedgerArchived: false,
      fallbackEntryLedgerId: "ledger-default",
      viewLedgerId: "ledger-travel",
    });
    expect(activeHref).toBe("/add?ledger=ledger-travel&entryLedger=ledger-travel&copyFrom=tx-1");

    const archivedHref = buildCopyRecordHref({
      recordId: "tx-2",
      sourceLedgerId: "ledger-archived",
      sourceLedgerArchived: true,
      fallbackEntryLedgerId: "ledger-default",
      viewLedgerId: undefined,
    });
    expect(archivedHref).toBe("/add?ledger=all&entryLedger=ledger-default&copyFrom=tx-2");
  });

  it("falls back archived entryLedger only when allowArchivedEntryFallback is enabled and strips copyFrom on switch", () => {
    const ledgers = [
      { id: "l-default", name: "Default", isDefault: true, archivedAt: null },
      { id: "l-archived", name: "Old", isDefault: false, archivedAt: "2026-01-01T00:00:00.000Z" },
    ];
    const identity = { householdId: "h1", memberId: "m1" };

    expect(() =>
      resolveLedgerSelection({ ledgers, identity, entryLedgerId: "l-archived" }),
    ).toThrow("Ledger is unavailable");

    expect(
      resolveLedgerSelection({
        ledgers,
        identity,
        entryLedgerId: "l-archived",
        allowArchivedEntryFallback: true,
      }),
    ).toEqual({
      scope: { kind: "household" },
      entryLedgerId: "l-default",
    });

    const switchedHref = buildLedgerSelectionHref(
      "/add",
      "ledger=all&entryLedger=l-default&copyFrom=tx-1",
      { kind: "household" },
      "l-default",
      false,
    );
    expect(switchedHref).toBe("/add?ledger=all&entryLedger=l-default");
  });
});
