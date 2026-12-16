# Records UX Enhancements Implementation Plan

> **For agentic workers:** REQUIRED SKILL: Use implement to execute this plan task-by-task. Respect the handed-off git_state: inherit prepared, otherwise prepare; use git-workflow for checkpoint/finalize. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver cross-page records summary, filtered Excel export, quick transaction copy to `/add`, and global read-only amount hiding across both unencrypted and encrypted households without schema changes.
**Scope Source:** `docs/scope/2026-12-16-records-ux-enhancements.md`
**Architecture:** Extract a shared record filter predicate and single-pass encrypted transaction query/summary path; extend the same-origin JSON export API with validated optional filters; pass only `copyFrom` ID to `/add` with server-side authorization and safe draft protection; persist a session-scoped opaque cookie (`bb_amount_hidden`) threaded through both unencrypted layout and encrypted `/api/household/view` shell for client-instant masking.
**Tech Stack:** Next.js App Router, React 19, TypeScript, Prisma / PostgreSQL 17, Zod, Vitest, Playwright, Tailwind CSS.
**Verification:** `npm run verify:full` (lint, unit, integration, e2e) plus security review (`skills/billboard-security-review/SKILL.md`).

---

### Task 1: Shared Record Filter Predicate, 200-Char Search Limit, and Cross-Page Summary

**Files:**
- Create: `src/lib/records/filter.ts`
- Create: `src/components/records-summary-bar.tsx`
- Modify: `src/lib/records/list-records.ts`
- Modify: `src/app/(app)/records/loader.ts`
- Modify: `src/app/(app)/records/view.tsx`
- Modify: `src/app/(app)/records/search/route.ts`
- Modify: `src/components/records-filter-bar.tsx`
- Test: `tests/unit/record-filter-summary.test.ts`
- Test: `tests/integration/records-summary.test.ts`

**Acceptance:** `/records` always displays full cross-page integer-fen summary (count, expense, income, net; single-direction focused when filtered by type), enforces 200-char search limit across UI and API, and uses a single `RepeatableRead` decrypt pass for encrypted households.

- [x] **Step 1 (RED):** Add unit tests in `tests/unit/record-filter-summary.test.ts` covering shared filter matching (search across note/category/member, type, categoryId, exact/range amount, 200-char search cap) and `RecordListSummary` calculation; run `npx vitest run tests/unit/record-filter-summary.test.ts` to confirm failure.
- [x] **Step 2 (GREEN):** Create `src/lib/records/filter.ts` with `MAX_RECORD_SEARCH_LENGTH = 200`, `normalizeRecordSearch`, `resolveSearchCategoryIds`, `buildRecordFilterWhere`, `matchesRecordFilter`, and `summarizeRecordRows`. Update `src/lib/records/list-records.ts` to expose `queryRecordsPageWithSummary` (read-only transaction for unencrypted `findMany` + `groupBy`; single `RepeatableRead` scan+decrypt for encrypted households).
- [x] **Step 3 (GREEN):** Update `src/app/(app)/records/search/route.ts`, `src/components/records-filter-bar.tsx`, `src/app/(app)/records/loader.ts`, `src/components/records-summary-bar.tsx`, and `src/app/(app)/records/view.tsx` to enforce 200-char search input and render the persistent summary bar above the list.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Add integration tests in `tests/integration/records-summary.test.ts` (unencrypted >100 records pagination stability + single-direction filter + encrypted household summary), run targeted unit/integration tests and lint; defer git commit per `docs/user/git-preferences.md` (single feature commit at delivery, no intermediate checkpoint commit).

---

### Task 2: Filtered Excel Export (Unencrypted + Encrypted)

**Files:**
- Modify: `src/lib/exports/input.ts`
- Modify: `src/lib/exports/service.ts`
- Modify: `src/components/record-export.tsx`
- Modify: `src/app/(app)/records/view.tsx`
- Test: `tests/unit/record-export-input.test.ts`
- Test: `tests/integration/record-exports.test.ts`

**Acceptance:** When `/records` has active detail filters (search, type, category, amount), the export sheet defaults to applying them with a clear summary and allows unchecking to export all records in scope; invalid filters (>200-char search, out-of-range `int4` fen, empty range) return HTTP 400; both unencrypted and encrypted households export matching rows with the existing 10-column workbook structure.

