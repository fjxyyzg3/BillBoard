import { describe, expect, it } from "vitest";
import { parseRecordExportInput, RecordExportError } from "@/lib/exports/input";

describe("parseRecordExportInput with optional detail filters", () => {
  const base = {
    from: "2026-10-01",
    to: "2026-10-31",
    locale: "zh-CN" as const,
  };

  it("accepts valid optional filters and trims search", () => {
    const parsed = parseRecordExportInput({
      ...base,
      filters: {
        type: "expense",
        categoryId: "cat-1",
        search: "  京东  ",
        amountFilter: { mode: "range", minFen: 100, maxFen: 5000 },
      },
    });

    expect(parsed.filters).toEqual({
      type: "expense",
      categoryId: "cat-1",
      search: "京东",
      amountFilter: { mode: "range", minFen: 100, maxFen: 5000 },
    });
  });

  it("drops empty whitespace search and accepts exact amount", () => {
    const parsed = parseRecordExportInput({
      ...base,
      filters: {
        search: "   ",
        amountFilter: { mode: "exact", valueFen: 2500 },
      },
    });

    expect(parsed.filters).toEqual({
      amountFilter: { mode: "exact", valueFen: 2500 },
    });
  });

  it("rejects search longer than 200 characters", () => {
    expect(() =>
      parseRecordExportInput({
        ...base,
        filters: { search: "a".repeat(201) },
      }),
    ).toThrow(RecordExportError);
  });

  it("rejects amount filters exceeding int4 max, empty range, or inverted range", () => {
    for (const amountFilter of [
      { mode: "exact", valueFen: 2_147_483_648 },
      { mode: "exact", valueFen: -1 },
      { mode: "range" },
      { mode: "range", minFen: 500, maxFen: 100 },
      { mode: "range", maxFen: 2_147_483_648 },
    ]) {
      expect(() =>
        parseRecordExportInput({
          ...base,
          filters: { amountFilter },
        }),
      ).toThrow(RecordExportError);
    }
  });

  it("validates optional filters.importDraftId", () => {
    const parsed = parseRecordExportInput({
      ...base,
      filters: {
        importDraftId: "  draft-123  ",
      },
    });
    expect(parsed.filters).toEqual({ importDraftId: "draft-123" });

    for (const badId of ["", "   ", "d".repeat(129)]) {
      expect(() =>
        parseRecordExportInput({
          ...base,
          filters: { importDraftId: badId },
        }),
      ).toThrow(RecordExportError);
    }
  });
});
