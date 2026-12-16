import { createHash } from "node:crypto";
import { parseAmountVisibilityCookie } from "./amount-visibility";

export type AmountVisibilitySessionIdentity = {
  householdId: string;
  memberId: string;
  appSessionId?: string;
};

export function deriveAmountVisibilityScope(identity: AmountVisibilitySessionIdentity): string {
  const material = `billboard-amount-visibility:v1:${identity.householdId}:${identity.memberId}:${identity.appSessionId ?? ""}`;
  return createHash("sha256").update(material).digest("base64url").slice(0, 24);
}

export function readInitialAmountHidden(
  cookieValue: string | undefined,
  identity: AmountVisibilitySessionIdentity,
): { scope: string; hidden: boolean } {
  const scope = deriveAmountVisibilityScope(identity);
  return {
    scope,
    hidden: parseAmountVisibilityCookie(cookieValue, scope),
  };
}
