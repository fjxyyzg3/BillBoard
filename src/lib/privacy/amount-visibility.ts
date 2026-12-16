export const AMOUNT_VISIBILITY_COOKIE = "bb_amount_hidden";
export const MASKED_AMOUNT_TEXT = "••••";

const COOKIE_VERSION = "v1";
const SCOPE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function serializeAmountVisibilityCookie(scope: string, hidden: boolean): string {
  if (!SCOPE_PATTERN.test(scope)) {
    throw new Error("Invalid amount visibility scope");
  }
  return `${COOKIE_VERSION}.${scope}.${hidden ? "1" : "0"}`;
}

export function parseAmountVisibilityCookie(
  raw: string | null | undefined,
  expectedScope: string | undefined,
): boolean {
  if (!raw || !expectedScope || !SCOPE_PATTERN.test(expectedScope) || raw.length > 128) {
    return false;
  }
  const parts = raw.split(".");
  if (parts.length !== 3) {
    return false;
  }
  const [version, scope, flag] = parts;
  if (version !== COOKIE_VERSION || scope !== expectedScope) {
    return false;
  }
  return flag === "1";
}
