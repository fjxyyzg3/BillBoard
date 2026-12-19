"use server";

import { requireAppSession } from "@/lib/auth/session";
import { deletePendingImportDraft } from "@/lib/imports/history";

export async function discardPendingImportDraft(draftId: string) {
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
}
