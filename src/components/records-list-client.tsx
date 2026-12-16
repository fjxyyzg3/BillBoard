"use client";

import { invokeEncryptedAction } from "@/lib/encryption/client";
import { Check, CheckSquare, CircleCheck, ReceiptText, Square } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { submitBatchRecordUpdate } from "@/app/(app)/records/actions";
import { BottomSheet } from "@/components/bottom-sheet";
import { CategoryIconBadge } from "@/components/category-icon-badge";
import { IosSelect } from "@/components/ios-select";
import { MaskedAmount } from "@/components/masked-amount";
import styles from "@/components/finance-b2.module.css";
import {
  formatLocaleNumber,
  getCategoryDisplayName,
  getLedgerDisplayName,
  getMessages,
  type Locale,
} from "@/lib/i18n";
import type { LedgerSummary } from "@/lib/ledgers/selection";
import { formatFen } from "@/lib/money";

export type RecordsListRowView = {
  id: string;
  href: string;
  type: "income" | "expense";
  amountFen: number;
  categoryName: string;
  categoryDisplayName: string;
  title: string;
  hasNote: boolean;
  actorDisplayName: string;
  ledgerId: string;
  ledgerDisplayName: string;
  ledgerArchived: boolean;
  occurredAtIso: string;
  occurredAtLabel: string;
};

export type RecordsListGroupView = {
  key: string;
  dateLabel?: string;
  rows: RecordsListRowView[];
};

type CategoryOption = {
  id: string;
  name: string;
  type: "income" | "expense";
};

type ActiveMemberOption = {
  id: string;
  memberName: string;
};

type RecordsListClientProps = {
  listKey: string;
  locale: Locale;
  groups: RecordsListGroupView[];
  categories: CategoryOption[];
  activeMembers: ActiveMemberOption[];
  ledgers: LedgerSummary[];
};

