import { MemberFilter } from "@/components/member-filter";
import { Reveal } from "@/components/motion-primitives";
import { RecordExport } from "@/components/record-export";
import { RecordsFilterBar } from "@/components/records-filter-bar";
import { RecordsListClient, type RecordsListGroupView } from "@/components/records-list-client";
import { RecordsSummaryBar } from "@/components/records-summary-bar";
import { ReportRangeControls } from "@/components/report-range-controls";
import { TransactionEditorDrawer } from "@/components/transaction-editor-drawer";
import styles from "@/components/finance-b2.module.css";
import {
  formatLocaleDateTime,
  formatLocaleNumber,
  getCategoryDisplayName, getLedgerDisplayName, getMemberDisplayName, getMessages,
  type Locale
} from "@/lib/i18n";
import { buildMemberFilterOptions } from "@/lib/records/member-filter";
import {
  ALIPAY_SOURCE,
  CMB_SOURCE,
  SUI_SHOU_JI_SOURCE,
  WECHAT_PAY_SOURCE,
  type ImportSource,
} from "@/lib/imports/types";
import { buildReconciliationWorkspaceHref } from "@/lib/reports/bill-reconciliation-workspace";
import { buildCopyRecordHref } from "@/lib/transactions/copy-seed";
import { getCurrentShanghaiDateTimeLocal } from "@/lib/transactions/datetime";
import { ArrowLeft, Sparkles, Upload } from "lucide-react";
import Link from "next/link";
import type { loadRecordsPage } from "./loader";

function buildRecordsHref(params: URLSearchParams) {
  const query = params.toString();

  return query ? `/records?${query}` : "/records";
}

function formatRecordDate(date: Date, locale: Locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}


function formatBatchSource(source: ImportSource, locale: Locale) {
  const sources = getMessages(locale).import.sources;
  if (source === SUI_SHOU_JI_SOURCE) return sources.suiShouJi;
  if (source === WECHAT_PAY_SOURCE) return sources.wechatPay;
  if (source === ALIPAY_SOURCE) return sources.alipay;
  if (source === CMB_SOURCE) return sources.cmb;
  return source;
}


