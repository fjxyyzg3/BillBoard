"use client";

import { getEncryptionInput } from "@/lib/encryption/client";
import { beginDesktopOperation } from "@/lib/desktop-updater";
import { saveIosExport } from "@/lib/ios-export";

import { Download } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/bottom-sheet";
import { useAmountVisibility } from "@/components/amount-visibility-provider";
import { IosSelect } from "@/components/ios-select";
import styles from "./finance-b2.module.css";
import { getMessages, type Locale } from "@/lib/i18n";
import { formatFen } from "@/lib/money";
import { MASKED_AMOUNT_TEXT } from "@/lib/privacy/amount-visibility";
import type { RecordAmountFilter } from "@/lib/records/amount-filter";
import type { RecordTypeFilter } from "@/lib/records/filter";
import { isValidReportDate } from "@/lib/reports/report-range";

export type RecordExportActiveFilters = {
  type?: RecordTypeFilter;
  categoryId?: string;
  categoryLabel?: string;
  search?: string;
  amountFilter?: RecordAmountFilter;
  importDraftId?: string;
  importDraftLabel?: string;
};

type Props = {
  ledgerId?: string;
  actorMemberId?: string;
  members?: Array<{ id: string; label: string }>;
  scopeName: string;
  from: string;
  to: string;
  locale: Locale;
  activeFilters?: RecordExportActiveFilters;
};

function formatAmountSummary(amountFilter: RecordAmountFilter) {
  if (amountFilter.mode === "exact") {
    return `¥${formatFen(amountFilter.valueFen)}`;
  }
  if (amountFilter.minFen === undefined) {
    return `≤ ¥${formatFen(amountFilter.maxFen!)}`;
  }
  if (amountFilter.maxFen === undefined) {
    return `≥ ¥${formatFen(amountFilter.minFen)}`;
  }
  return `¥${formatFen(amountFilter.minFen)} – ${formatFen(amountFilter.maxFen)}`;
}

function getFilterSignature(filters?: RecordExportActiveFilters) {
  if (!filters) return "";
  return JSON.stringify({
    type: filters.type ?? null,
    categoryId: filters.categoryId ?? null,
    search: filters.search ?? null,
    amountFilter: filters.amountFilter ?? null,
    importDraftId: filters.importDraftId ?? null,
  });
}

