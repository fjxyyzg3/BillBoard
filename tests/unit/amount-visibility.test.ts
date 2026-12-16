import { describe, expect, it } from "vitest";
import {
  AMOUNT_VISIBILITY_COOKIE,
  MASKED_AMOUNT_TEXT,
  parseAmountVisibilityCookie,
  serializeAmountVisibilityCookie,
} from "@/lib/privacy/amount-visibility";
import {
  deriveAmountVisibilityScope,
  readInitialAmountHidden,
} from "@/lib/privacy/amount-visibility-server";

describe("amount visibility session-scoped preference", () => {
  it("derives an opaque scope token without exposing raw appSessionId", () => {
    const appSessionId = "secret-session-id-999999";
    const scopeA = deriveAmountVisibilityScope({
      householdId: "hh-1",
      memberId: "m-1",
      appSessionId,
    });
    const scopeB = deriveAmountVisibilityScope({
      householdId: "hh-1",
      memberId: "m-1",
      appSessionId: "new-session-after-relogin",
    });

    expect(AMOUNT_VISIBILITY_COOKIE).toBe("bb_amount_hidden");
    expect(MASKED_AMOUNT_TEXT).toBe("••••");
    expect(scopeA).not.toContain(appSessionId);
    expect(scopeA).not.toContain("hh-1");
    expect(scopeA).not.toContain("m-1");
    expect(scopeA).not.toBe(scopeB);
  });

  it("serializes and parses matching scope cookies and resets on session/member mismatch", () => {
    const scope = deriveAmountVisibilityScope({
      householdId: "hh-1",
      memberId: "m-1",
      appSessionId: "sess-1",
    });
    const hiddenCookie = serializeAmountVisibilityCookie(scope, true);
    const visibleCookie = serializeAmountVisibilityCookie(scope, false);

    expect(parseAmountVisibilityCookie(hiddenCookie, scope)).toBe(true);
    expect(parseAmountVisibilityCookie(visibleCookie, scope)).toBe(false);

    // Same account re-login (new appSessionId) must reset to false.
    const nextSession = readInitialAmountHidden(hiddenCookie, {
      householdId: "hh-1",
      memberId: "m-1",
      appSessionId: "sess-2",
    });
    expect(nextSession.hidden).toBe(false);

    // Different member must reset to false.
    const otherMember = readInitialAmountHidden(hiddenCookie, {
      householdId: "hh-1",
      memberId: "m-2",
      appSessionId: "sess-1",
    });
    expect(otherMember.hidden).toBe(false);

    // Malformed cookies safely fall back to false.
    expect(parseAmountVisibilityCookie("v1.bad", scope)).toBe(false);
    expect(parseAmountVisibilityCookie("", scope)).toBe(false);
    expect(parseAmountVisibilityCookie(undefined, scope)).toBe(false);
  });
});