- [x] **Step 1 (RED):** Extend/add unit tests in `tests/unit/record-export-input.test.ts` for optional `filters` validation (`isRecordAmountFilter`, 200-char `search`, `type`, `categoryId`) and run `npx vitest run tests/unit/record-export-input.test.ts` to observe failure.
- [x] **Step 2 (GREEN):** Update `src/lib/exports/input.ts` to validate optional `filters` strictly using `isRecordAmountFilter` and `MAX_RECORD_SEARCH_LENGTH`. Update `src/lib/exports/service.ts` to resolve localized `searchCategoryIds` and apply SQL `where` (unencrypted) or `matchesRecordFilter` on decrypted batches (encrypted) inside the existing `RepeatableRead` export transaction.
- [x] **Step 3 (GREEN):** Update `src/components/record-export.tsx` and `src/app/(app)/records/view.tsx` to pass active detail filters and display summaries, default-check "Apply current list filters", reset the checkbox when the active filter signature changes on reopen, and preserve user choices on same-dialog retry.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Add integration tests in `tests/integration/record-exports.test.ts` covering unencrypted & encrypted filtered export, zero-match header-only workbook, and 400 rejection of invalid filter bounds; run unit/integration tests; follow `docs/user/git-preferences.md` (single feature commit at delivery, no intermediate checkpoint commit).

---

### Task 3: Quick Transaction Copy to `/add` with Safe Draft & Archive Fallbacks

**Files:**
- Create: `src/lib/transactions/copy-seed.ts`
- Modify: `src/app/(app)/records/view.tsx`
- Modify: `src/components/transaction-editor-drawer.tsx`
- Modify: `src/app/(app)/add/loader.ts`
- Modify: `src/app/(app)/add/view.tsx`
- Modify: `src/components/accounting-input.tsx`
- Modify: `src/components/transaction-form.tsx`
- Modify: `src/components/ledger-provider.tsx`
- Test: `tests/unit/transaction-copy-seed.test.ts`
- Test: `tests/integration/transaction-copy.test.ts`

**Acceptance:** Clicking "Copy as new record" in `TransactionEditorDrawer` (including archived-ledger records) navigates to `/add?ledger=...&entryLedger=...&copyFrom=<id>` with no financial plaintext in URL, prefills manual mode with current Shanghai time and safe member/category/ledger fallbacks, strips `copyFrom` immediately after consumption or block, never overwrites `awaiting-confirmation` or `PROTECTED_DRAFT_UNAVAILABLE` states, and saves as a fresh manual record with empty source fields.

- [x] **Step 1 (RED):** Add unit tests in `tests/unit/transaction-copy-seed.test.ts` for copy seed normalization (archived ledger fallback, inactive member fallback, inactive category fallback, fresh Shanghai timestamp, array `copyFrom` sanitization) and `buildLedgerSelectionHref` stripping `copyFrom`; run unit tests to verify failure.
- [x] **Step 2 (GREEN):** Create `src/lib/transactions/copy-seed.ts` and update `src/app/(app)/add/loader.ts` so `copyFrom` safely loads a household-authorized non-deleted transaction (gracefully falling back archived `entryLedger` in copy mode and returning `null` for invalid/cross-household IDs). Update `src/components/ledger-provider.tsx` to strip `copyFrom` on scope/ledger switches.
- [x] **Step 3 (GREEN):** Update `src/app/(app)/records/view.tsx` and `src/components/transaction-editor-drawer.tsx` to add the "Copy as new record" button (enabled on archived read-only records, honoring dirty-edit confirmation, passing `ledger` and `entryLedger`). Update `src/app/(app)/add/view.tsx`, `src/components/accounting-input.tsx`, and `src/components/transaction-form.tsx` to consume `initialCopy` in manual mode (without disabling mode switching), preserve `awaiting-confirmation` and `PROTECTED_DRAFT_UNAVAILABLE`, overwrite plain `draft` with a fresh draft, expand non-empty notes, and strip `copyFrom` via `router.replace`.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Add integration tests in `tests/integration/transaction-copy.test.ts` for valid copy, archived ledger race fallback, inactive member/category fallback, cross-household/deleted ID downgrade, and encrypted household `/api/household/view` loading; run targeted tests; follow `docs/user/git-preferences.md` (single feature commit at delivery, no intermediate checkpoint commit).

---

### Task 4: Global Read-Only Amount Hiding with Session-Scoped Preference

**Files:**
- Create: `src/lib/privacy/amount-visibility.ts`
- Create: `src/components/amount-visibility-provider.tsx`
- Create: `src/components/masked-amount.tsx`
- Modify: `src/lib/auth/sign-out.ts`
- Modify: `src/app/(app)/layout.tsx`
- Modify: `src/app/api/household/view/route.ts`
- Modify: `src/components/app-shell.tsx`
- Modify: `src/components/app-shell-view.tsx`
- Modify: `src/components/mobile-utilities.tsx`
- Modify: `src/components/desktop-nav.tsx`
- Modify: `src/app/(app)/home/loader.ts`
- Modify: `src/app/(app)/home/view.tsx`
- Modify: `src/components/summary-card.tsx`
- Modify: `src/components/category-breakdown.tsx`
- Modify: `src/components/trend-chart.tsx`
- Modify: `src/components/trend-chart-views.tsx`
- Modify: `src/components/trend-chart-plot.tsx`
- Modify: `src/components/report-analytics.tsx`
- Modify: `src/components/report-analytics-charts.tsx`
- Modify: `src/components/report-analytics-shared.tsx`
- Modify: `src/app/(app)/records/view.tsx`
- Modify: `src/components/records-summary-bar.tsx`
- Modify: `src/components/records-filter-bar.tsx`
- Modify: `src/components/import-review-panel.tsx`
- Modify: `src/components/bill-reconciliation-panel.tsx`
- Modify: `src/components/bill-reconciliation-manual-review.tsx`
- Modify: `src/components/bill-reconciliation-record.tsx`
- Modify: `src/components/bill-analysis-panel.tsx`
- Modify: `src/components/transaction-form.tsx`
- Modify: `src/components/natural-language-feedback.tsx`
- Modify: `src/components/voice-task-feedback.tsx`
- Test: `tests/unit/amount-visibility.test.ts`
- Test: `tests/integration/amount-visibility-signout.test.ts`

