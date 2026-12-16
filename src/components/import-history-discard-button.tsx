"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { discardPendingImportDraft } from "@/app/(app)/records/import/history/actions";
import { invokeEncryptedAction } from "@/lib/encryption/client";
import { getMessages, type Locale } from "@/lib/i18n";

type Props = {
  draftId: string;
  locale: Locale;
};

export function ImportHistoryDiscardButton({ draftId, locale }: Props) {
  const router = useRouter();
  const messages = getMessages(locale);
  const labels = messages.import.history;
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorCode, setErrorCode] = useState<"COMPLETED" | "FAILED" | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const busy = submitting || refreshing;

  async function handleConfirm() {
    if (busy) return;
    setSubmitting(true);
    setErrorCode(null);
    try {
      const result = await invokeEncryptedAction(discardPendingImportDraft, draftId);
      if (!result.success) {
        setErrorCode(result.error);
        setConfirming(false);
        startRefresh(() => router.refresh());
        return;
      }
      setConfirming(false);
      startRefresh(() => router.refresh());
    } catch {
      setErrorCode("FAILED");
      setConfirming(false);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-2" data-testid={`discard-draft-${draftId}`}>
      {!confirming ? (
        <button
          className="inline-flex min-h-11 items-center rounded-xl border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:opacity-50"
          disabled={busy}
          onClick={() => {
            setErrorCode(null);
            setConfirming(true);
          }}
          type="button"
        >
          {labels.discard}
        </button>
      ) : (
        <div
          aria-label={labels.discard}
          className="space-y-2 rounded-xl border border-red-200 bg-red-50/70 p-3 text-xs text-red-900"
          role="group"
        >
          <p className="leading-relaxed">{labels.discardConfirm}</p>
          <div className="flex flex-wrap gap-2">
            <button
              className="inline-flex min-h-11 items-center rounded-xl bg-red-700 px-3 py-2 text-xs font-semibold text-white transition hover:bg-red-800 disabled:opacity-50"
              disabled={busy}
              onClick={() => void handleConfirm()}
              type="button"
            >
              {busy ? labels.discarding : labels.confirmDiscard}
            </button>
            <button
              className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-3 py-2 text-xs font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)] disabled:opacity-50"
              disabled={busy}
              onClick={() => setConfirming(false)}
              type="button"
            >
              {labels.cancelDiscard}
            </button>
          </div>
        </div>
      )}
      {errorCode ? (
        <p className="text-xs text-red-700" role="alert">
          {errorCode === "COMPLETED" ? labels.discardCompletedError : labels.discardFailed}
        </p>
      ) : null}
    </div>
  );
}
