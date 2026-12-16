import { z } from "zod";
import { supportedLocales } from "@/lib/i18n";
import { isRecordAmountFilter, type RecordAmountFilter } from "@/lib/records/amount-filter";
import { MAX_RECORD_SEARCH_LENGTH } from "@/lib/records/filter";
import { isValidReportDate } from "@/lib/reports/report-range";

export type RecordExportErrorCode = "unauthorized" | "forbidden" | "invalid_input" | "busy" | "too_large" | "timeout" | "cancelled" | "unavailable";

export class RecordExportError extends Error {
  constructor(readonly code: RecordExportErrorCode) { super(code); }
}

const amountFilterSchema = z.custom<RecordAmountFilter>(
  (value) => isRecordAmountFilter(value),
  { message: "Invalid amount filter" },
);

const filtersSchema = z.object({
  type: z.enum(["income", "expense"]).optional(),
  categoryId: z.string().trim().min(1).max(128).optional(),
  search: z.string().optional(),
  amountFilter: amountFilterSchema.optional(),
  importDraftId: z.string().trim().min(1).max(128).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.search !== undefined && value.search.trim().length > MAX_RECORD_SEARCH_LENGTH) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["search"], message: "Search too long" });
  }
});

const schema = z.object({
  ledgerId: z.string().trim().min(1).max(128).optional(),
  actorMemberId: z.string().trim().min(1).max(128).optional(),
  from: z.string().refine(isValidReportDate),
  to: z.string().refine(isValidReportDate),
  locale: z.enum(supportedLocales),
  filters: filtersSchema.optional(),
}).strict().refine((input) => input.from <= input.to);

export type RecordExportFilters = {
  type?: "income" | "expense";
  categoryId?: string;
  search?: string;
  amountFilter?: RecordAmountFilter;
  importDraftId?: string;
};

function normalizeFilters(raw: z.infer<typeof filtersSchema> | undefined): RecordExportFilters | undefined {
  if (!raw) return undefined;
  const search = raw.search?.trim() || undefined;
  const normalized: RecordExportFilters = {
    ...(raw.type ? { type: raw.type } : {}),
    ...(raw.categoryId ? { categoryId: raw.categoryId } : {}),
    ...(search ? { search } : {}),
    ...(raw.amountFilter ? { amountFilter: raw.amountFilter } : {}),
    ...(raw.importDraftId ? { importDraftId: raw.importDraftId } : {}),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function parseRecordExportInput(value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw new RecordExportError("invalid_input");
  const filters = normalizeFilters(result.data.filters);
  return {
    ledgerId: result.data.ledgerId,
    actorMemberId: result.data.actorMemberId,
    from: result.data.from,
    to: result.data.to,
    locale: result.data.locale,
    ...(filters ? { filters } : {}),
    range: {
      from: new Date(`${result.data.from}T00:00:00.000+08:00`),
      to: new Date(`${result.data.to}T23:59:59.999+08:00`),
    },
  };
}

export type RecordExportInput = ReturnType<typeof parseRecordExportInput>;