export function RecordExport({
  ledgerId,
  actorMemberId: currentActorMemberId,
  members = [],
  scopeName,
  from: currentFrom,
  to: currentTo,
  locale,
  activeFilters,
}: Props) {
  const { hidden: amountsHidden } = useAmountVisibility();
  const messages = getMessages(locale);
  const labels = messages.safeguards.exports;
  const hasDetailFilters = Boolean(
    activeFilters && (
      activeFilters.type ||
      activeFilters.categoryId ||
      activeFilters.search ||
      activeFilters.amountFilter ||
      activeFilters.importDraftId
    ),
  );
  const filterSignature = getFilterSignature(activeFilters);

  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(currentFrom);
  const [to, setTo] = useState(currentTo);
  const [actorMemberId, setActorMemberId] = useState(currentActorMemberId ?? "");
  const [applyFilters, setApplyFilters] = useState(hasDetailFilters);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState("");
  const controller = useRef<AbortController | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const formId = useId();
  const mounted = useRef(true);
  const currentRange = useRef({ from: currentFrom, to: currentTo });
  const currentFiltersRef = useRef(filterSignature);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);

  function show() {
    if (currentRange.current.from !== currentFrom || currentRange.current.to !== currentTo) {
      setFrom(currentFrom);
      setTo(currentTo);
      currentRange.current = { from: currentFrom, to: currentTo };
    }
    if (currentFiltersRef.current !== filterSignature) {
      setApplyFilters(hasDetailFilters);
      currentFiltersRef.current = filterSignature;
    }
    setStatus("");
    setOpen(true);
  }

  function close() {
    controller.current?.abort();
    setOpen(false);
  }

  const filterChips = hasDetailFilters && activeFilters ? [
    ...(activeFilters.importDraftId ? [{ key: "importDraft", text: activeFilters.importDraftLabel ?? activeFilters.importDraftId }] : []),
    ...(activeFilters.search ? [{ key: "search", text: `${messages.common.search}: ${activeFilters.search}` }] : []),
    ...(activeFilters.type ? [{ key: "type", text: `${messages.common.type}: ${activeFilters.type === "income" ? labels.income : labels.expense}` }] : []),
    ...(activeFilters.categoryId ? [{ key: "category", text: `${messages.common.category}: ${activeFilters.categoryLabel ?? activeFilters.categoryId}` }] : []),
    ...(activeFilters.amountFilter ? [{ key: "amount", text: `${messages.common.amount}: ${amountsHidden ? MASKED_AMOUNT_TEXT : formatAmountSummary(activeFilters.amountFilter)}` }] : []),
  ] : [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working) return;
    if (!isValidReportDate(from) || !isValidReportDate(to) || from > to) {
      setStatus(labels.invalid);
      return;
    }
    const finishDesktopOperation = beginDesktopOperation();
    if (!finishDesktopOperation) return;
    const pending = new AbortController();
    controller.current = pending;
    setWorking(true);
    setStatus("");
    try {
      const filtersPayload = hasDetailFilters && applyFilters && activeFilters
        ? {
            ...(activeFilters.type ? { type: activeFilters.type } : {}),
            ...(activeFilters.categoryId ? { categoryId: activeFilters.categoryId } : {}),
            ...(activeFilters.search ? { search: activeFilters.search } : {}),
            ...(activeFilters.amountFilter ? { amountFilter: activeFilters.amountFilter } : {}),
            ...(activeFilters.importDraftId ? { importDraftId: activeFilters.importDraftId } : {}),
          }
        : undefined;
      const response = await fetch("/api/records/export", {
        method: "POST", cache: "no-store", credentials: "same-origin", signal: pending.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ledgerId,
          actorMemberId: actorMemberId || undefined,
          from,
          to,
          locale,
          ...(filtersPayload ? { filters: filtersPayload } : {}),
          encryption: getEncryptionInput(),
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => undefined) as { error?: string } | undefined;
        const code = result?.error;
        if (mounted.current && !pending.signal.aborted) setStatus(code === "unauthorized" ? labels.unauthorized : code === "busy" ? labels.busy : code === "too_large" ? labels.tooLarge : code === "invalid_input" ? labels.invalid : labels.failed);
        return;
      }
      if (response.headers.get("content-type")?.split(";", 1)[0] !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") throw new Error("invalid_response");
      const blob = await response.blob();
      if (!mounted.current || pending.signal.aborted) return;
      const filename = `billboard-records_${from}_${to}.xlsx`;
      const nativeResult = await saveIosExport(blob, filename, pending.signal);
      if (!mounted.current || pending.signal.aborted) return;
      if (nativeResult) {
        setStatus(nativeResult === "saved" ? labels.complete : "");
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(labels.complete);
    } catch {
      if (mounted.current && !pending.signal.aborted) setStatus(labels.failed);
    } finally {
      finishDesktopOperation();
      if (mounted.current && controller.current === pending) {
        controller.current = undefined;
        setWorking(false);
      }
    }
  }

  return <>
    <span data-desktop-update-blocked={working || undefined} hidden />
    <button
      className={`${styles.toolbarAction} inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border transition hover:bg-[var(--bb-accent-soft)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ios-blue)]`}
      data-testid="records-export-button" onClick={show} ref={trigger} type="button"
    >
      <Download aria-hidden="true" className="h-4 w-4" strokeWidth={1.6} /><span>{labels.open}</span>
    </button>
    <BottomSheet closeLabel={labels.cancel} initialFocusRef={firstField} onClose={close} open={open} returnFocusRef={trigger} title={labels.title}
      footer={<button className={`${styles.primaryButton} bb-tap w-full bg-[var(--bb-primary)] px-4 text-white disabled:opacity-60`} disabled={working} form={formId} type="submit">{working ? labels.working : labels.submit}</button>}
    >
      <form className="space-y-4" id={formId} onSubmit={submit}>
        <p className="text-sm leading-6 text-[var(--bb-muted)]">{labels.description}</p>
        <div><p className="text-sm text-[var(--bb-muted)]">{labels.scope}</p><p className="mt-1 break-words font-semibold text-[var(--bb-ink)]">{scopeName}</p></div>
        <label className="block min-w-0 space-y-2 text-sm font-medium text-[var(--bb-ink)]">{labels.memberLabel}
          <IosSelect disabled={working} onChange={(event) => setActorMemberId(event.target.value)} value={actorMemberId}
            options={[{ value: "", label: labels.allMembers }, ...members.map((member) => ({ value: member.id, label: member.label }))]} />
        </label>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <label className="block min-w-0 space-y-2 text-sm font-medium text-[var(--bb-ink)]">{labels.from}<input className="ios-field min-h-12 w-full min-w-0" disabled={working} onChange={(event) => setFrom(event.target.value)} ref={firstField} required type="date" value={from} /></label>
          <label className="block min-w-0 space-y-2 text-sm font-medium text-[var(--bb-ink)]">{labels.to}<input className="ios-field min-h-12 w-full min-w-0" disabled={working} onChange={(event) => setTo(event.target.value)} required type="date" value={to} /></label>
        </div>
        {hasDetailFilters ? (
          <div className="space-y-2.5 rounded-2xl border border-[var(--bb-warm-line)] bg-[var(--bb-warm-surface)] p-3.5" data-testid="records-export-filters">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-[var(--bb-ink)]">
              <input
                checked={applyFilters}
                className="h-4 w-4 accent-[var(--bb-primary)]"
                data-testid="records-export-apply-filters"
                disabled={working}
                onChange={(event) => setApplyFilters(event.target.checked)}
                type="checkbox"
              />
              <span>{labels.applyFilters}</span>
            </label>
            {applyFilters ? (
              <div className="space-y-1.5">
                <p className="text-xs text-[var(--bb-muted)]">{labels.filterSummaryTitle}</p>
                <ul className="flex flex-wrap gap-1.5">
                  {filterChips.map((chip) => (
                    <li
                      className="max-w-full break-words rounded-full border border-[var(--bb-warm-line)] bg-white px-2.5 py-1 text-xs text-[var(--bb-ink)]"
                      key={chip.key}
                    >
                      {chip.text}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs leading-5 text-[var(--bb-muted)]">{labels.applyFiltersAllHint}</p>
            )}
          </div>
        ) : null}
        <p aria-live="polite" className="text-sm leading-6 text-[var(--bb-ink)]" role="status">{status}</p>
      </form>
    </BottomSheet>
  </>;
}
