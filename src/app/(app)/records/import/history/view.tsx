import Link from "next/link";
import { CircleAlert, CircleCheck, Clock } from "lucide-react";
import styles from "@/components/finance-b2.module.css";
import { ImportHistoryDiscardButton } from "@/components/import-history-discard-button";
import { getLedgerDisplayName, getMessages, type Locale } from "@/lib/i18n";
import {
  ALIPAY_SOURCE,
  CMB_SOURCE,
  SUI_SHOU_JI_SOURCE,
  WECHAT_PAY_SOURCE,
  type ImportSource,
} from "@/lib/imports/types";
import type { loadImportHistoryPage } from "./loader";

function formatShanghaiDateTime(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function sourceDisplayName(source: ImportSource, locale: Locale): string {
  const sources = getMessages(locale).import.sources;
  if (source === SUI_SHOU_JI_SOURCE) return sources.suiShouJi;
  if (source === WECHAT_PAY_SOURCE) return sources.wechatPay;
  if (source === ALIPAY_SOURCE) return sources.alipay;
  if (source === CMB_SOURCE) return sources.cmb;
  return source;
}

export function ImportHistoryView({
  data,
}: {
  data: Awaited<ReturnType<typeof loadImportHistoryPage>>;
}) {
  const { locale, pending, completed, page, pageCount, totalCompleted } = data;
  const messages = getMessages(locale);
  const labels = messages.import;
  const historyLabels = labels.history;

  return (
    <section className={`${styles.workflow} space-y-6`}>
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className="bb-section-title break-words">{historyLabels.title}</h1>
          <p className="text-sm text-[var(--bb-muted)]">{historyLabels.description}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-3 py-2 text-sm font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)]"
            href="/records/import"
          >
            {labels.backToImport}
          </Link>
          <Link
            className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-3 py-2 text-sm font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)]"
            href="/records"
          >
            {labels.backToRecords}
          </Link>
        </div>
      </header>

      <div className="space-y-3" data-testid="import-history-pending-section">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--bb-ink)]">
            <Clock aria-hidden="true" className="text-amber-700" size={18} />
            {historyLabels.pendingSectionTitle}
          </h2>
          <span className="text-xs text-[var(--bb-muted)]">{pending.length}</span>
        </div>

        {pending.length === 0 ? (
          <p className="ios-panel p-4 text-sm text-[var(--bb-muted)]">{historyLabels.pendingEmpty}</p>
        ) : (
          <div className="space-y-3">
            {pending.map((draft) => {
              const ledgerLabel = `${getLedgerDisplayName(draft.ledgerName, locale)}${draft.ledgerArchivedAt ? labels.candidateArchivedLedger : ""}`;
              const creatorLabel = `${draft.createdByMemberName}${draft.createdByMemberInactive ? messages.common.formerMember : ""}`;
              return (
                <article
                  className="ios-panel min-w-0 space-y-3 p-4 sm:p-5"
                  data-draft-id={draft.id}
                  data-testid="import-history-pending-item"
                  key={draft.id}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                          {sourceDisplayName(draft.source, locale)}
                        </span>
                        <span className="truncate text-sm font-semibold text-[var(--bb-ink)]" title={draft.fileName}>
                          {draft.fileName}
                        </span>
                      </div>
                      <p className="break-words text-xs text-[var(--bb-muted)]">
                        {historyLabels.createdAt}: {formatShanghaiDateTime(draft.createdAt, locale)} · {labels.targetLedgerLabel}: {ledgerLabel} · {historyLabels.operator}: {creatorLabel}
                      </p>
                    </div>
                    <span className="text-xs text-[var(--bb-muted)]">
                      {labels.totalRows}: {draft.counts.total}
                    </span>
                  </div>

                  {draft.blockedReason ? (
                    <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="status">
                      <CircleAlert aria-hidden="true" className="mt-0.5 shrink-0" size={15} />
                      <span>
                        {draft.blockedReason === "INACTIVE_CREATOR"
                          ? labels.inactiveCreatorNotice
                          : labels.archivedLedgerNotice}
                      </span>
                    </div>
                  ) : null}

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      [labels.needsMappingRows, draft.counts.needsMapping],
                      [labels.confidenceHigh, draft.counts.possibleDuplicateHigh],
                      [labels.confidenceLow, draft.counts.possibleDuplicateLow],
                      [labels.readyRows, draft.counts.importable],
                    ].map(([label, value]) => (
                      <div className="rounded-xl bg-stone-50 px-3 py-2" key={label}>
                        <p className="text-[11px] text-stone-500">{label}</p>
                        <p className="mt-0.5 text-base font-semibold tabular-nums text-[var(--bb-ink)]">{value}</p>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-start gap-2 pt-1">
                    {!draft.blockedReason ? (
                      <Link
                        className="inline-flex min-h-11 items-center rounded-xl bg-[var(--bb-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--bb-primary-hover)]"
                        href={`/records/import?draft=${encodeURIComponent(draft.id)}`}
                      >
                        {historyLabels.continueDraft}
                      </Link>
                    ) : (
                      <span className="inline-flex min-h-11 items-center rounded-xl bg-stone-100 px-3 py-2 text-sm font-medium text-stone-500">
                        {historyLabels.blockedDraft}
                      </span>
                    )}
                    <ImportHistoryDiscardButton draftId={draft.id} locale={locale} />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-3" data-testid="import-history-completed-section">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--bb-ink)]">
            <CircleCheck aria-hidden="true" className="text-emerald-700" size={18} />
            {historyLabels.completedSectionTitle}
          </h2>
          <span className="text-xs text-[var(--bb-muted)]">{totalCompleted}</span>
        </div>

        {completed.length === 0 ? (
          <p className="ios-panel p-4 text-sm text-[var(--bb-muted)]">{historyLabels.completedEmpty}</p>
        ) : (
          <div className="space-y-3">
            {completed.map((draft) => {
              const ledgerLabel = `${getLedgerDisplayName(draft.ledgerName, locale)}${draft.ledgerArchivedAt ? labels.candidateArchivedLedger : ""}`;
              const creatorLabel = `${draft.createdByMemberName}${draft.createdByMemberInactive ? messages.common.formerMember : ""}`;
              return (
                <article
                  className="ios-panel min-w-0 space-y-3 p-4 sm:p-5"
                  data-draft-id={draft.id}
                  data-testid="import-history-completed-item"
                  key={draft.id}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                          {sourceDisplayName(draft.source, locale)}
                        </span>
                        <span className="truncate text-sm font-semibold text-[var(--bb-ink)]" title={draft.fileName}>
                          {draft.fileName}
                        </span>
                      </div>
                      <p className="break-words text-xs text-[var(--bb-muted)]">
                        {historyLabels.completedAt}: {formatShanghaiDateTime(draft.completedAt, locale)} · {labels.targetLedgerLabel}: {ledgerLabel} · {historyLabels.operator}: {creatorLabel}
                      </p>
                    </div>
                    <span className="text-xs text-[var(--bb-muted)]">
                      {labels.totalRows}: {draft.counts.total}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {[
                      [historyLabels.importedCount, draft.counts.imported],
                      [historyLabels.activeCount, draft.counts.activeTransactionCount],
                      [labels.skippedRows, draft.counts.userSkipped],
                      [labels.sourceDuplicateRows, draft.counts.sourceDuplicate],
                      [labels.invalidRows, draft.counts.invalid],
                    ].map(([label, value]) => (
                      <div className="rounded-xl bg-stone-50 px-3 py-2" key={label}>
                        <p className="text-[11px] text-stone-500">{label}</p>
                        <p className="mt-0.5 text-base font-semibold tabular-nums text-[var(--bb-ink)]">{value}</p>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    {draft.counts.imported > 0 ? (
                      <Link
                        className="inline-flex min-h-11 items-center rounded-xl bg-[var(--bb-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--bb-primary-hover)]"
                        href={`/records?mode=all&ledger=all&importDraft=${encodeURIComponent(draft.id)}`}
                      >
                        {labels.viewBatchRecords}
                      </Link>
                    ) : null}
                    <Link
                      className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-3 py-2 text-sm font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)]"
                      href={`/records/import?draft=${encodeURIComponent(draft.id)}`}
                    >
                      {historyLabels.viewSummary}
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {pageCount > 1 ? (
          <nav
            aria-label={historyLabels.paginationLabel}
            className="flex flex-wrap items-center justify-between gap-3 pt-2"
          >
            {page > 1 ? (
              <Link
                className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-4 py-2 text-sm font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)]"
                href={page - 1 <= 1 ? "/records/import/history" : `/records/import/history?page=${page - 1}`}
              >
                {labels.previousPage}
              </Link>
            ) : (
              <span className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] px-4 py-2 text-sm text-stone-400">
                {labels.previousPage}
              </span>
            )}
            <p className="text-xs text-[var(--bb-muted)]">
              {historyLabels.pageStatus(page, pageCount, totalCompleted)}
            </p>
            {page < pageCount ? (
              <Link
                className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-4 py-2 text-sm font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)]"
                href={`/records/import/history?page=${page + 1}`}
              >
                {labels.nextPage}
              </Link>
            ) : (
              <span className="inline-flex min-h-11 items-center rounded-xl border border-[var(--bb-warm-line)] px-4 py-2 text-sm text-stone-400">
                {labels.nextPage}
              </span>
            )}
          </nav>
        ) : null}
      </div>
    </section>
  );
}
