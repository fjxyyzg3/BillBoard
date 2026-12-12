import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { SummaryCard } from "@/components/summary-card";

describe("SummaryCard", () => {
  test.each(["income", "expense", "neutral", "deficit"] as const)("renders a linked, static %s total with its currency and accessible label", (tone) => {
    const value = tone === "deficit" ? "-1,234.56" : "1,234.56";
    const markup = renderToStaticMarkup(
      <SummaryCard title="Total" tone={tone} featured={tone === "expense"} value={value} href="/records?ledger=daily" viewLabel="View" />,
    );
    expect(markup).toContain('href="/records?ledger=daily"');
    expect(markup).toContain("Total");
    expect(markup).toContain('class="sr-only">View');
    expect(markup).toContain(`¥</span>${value}`);
    expect(markup).not.toContain("<img");
    if (tone === "deficit") expect(markup).toContain("--bb-danger");
    if (tone === "expense") expect(markup).toContain("bb-summary-value--featured");
  });

  test("allows long income totals to occupy both mobile columns", () => {
    const markup = renderToStaticMarkup(
      <SummaryCard title="Income" tone="income" fullWidth value="21,474,836.47" href="/records?type=income" viewLabel="View" />,
    );
    expect(markup).toContain("col-span-2 sm:col-span-1");
    expect(markup).toContain("21,474,836.47");
  });
});