export function RecordsView({ data }: { data: Awaited<ReturnType<typeof loadRecordsPage>> }) {
  const { rangeOptions, selectedRange, locale, user, view, ledgerId, actorMemberId, queryRangeBounds, categoryOptions, householdMembers, drillDownFrom, drillDownTo, originalRangeHref, importBatchBanner, exitImportBatchHref, typeFilter, categoryIdFilter, searchTerm, amountFilter, amountError, summary, records, recordGroups, selectedRecordParams, hasPreviousPage, hasNextPage, pageNumber, previousPageHref, nextPageHref, selectedRecord, context, closeHref, returnTo, pageSize } = data;
  const messages = getMessages(locale);
  const selectedExportCategory = categoryIdFilter
    ? categoryOptions.find((category) => category.id === categoryIdFilter)
    : undefined;
  const importBatchSourceLabel = importBatchBanner
    ? formatBatchSource(importBatchBanner.source, locale)
    : undefined;
  const importBatchCompletedLabel = importBatchBanner
    ? formatLocaleDateTime(importBatchBanner.completedAt, locale)
    : undefined;
  const activeExportFilters =
    typeFilter || categoryIdFilter || searchTerm || amountFilter || importBatchBanner
      ? {
          type: typeFilter,
          categoryId: categoryIdFilter,
          categoryLabel: selectedExportCategory
            ? getCategoryDisplayName(selectedExportCategory.name, locale)
            : undefined,
          search: searchTerm,
          amountFilter,
          importDraftId: importBatchBanner?.draftId,
          importDraftLabel:
            importBatchSourceLabel && importBatchCompletedLabel
              ? messages.records.importBatch.exportChip(importBatchSourceLabel, importBatchCompletedLabel)
              : undefined,
        }
      : undefined;
  const activeMembers = householdMembers
    .filter((member) => member.leftAt === null && member.user.status === "ACTIVE")
    .map((member) => ({ id: member.id, memberName: member.memberName }));
  const listGroups: RecordsListGroupView[] = recordGroups.map((group) => ({
    key: group.key,
    dateLabel: group.date ? formatRecordDate(group.date, locale) : undefined,
    rows: group.records.map((record) => {
      const rowParams = new URLSearchParams(selectedRecordParams.toString());
      const categoryDisplayName = getCategoryDisplayName(record.categoryName, locale);
      const hasNote = Boolean(record.note?.trim());
      rowParams.set("record", record.id);

      return {
        id: record.id,
        href: buildRecordsHref(rowParams),
        type: record.type,
        amountFen: record.amountFen,
        categoryName: record.categoryName,
        categoryDisplayName,
        title: record.note?.trim() || categoryDisplayName,
        hasNote,
        actorDisplayName: getMemberDisplayName(record.actorMemberName, record.actorMemberInactive, locale),
        ledgerId: record.ledgerId,
        ledgerDisplayName: getLedgerDisplayName(record.ledgerName, locale),
        ledgerArchived: record.ledgerArchivedAt !== null,
        occurredAtIso: record.occurredAt.toISOString(),
        occurredAtLabel: group.date
          ? new Intl.DateTimeFormat(locale, {
              timeZone: "Asia/Shanghai",
              hour: "2-digit",
              minute: "2-digit",
            }).format(record.occurredAt)
          : formatLocaleDateTime(record.occurredAt, locale),
      };
    }),
  }));

  return (
    <section className="space-y-4">
      <Reveal>
        <header className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h1 className="bb-section-title">{messages.records.title}</h1>
            </div>
            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1">
              <Link className={`${styles.toolbarAction} inline-flex min-w-11 items-center justify-center gap-1.5 rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ios-blue)]`} data-testid="records-reconciliation-link" href={buildReconciliationWorkspaceHref(selectedRange, ledgerId, actorMemberId)}>
                <Sparkles aria-hidden="true" className="h-4 w-4" strokeWidth={1.6} />
                <span className="sr-only sm:not-sr-only">{messages.billAnalysis.title}</span>
              </Link>
              <RecordExport
                key={`${user.householdId}:${user.memberId}:${ledgerId ?? "all"}:${actorMemberId ?? "all"}:${importBatchBanner?.draftId ?? "none"}`}
                ledgerId={ledgerId}
                actorMemberId={actorMemberId}
                members={buildMemberFilterOptions(householdMembers, locale)}
                scopeName={ledgerId ? getLedgerDisplayName(view.ledgers.find((ledger) => ledger.id === ledgerId)!.name, locale) : messages.ledgers.household}
                from={getCurrentShanghaiDateTimeLocal(queryRangeBounds.from).slice(0, 10)}
                to={getCurrentShanghaiDateTimeLocal(queryRangeBounds.to).slice(0, 10)}
                locale={locale}
                activeFilters={activeExportFilters}
              />
              <Link
                className={`${styles.toolbarAction} inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border transition hover:bg-[var(--bb-accent-soft)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ios-blue)]`}
                data-testid="records-import-link"
                href={`/records/import?ledger=${encodeURIComponent(ledgerId ?? "all")}&entryLedger=${encodeURIComponent(view.entryLedgerId)}`}
              >
                <Upload aria-hidden="true" className="h-4 w-4" strokeWidth={1.6} />
                <span>{messages.common.importRecords}</span>
              </Link>
            </div>
          </div>

          <div className={styles.compactFilters}>
            <div className="min-w-0" data-testid="records-range-controls">
              <ReportRangeControls
                className="w-full"
                closeLabel={messages.common.close}
                labels={messages.home.range}
                locale={locale}
                rangeOptions={rangeOptions}
                selection={selectedRange}
              />
            </div>
            <MemberFilter compact members={buildMemberFilterOptions(householdMembers, locale)} actorMemberId={actorMemberId} locale={locale} />
          </div>
          {importBatchBanner && importBatchSourceLabel && importBatchCompletedLabel ? (
            <div
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border border-emerald-200/80 bg-emerald-50/50 px-3.5 py-2.5 text-xs"
              data-draft-id={importBatchBanner.draftId}
              data-testid="records-import-batch-banner"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold text-[var(--bb-ink)]">
                  {messages.records.importBatch.title} ·{" "}
                  {messages.records.importBatch.meta(
                    importBatchSourceLabel,
                    importBatchCompletedLabel,
                    `${getLedgerDisplayName(importBatchBanner.ledgerName, locale)}${importBatchBanner.ledgerArchivedAt ? messages.import.candidateArchivedLedger : ""}`,
                  )}
                </p>
                <p className="text-[var(--bb-muted)]">
                  {messages.records.importBatch.counts(
                    formatLocaleNumber(importBatchBanner.importedCount, locale),
                    formatLocaleNumber(importBatchBanner.activeCount, locale),
                  )}
                </p>
              </div>
              <Link
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--bb-warm-line)] bg-white px-3 py-1.5 text-xs font-semibold text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)]"
                data-testid="records-exit-import-batch"
                href={exitImportBatchHref}
                prefetch={false}
              >
                <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
                {messages.records.importBatch.exit}
              </Link>
            </div>
          ) : null}
          {drillDownFrom && drillDownTo ? (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--bb-warm-line)] pb-2" data-testid="records-drilldown-range">
              <div className="min-w-0 text-xs leading-5 text-[var(--bb-muted)]">
                <p>{messages.records.drillDownRange}</p>
                <p className="font-medium text-[var(--bb-ink)]">{formatRecordDate(drillDownFrom, locale)}{formatRecordDate(drillDownFrom, locale) === formatRecordDate(drillDownTo, locale) ? "" : ` – ${formatRecordDate(drillDownTo, locale)}`}</p>
              </div>
              <Link
                className="inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold text-[var(--bb-accent-ink)]"
                href={originalRangeHref}
                prefetch={false}
                scroll={false}
              >
                <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
                {messages.records.returnToRange}
              </Link>
            </div>
          ) : null}
        </header>
      </Reveal>

      <Reveal delay={0.05}>
        <div className="w-full" id="records-filters">
          <RecordsFilterBar
            categories={categoryOptions}
            labels={{ common: messages.common }}
            locale={locale}
            searchValue={searchTerm}
            amountFilter={amountFilter}
            amountError={amountError}
          />
        </div>
      </Reveal>

      <Reveal delay={0.08}>
        <RecordsSummaryBar locale={locale} summary={summary} typeFilter={typeFilter} />
      </Reveal>

      <Reveal delay={0.1}>
        <RecordsListClient
          activeMembers={activeMembers}
          categories={categoryOptions}
          groups={listGroups}
          ledgers={view.ledgers}
          listKey={closeHref}
          locale={locale}
        />
      </Reveal>

      {hasPreviousPage || hasNextPage ? (
        <nav
          aria-label={messages.records.paginationLabel}
          className="flex flex-col gap-3 border-t border-[var(--bb-warm-line)] px-1 py-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[var(--bb-ink)]">
              {messages.records.pageStatus(formatLocaleNumber(pageNumber, locale))}
            </p>
            <p className="text-sm text-[var(--bb-muted)]">
              {messages.records.pageSizeHint(
                formatLocaleNumber(records.length, locale),
                records.length,
                hasNextPage,
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {previousPageHref ? (
              <Link
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--bb-warm-line)] bg-white px-4 text-sm font-semibold text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)] active:scale-[0.97] motion-reduce:active:scale-100"
                href={previousPageHref}
                prefetch={false}
              >
                {messages.records.previousPage}
              </Link>
            ) : null}
            {nextPageHref ? (
              <Link
                className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--bb-accent-soft)] px-4 text-sm font-semibold text-[var(--bb-accent-strong)] transition hover:bg-[color-mix(in_srgb,var(--bb-accent)_25%,var(--bb-surface))] active:scale-[0.97] motion-reduce:active:scale-100"
                href={nextPageHref}
                prefetch={false}
              >
                {messages.records.nextPage}
              </Link>
            ) : null}
          </div>
        </nav>
      ) : null}

      {selectedRecord ? (
        <TransactionEditorDrawer
          key={selectedRecord.id}
          categories={categoryOptions}
          closeHref={closeHref}
          copyHref={buildCopyRecordHref({
            recordId: selectedRecord.id,
            sourceLedgerId: selectedRecord.ledgerId,
            sourceLedgerArchived: selectedRecord.ledgerArchivedAt !== null,
            fallbackEntryLedgerId: view.entryLedgerId,
            viewLedgerId: ledgerId,
          })}
          context={{ householdId: context.householdId, memberId: context.memberId, ledgerId: selectedRecord.ledgerId }}
          ledgers={view.ledgers}
          readOnly={selectedRecord.ledgerArchivedAt !== null}
          householdMembers={householdMembers.filter((member) => member.id === selectedRecord.actorMemberId || (member.leftAt === null && member.user.status === "ACTIVE")).map((member) => ({
            id: member.id,
            memberName: getMemberDisplayName(member.memberName, member.leftAt !== null || member.user.status !== "ACTIVE", locale),
          }))}
          labels={{
            common: messages.common,
            editor: {
              copyRecord: messages.editor.copyRecord,
              deleteConfirm: messages.editor.deleteConfirm,
              deleteRecord: messages.editor.deleteRecord,
              deleting: messages.editor.deleting,
              saveChanges: messages.editor.saveChanges,
              title: messages.editor.title,
            },
          }}
          locale={locale}
          record={{
            id: selectedRecord.id,
            amountFen: selectedRecord.amountFen,
            actorMemberId: selectedRecord.actorMemberId,
            categoryId: selectedRecord.categoryId,
            createdByLabel: messages.editor.createdBy(
              formatLocaleDateTime(selectedRecord.occurredAt, locale),
              getMemberDisplayName(selectedRecord.createdByMemberName, selectedRecord.createdByMemberInactive, locale),
            ),
            note: selectedRecord.note,
            occurredAtLocal: getCurrentShanghaiDateTimeLocal(selectedRecord.occurredAt),
            type: selectedRecord.type === "income" ? "income" : "expense",
          }}
          returnTo={returnTo}
        />
      ) : null}
    </section>
  );
}
