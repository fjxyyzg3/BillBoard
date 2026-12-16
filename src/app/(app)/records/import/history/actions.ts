"use server";

import { requireAppSession } from "@/lib/auth/session";
import { withHouseholdEncryption } from "@/lib/encryption/request";
import type { EncryptionInput } from "@/lib/encryption/types";
import { deletePendingImportDraft } from "@/lib/imports/history";

export async function discardPendingImportDraft(
  draftId: string,
  encryption?: EncryptionInput,
) {
  let started = false;
  try {
    return await withHouseholdEncryption(encryption, async () => {
      started = true;
      try {
        const sessionUser = await requireAppSession();
        if (typeof draftId !== "string" || !draftId.trim()) {
          return { success: false as const, error: "FAILED" as const };
        }
        await deletePendingImportDraft(draftId, sessionUser);
        return { success: true as const };
      } catch (error) {
        if (error instanceof Error && /completed/i.test(error.message)) {
          return { success: false as const, error: "COMPLETED" as const };
        }
        return { success: false as const, error: "FAILED" as const };
      }
    });
  } catch (error) {
    if (started) throw error;
    return { success: false as const, error: "FAILED" as const };
  }
}
