import { cookies } from "next/headers";
import { signOut } from "@/auth";
import { requireAccountSession } from "@/lib/auth/session";
import { revokeCurrentAccountSession } from "@/lib/identity/account";
import { IdentityError } from "@/lib/identity/shared";
import { AMOUNT_VISIBILITY_COOKIE } from "@/lib/privacy/amount-visibility";
import { withAuthStorageGuard } from "./storage-availability";

export async function signOutCurrentAccount(options: { redirect?: boolean; redirectTo?: string }) {
  try {
    const session = await withAuthStorageGuard(() => requireAccountSession());
    await revokeCurrentAccountSession(session);
  } catch (error) {
    // Already-invalid authentication still needs its browser cookie cleared.
    // Other failures retain the cookie so revocation can be retried.
    if (!(error instanceof Error && error.message === "Unauthorized")
      && !(error instanceof IdentityError && error.code === "UNAUTHORIZED")) throw error;
  }
  try {
    const cookieStore = await cookies();
    cookieStore.delete(AMOUNT_VISIBILITY_COOKIE);
  } catch {
    // Session-scoped cookie also resets automatically on next sign-in when cookies() is unavailable.
  }
  await signOut(options);
}