export function RecordsListClient({
  listKey,
  locale,
  groups,
  categories,
  activeMembers,
  ledgers,
}: RecordsListClientProps) {
  const router = useRouter();
  const messages = getMessages(locale);
  const batchLabels = messages.records.batch;
  const formId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [categoryId, setCategoryId] = useState("");
  const [actorMemberId, setActorMemberId] = useState("");
  const [targetLedgerId, setTargetLedgerId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [navigating, startNavigation] = useTransition();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const allRows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const editableRows = useMemo(
    () => allRows.filter((row) => !row.ledgerArchived),
    [allRows],
  );
  const editableRowMap = useMemo(
    () => new Map(editableRows.map((row) => [row.id, row])),
    [editableRows],
  );
  const activeLedgers = useMemo(
    () => ledgers.filter((ledger) => ledger.archivedAt === null),
    [ledgers],
  );

  // Reset multi-select whenever pagination or filters change.
  const previousListKeyRef = useRef(listKey);
  useEffect(() => {
    if (previousListKeyRef.current !== listKey) {
      previousListKeyRef.current = listKey;
      setSelectionMode(false);
      setSelectedIds([]);
      setSheetOpen(false);
      setErrorMessage(null);
      setSuccessMessage(null);
    }
  }, [listKey]);

  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => editableRowMap.has(id)),
    [selectedIds, editableRowMap],
  );
  const selectedIdSet = useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds]);
  const selectedRows = useMemo(
    () => effectiveSelectedIds.map((id) => editableRowMap.get(id)!).filter(Boolean),
    [effectiveSelectedIds, editableRowMap],
  );

  const selectedDirection = useMemo<"income" | "expense" | "mixed" | null>(() => {
    if (selectedRows.length === 0) return null;
    const types = new Set(selectedRows.map((row) => row.type));
    if (types.size > 1) return "mixed";
    return types.has("income") ? "income" : "expense";
  }, [selectedRows]);

  const availableCategories = useMemo(() => {
    if (selectedDirection !== "income" && selectedDirection !== "expense") {
      return [];
    }
    return categories.filter((category) => category.type === selectedDirection);
  }, [categories, selectedDirection]);

  const effectiveCategoryId =
    selectedDirection === "income" || selectedDirection === "expense"
      ? availableCategories.some((category) => category.id === categoryId)
        ? categoryId
        : ""
      : "";

  const previewParts = useMemo(() => {
    const parts: string[] = [];
    if (effectiveCategoryId) {
      const matched = availableCategories.find((category) => category.id === effectiveCategoryId);
      if (matched) {
        parts.push(batchLabels.previewCategory(getCategoryDisplayName(matched.name, locale)));
      }
    }
    if (actorMemberId) {
      const matched = activeMembers.find((member) => member.id === actorMemberId);
      if (matched) {
        parts.push(batchLabels.previewMember(matched.memberName));
      }
    }
    if (targetLedgerId) {
      const matched = activeLedgers.find((ledger) => ledger.id === targetLedgerId);
      if (matched) {
        parts.push(batchLabels.previewLedger(getLedgerDisplayName(matched.name, locale)));
      }
    }
    return parts;
  }, [
    effectiveCategoryId,
    availableCategories,
    actorMemberId,
    activeMembers,
    targetLedgerId,
    activeLedgers,
    batchLabels,
    locale,
  ]);

  const hasPatchSelection = Boolean(effectiveCategoryId || actorMemberId || targetLedgerId);
  const busy = submitting || navigating;

  function toggleRow(rowId: string) {
    if (!editableRowMap.has(rowId) || busy) return;
    setSelectedIds((previous) =>
      previous.includes(rowId)
        ? previous.filter((id) => id !== rowId)
        : [...previous, rowId],
    );
  }

  function enterSelectionMode() {
    setSelectionMode(true);
    setSelectedIds([]);
    setErrorMessage(null);
    setSuccessMessage(null);
  }

  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedIds([]);
    setSheetOpen(false);
    setErrorMessage(null);
  }

  function openBatchSheet() {
    setCategoryId("");
    setActorMemberId("");
    setTargetLedgerId("");
    setErrorMessage(null);
    setSheetOpen(true);
  }

  async function handleConfirmBatchEdit() {
    if (busy || effectiveSelectedIds.length === 0 || !hasPatchSelection) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await invokeEncryptedAction(
        submitBatchRecordUpdate,
        {
          transactionIds: effectiveSelectedIds,
          ...(effectiveCategoryId ? { categoryId: effectiveCategoryId } : {}),
          ...(actorMemberId ? { actorMemberId } : {}),
          ...(targetLedgerId ? { targetLedgerId } : {}),
        },
        locale,
      );
      if (!result.success) {
        setErrorMessage(result.message);
        return;
      }
      setSheetOpen(false);
      setSelectionMode(false);
      setSelectedIds([]);
      setCategoryId("");
      setActorMemberId("");
      setTargetLedgerId("");
      setSuccessMessage(
        batchLabels.updatedSuccess(formatLocaleNumber(result.updatedCount, locale)),
      );
      startNavigation(() => router.refresh());
    } catch {
      setErrorMessage(messages.actions.couldNotUpdate);
    } finally {
      setSubmitting(false);
    }
  }

  if (allRows.length === 0) {
    return (
      <div className={styles.recordsList}>
        <div className="flex flex-col items-center gap-3 p-10 text-center">
          <span
            aria-hidden="true"
            className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bb-warm-surface)] text-[var(--bb-muted)]"
          >
            <ReceiptText className="h-5 w-5" strokeWidth={1.6} />
          </span>
          <p className="text-sm text-[var(--bb-muted)]">{messages.records.empty}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`${styles.recordsList} ${selectionMode && effectiveSelectedIds.length > 0 ? "pb-24 md:pb-20" : ""}`}>
      {successMessage ? (
        <div
          className="mb-3 flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900"
          data-testid="records-batch-success"
          role="status"
        >
          <CircleCheck aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span>{successMessage}</span>
        </div>
      ) : null}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        {selectionMode ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-[var(--bb-ink)]" data-testid="records-batch-selected-count">
              {batchLabels.selectedCount(formatLocaleNumber(effectiveSelectedIds.length, locale))}
            </span>
            {editableRows.length > 0 ? (
              <button
                className="min-h-9 rounded-full border border-[var(--bb-warm-line)] bg-white px-3 font-medium text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)] disabled:opacity-50"
                data-testid="records-batch-select-all"
                disabled={busy}
                onClick={() => setSelectedIds(editableRows.map((row) => row.id))}
                type="button"
              >
                {batchLabels.selectAll(formatLocaleNumber(editableRows.length, locale))}
              </button>
            ) : (
              <span className="text-[var(--bb-muted)]">{batchLabels.noEditableRows}</span>
            )}
            {effectiveSelectedIds.length > 0 ? (
              <button
                className="min-h-9 rounded-full border border-[var(--bb-warm-line)] bg-white px-3 font-medium text-[var(--bb-muted)] transition hover:bg-[var(--bb-warm-surface)] disabled:opacity-50"
                data-testid="records-batch-clear"
                disabled={busy}
                onClick={() => setSelectedIds([])}
                type="button"
              >
                {batchLabels.clearSelection}
              </button>
            ) : null}
          </div>
        ) : (
          <span />
        )}

        <button
          aria-pressed={selectionMode}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[var(--bb-warm-line)] bg-white px-3.5 text-xs font-semibold text-[var(--bb-ink)] transition hover:bg-[var(--bb-warm-surface)] disabled:opacity-50"
          data-testid="records-batch-toggle"
          disabled={busy || (!selectionMode && editableRows.length === 0)}
          onClick={() => (selectionMode ? exitSelectionMode() : enterSelectionMode())}
          type="button"
        >
          {selectionMode ? (
            <>
              <Check aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{batchLabels.exit}</span>
            </>
          ) : (
            <>
              <CheckSquare aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{batchLabels.toggle}</span>
            </>
          )}
        </button>
      </div>

      <div className="min-w-0">
        {groups.map((group) => (
          <div key={group.key}>
            {group.dateLabel ? (
              <h2 className={styles.recordDate} data-testid="records-date-heading">
                <time dateTime={group.key}>{group.dateLabel}</time>
              </h2>
            ) : null}
            <ul className="divide-y divide-[var(--bb-warm-line)]">
              {group.rows.map((row) => {
                const checked = selectedIdSet.has(row.id);

                if (selectionMode) {
                  return (
                    <li key={row.id}>
                      <label
                        className={`flex min-h-[4.375rem] items-center gap-2.5 rounded-[0.625rem] px-1 py-3.5 transition ${
                          row.ledgerArchived
                            ? "cursor-not-allowed opacity-60"
                            : checked
                              ? "cursor-pointer bg-[var(--bb-accent-soft)]/55"
                              : "cursor-pointer hover:bg-[var(--bb-warm-surface)]/55"
                        }`}
                        data-archived={row.ledgerArchived ? "true" : undefined}
                        data-record-id={row.id}
                        data-testid="records-batch-row"
                      >
                        <input
                          aria-label={row.title}
                          checked={checked}
                          className="sr-only"
                          disabled={row.ledgerArchived || busy}
                          onChange={() => toggleRow(row.id)}
                          type="checkbox"
                        />
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                            row.ledgerArchived
                              ? "border-stone-300 bg-stone-100 text-stone-400"
                              : checked
                                ? "border-[var(--bb-primary)] bg-[var(--bb-primary)] text-white"
                                : "border-[var(--bb-line-strong)] bg-white text-transparent"
                          }`}
                        >
                          {checked ? <Check className="h-3.5 w-3.5" strokeWidth={2.4} /> : <Square className="h-3.5 w-3.5" />}
                        </span>
                        <CategoryIconBadge
                          categoryName={row.categoryName}
                          className="h-8 w-8 shrink-0"
                          iconClassName="h-[1.125rem] w-[1.125rem] [stroke-width:1.6]"
                        />
                        <span className="min-w-0 flex-1">
                          <span className={styles.recordTitle}>{row.title}</span>
                          <span className="mt-1 block truncate text-xs text-[var(--bb-muted)]">
                            {row.hasNote ? `${row.categoryDisplayName} · ` : ""}
                            {row.actorDisplayName}
                            {` · ${row.ledgerDisplayName}${row.ledgerArchived ? ` · ${batchLabels.archivedReadOnly}` : ""}`}
                          </span>
                        </span>
                        <span className="min-w-0 shrink-0 text-right">
                          <MaskedAmount
                            className={`ios-amount ${styles.recordAmount} ${
                              row.type === "income" ? "text-[var(--bb-income)]" : "text-[var(--bb-ink)]"
                            }`}
                            hiddenClassName={`ios-amount ${styles.recordAmount} text-[var(--bb-ink)]`}
                          >
                            {row.type === "income" ? "+" : "-"}
                            {formatFen(row.amountFen)}
                          </MaskedAmount>
                          <time
                            className="mt-1 block whitespace-nowrap text-[11px] text-[var(--bb-muted)] sm:text-xs"
                            dateTime={row.occurredAtIso}
                          >
                            {row.occurredAtLabel}
                          </time>
                        </span>
                      </label>
                    </li>
                  );
                }

                return (
                  <li key={row.id}>
                    <Link
                      className={styles.recordRow}
                      href={row.href}
                      prefetch={false}
                      scroll={false}
                    >
                      <CategoryIconBadge
                        categoryName={row.categoryName}
                        className="h-8 w-8"
                        iconClassName="h-[1.125rem] w-[1.125rem] [stroke-width:1.6]"
                      />
                      <span className="min-w-0">
                        <span className={styles.recordTitle}>{row.title}</span>
                        <span className="mt-1 block truncate text-xs text-[var(--bb-muted)]">
                          {row.hasNote ? `${row.categoryDisplayName} · ` : ""}
                          {row.actorDisplayName}
                          {` · ${row.ledgerDisplayName}${row.ledgerArchived ? ` · ${messages.ledgers.archived}` : ""}`}
                        </span>
                      </span>
                      <span className="min-w-0 text-right">
                        <MaskedAmount
                          className={`ios-amount ${styles.recordAmount} ${
                            row.type === "income" ? "text-[var(--bb-income)]" : "text-[var(--bb-ink)]"
                          }`}
                          hiddenClassName={`ios-amount ${styles.recordAmount} text-[var(--bb-ink)]`}
                        >
                          {row.type === "income" ? "+" : "-"}
                          {formatFen(row.amountFen)}
                        </MaskedAmount>
                        <time
                          className="mt-1 block whitespace-nowrap text-[11px] text-[var(--bb-muted)] sm:text-xs"
                          dateTime={row.occurredAtIso}
                        >
                          {row.occurredAtLabel}
                        </time>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {selectionMode && effectiveSelectedIds.length > 0 ? (
        <div
          className="fixed inset-x-3 bottom-[calc(var(--bb-mobile-nav-height)+env(safe-area-inset-bottom)+0.5rem)] z-30 mx-auto flex max-w-xl items-center justify-between gap-3 rounded-2xl border border-[var(--bb-warm-line)] bg-white/95 px-4 py-3 shadow-[var(--bb-shadow-lg)] backdrop-blur-lg md:bottom-5"
          data-testid="records-batch-bar"
        >
          <p className="text-sm font-semibold text-[var(--bb-ink)]">
            {batchLabels.selectedCount(formatLocaleNumber(effectiveSelectedIds.length, locale))}
          </p>
          <button
            className="min-h-11 rounded-full bg-[var(--bb-primary)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--bb-primary-hover)] disabled:opacity-50"
            data-testid="records-batch-open"
            disabled={busy}
            onClick={openBatchSheet}
            ref={triggerRef}
            type="button"
          >
            {batchLabels.openSheet}
          </button>
        </div>
      ) : null}

      <BottomSheet
        closeLabel={messages.common.close}
        footer={
          sheetOpen ? (
            <button
              className={`${styles.primaryButton} bb-tap w-full bg-[var(--bb-primary)] px-4 text-white disabled:opacity-50`}
              data-testid="records-batch-confirm"
              disabled={busy || !hasPatchSelection}
              form={formId}
              type="submit"
            >
              {submitting ? batchLabels.submitting : batchLabels.confirm}
            </button>
          ) : null
        }
        onClose={() => {
          if (!submitting) setSheetOpen(false);
        }}
        open={sheetOpen}
        returnFocusRef={triggerRef}
        title={batchLabels.sheetTitle}
      >
        {sheetOpen ? (
        <form
          className="space-y-4"
          data-testid="records-batch-sheet"
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            void handleConfirmBatchEdit();
          }}
        >
          <p className="text-sm leading-6 text-[var(--bb-muted)]">
            {batchLabels.sheetDescription(formatLocaleNumber(effectiveSelectedIds.length, locale))}
          </p>

          <label className="block min-w-0 space-y-2 text-sm font-medium text-[var(--bb-ink)]">
            <span>{messages.common.category}</span>
            <IosSelect
              aria-label={messages.common.category}
              data-testid="records-batch-category"
              disabled={busy || selectedDirection === "mixed" || availableCategories.length === 0}
              onChange={(event) => setCategoryId(event.target.value)}
              options={[
                { value: "", label: batchLabels.keepUnchanged },
                ...availableCategories.map((category) => ({
                  value: category.id,
                  label: getCategoryDisplayName(category.name, locale),
                })),
              ]}
              value={effectiveCategoryId}
            />
            {selectedDirection === "mixed" ? (
              <p className="text-xs leading-5 text-amber-800" data-testid="records-batch-mixed-hint">
                {batchLabels.mixedTypesHint}
              </p>
            ) : null}
          </label>

          <label className="block min-w-0 space-y-2 text-sm font-medium text-[var(--bb-ink)]">
            <span>{messages.common.who}</span>
            <IosSelect
              aria-label={messages.common.who}
              data-testid="records-batch-member"
              disabled={busy}
              onChange={(event) => setActorMemberId(event.target.value)}
              options={[
                { value: "", label: batchLabels.keepUnchanged },
                ...activeMembers.map((member) => ({
                  value: member.id,
                  label: member.memberName,
                })),
              ]}
              value={actorMemberId}
            />
          </label>

          <label className="block min-w-0 space-y-2 text-sm font-medium text-[var(--bb-ink)]">
            <span>{messages.common.targetLedger}</span>
            <IosSelect
              aria-label={messages.common.targetLedger}
              data-testid="records-batch-ledger"
              disabled={busy}
              onChange={(event) => setTargetLedgerId(event.target.value)}
              options={[
                { value: "", label: batchLabels.keepUnchanged },
                ...activeLedgers.map((ledger) => ({
                  value: ledger.id,
                  label: getLedgerDisplayName(ledger.name, locale),
                })),
              ]}
              value={targetLedgerId}
            />
          </label>

          {previewParts.length > 0 ? (
            <div
              className="rounded-2xl border border-[var(--bb-warm-line)] bg-[var(--bb-warm-surface)] p-3 text-xs leading-5 text-[var(--bb-ink)]"
              data-testid="records-batch-preview"
            >
              {batchLabels.previewPrefix(
                formatLocaleNumber(effectiveSelectedIds.length, locale),
                previewParts.join(locale === "zh-CN" ? "、" : "; "),
              )}
            </div>
          ) : (
            <p className="text-xs text-[var(--bb-muted)]">{batchLabels.selectFieldHint}</p>
          )}

          {errorMessage ? (
            <p className="text-sm text-[var(--bb-danger)]" role="alert">
              {errorMessage}
            </p>
          ) : null}
        </form>
        ) : null}
      </BottomSheet>
    </div>
  );
}