**Acceptance:** One-tap toggle in mobile top bar and desktop sidebar immediately masks all read-only monetary amounts across `/home`, `/records`, `/records/import`, `/records/reconcile`, and entry/voice feedback as pure `••••` (removing currency prefix, sign, deficit tone, length-based font scaling, chart Y-axis ticks, and ARIA/title amount leaks) while keeping active inputs editable; state persists across refresh/navigation in both unencrypted and encrypted households and resets on sign-out or identity/session change.

- [x] **Step 1 (RED):** Add unit tests in `tests/unit/amount-visibility.test.ts` for opaque session-scoped token derivation (non-exposure of `appSessionId`), cookie serialization/parsing, and identity/session mismatch reset; run unit tests to verify failure.
- [x] **Step 2 (GREEN):** Create `src/lib/privacy/amount-visibility.ts` (server-side HMAC/SHA256 opaque scope token from `householdId + memberId + appSessionId`, cookie parser/serializer for `bb_amount_hidden`), `src/components/amount-visibility-provider.tsx`, and `src/components/masked-amount.tsx`. Wire initial state through `src/app/(app)/layout.tsx`, `src/app/api/household/view/route.ts` (`shell`), `src/components/app-shell.tsx`, and `src/components/app-shell-view.tsx`, and clear the cookie in `src/lib/auth/sign-out.ts`. Add toggle controls to `src/components/mobile-utilities.tsx` (adjacent to More button) and `src/components/desktop-nav.tsx`.
- [x] **Step 3 (GREEN):** Refactor `src/app/(app)/home/loader.ts` to emit raw integer fen + counts instead of pre-formatted `categorySummaryLabel`, and update all read-only amount call sites across home, summary cards, category breakdown, trend charts, analytics charts/tables, records list/summary/amount chip, import review, reconciliation (AI + manual + evidence + legacy analysis), and manual/NL/voice success feedback.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Add integration test verifying sign-out clears `bb_amount_hidden` and encrypted `/api/household/view` propagates initial hidden state; run targeted unit/integration tests; follow `docs/user/git-preferences.md` (single feature commit at delivery, no intermediate checkpoint commit).

---

### Task 5: i18n, Help Docs, README, E2E Coverage, Full Verification, Security Review & Delivery

**Files:**
- Modify: `src/lib/i18n.ts`
- Modify: `README.md`
- Modify: `package.json`
- Modify: `package-lock.json`
- Create/Modify: `tests/e2e/records-ux-enhancements.spec.ts`

**Acceptance:** All new UI copy and `/help` instructions are localized in Chinese and English, `README.md` matches updated export behavior, `npm run verify:full` and security review pass cleanly, version is bumped to `1.70.0`, feature branch is merged to `master`, pushed, production service restarted and smoke-checked, and temporary worktree/branch cleaned up.

- [x] **Step 1:** Sync all Chinese and English copy in `src/lib/i18n.ts` (including masked templates without hardcoded `¥` and `/help` documentation) and update `README.md` export description.
- [x] **Step 2:** Add E2E scenarios in `tests/e2e/records-ux-enhancements.spec.ts` verifying cross-page summary, filtered export + uncheck full export + filter-change reset, transaction copy (including archived ledger, URL `copyFrom` cleanup, refresh persistence, and `awaiting-confirmation` guard), and global amount hiding (toggle, refresh persistence, sign-out reset, editable inputs).
- [x] **Step 3:** Bump root version to `1.70.0` in `package.json` and `package-lock.json`, run `npm run verify:full` (lint, unit, integration, e2e), and fix any regressions without weakening assertions.
- [x] **Step 4:** Perform full security review per `skills/billboard-security-review/SKILL.md` and `$security-review` (Findings, Verification, Residual Risk).
- [x] **Step 5 (CHECKPOINT & FINALIZE):** Complete `git-workflow` `finalize`: commit feature cleanly on `feat/records-ux-enhancements`, refresh & rebase onto `origin/master`, fast-forward merge into `master`, push `master`, verify remote SHA, restart production via `.\ops\windows\start-production.ps1` with health/login smoke check, and remove clean worktree `.worktrees/records-ux-enhancements` and local branch `feat/records-ux-enhancements`.
