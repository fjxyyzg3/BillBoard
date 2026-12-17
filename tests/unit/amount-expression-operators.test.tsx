import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AMOUNT_EXPRESSION_OPERATORS,
  AmountExpressionOperators,
  insertAmountExpressionToken,
} from "@/components/amount-expression-operators";
import { TransactionForm } from "@/components/transaction-form";
import { getMessages } from "@/lib/i18n";
import { getAmountExpressionPreviewFen, parseAmountInput } from "@/lib/money";

vi.mock("next/navigation", () => ({
  usePathname: () => "/add",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/app/(app)/add/actions", () => ({
  submitTransaction: vi.fn(),
}));

describe("insertAmountExpressionToken", () => {
  it("appends at the end when selection is omitted", () => {
    expect(insertAmountExpressionToken("12", "+")).toEqual({ value: "12+", caret: 3 });
    expect(insertAmountExpressionToken("12.34", "-", null, null)).toEqual({
      value: "12.34-",
      caret: 6,
    });
  });

  it("inserts at the caret position inside an existing expression", () => {
    expect(insertAmountExpressionToken("1226", "+", 2, 2)).toEqual({
      value: "12+26",
      caret: 3,
    });
  });

  it("replaces the selected slice and clamps out-of-range indices", () => {
    expect(insertAmountExpressionToken("12-26", "+", 2, 3)).toEqual({
      value: "12+26",
      caret: 3,
    });
    expect(insertAmountExpressionToken("12", "(", -5, -1)).toEqual({
      value: "(12",
      caret: 1,
    });
    expect(insertAmountExpressionToken("12", ")", 99, 120)).toEqual({
      value: "12)",
      caret: 3,
    });
  });

  it("produces operator tokens that are all accepted by parseAmountInput", () => {
    const byKey = Object.fromEntries(
      AMOUNT_EXPRESSION_OPERATORS.map((operator) => [operator.key, operator.value]),
    );
    const expression = `${byKey.openParen}18.6${byKey.plus}7.4${byKey.minus}6${byKey.closeParen}${byKey.multiply}3${byKey.divide}2`;

    expect(expression).toBe("(18.6+7.4-6)×3÷2");
    expect(parseAmountInput(expression)).toBe(3000);
    expect(getAmountExpressionPreviewFen(expression)).toBe(3000);
  });
});

describe("AmountExpressionOperators", () => {
  it("renders localized non-submit operator buttons in zh-CN and en-US", () => {
    const ref = createRef<HTMLInputElement>();
    const zhMarkup = renderToStaticMarkup(
      createElement(AmountExpressionOperators, {
        inputRef: ref,
        locale: "zh-CN",
        onChange: () => {},
        value: "",
      }),
    );

    expect(zhMarkup).toContain('role="group"');
    expect(zhMarkup).toContain('aria-label="算式符号"');
    expect(zhMarkup).toContain('aria-label="加号"');
    expect(zhMarkup).toContain('aria-label="减号"');
    expect(zhMarkup).toContain('aria-label="乘号"');
    expect(zhMarkup).toContain('aria-label="除号"');
    expect(zhMarkup).toContain('aria-label="左括号"');
    expect(zhMarkup).toContain('aria-label="右括号"');
    expect(zhMarkup.match(/type="button"/g)).toHaveLength(6);
    expect(zhMarkup).not.toContain('type="submit"');

    const disabledEnMarkup = renderToStaticMarkup(
      createElement(AmountExpressionOperators, {
        disabled: true,
        inputRef: ref,
        locale: "en-US",
        onChange: () => {},
        value: "12",
      }),
    );

    expect(disabledEnMarkup).toContain('aria-label="Expression operators"');
    expect(disabledEnMarkup.match(/disabled=""/g)).toHaveLength(6);
  });

  it("renders inside TransactionForm alongside decimal inputMode without nesting buttons inside label", () => {
    const messages = getMessages("zh-CN");
    const markup = renderToStaticMarkup(
      createElement(TransactionForm, {
        categories: [{ id: "expense-1", name: "Dining", type: "expense" }],
        currentMemberId: "member-1",
        defaultCategoryIds: { expense: "expense-1", income: "income-1" },
        householdMembers: [{ id: "member-1", memberName: "Me" }],
        labels: { add: messages.add, common: messages.common },
        locale: "zh-CN",
      }),
    );

    expect(markup).toContain('inputMode="decimal"');
    expect(markup).toContain('aria-label="算式符号"');
    expect(markup).not.toMatch(/<label[^>]*>(?:(?!<\/label>)[\s\S])*aria-label="算式符号"/);
    const amountIdMatch = markup.match(/<input[^>]*name="amount"[^>]*id="([^"]+)"|<input[^>]*id="([^"]+)"[^>]*name="amount"/);
    const amountId = amountIdMatch?.[1] ?? amountIdMatch?.[2];
    expect(amountId).toBeTruthy();
    expect(markup).toContain(`for="${amountId}"`);
  });
});
