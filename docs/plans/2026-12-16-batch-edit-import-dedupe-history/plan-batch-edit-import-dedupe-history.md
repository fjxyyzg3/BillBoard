# Batch Edit, Cross-Source Import Dedupe, and Import History Implementation Plan

> **For agentic workers:** REQUIRED SKILL: Use implement to execute this plan task-by-task. Respect the handed-off git_state: inherit prepared, otherwise prepare; use git-workflow for checkpoint/finalize. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver current-page batch editing on `/records`, two-tier cross-source duplicate scoring with inline comparison and member-change recomputation on `/records/import`, and household import history management on `/records/import/history` linked into `/records?importDraft=<draftId>` and Excel export, across unencrypted and encrypted households with zero schema or v3 recovery changes.
**Scope Source:** `docs/scope/2026-12-16-batch-edit-import-dedupe-history.md`
**Architecture:** Add an atomic `batchUpdateTransactions` service with canonical household/member/session/ledger locking and `event-metadata` whitelist support; extract pure cross-source dedupe scoring (`cross-source-dedupe.ts`) reusing `ImportDraftRow.duplicateCandidates` JSON with chunked `bulkReplace` recomputation on member updates; build `src/lib/imports/history.ts` and `/records/import/history` (SSR + encrypted `/api/household/view` with 404 pass-through) plus SQL `EXISTS` / single-pass encrypted batch filtering shared by `/records` and pre-lease-validated `POST /api/records/export`.
**Tech Stack:** Next.js App Router, React 19, TypeScript, Prisma / PostgreSQL 17, Zod, Vitest, Playwright, Tailwind CSS.
**Verification:** `npm run verify:full` (lint, unit, integration, e2e) plus security review (`skills/billboard-security-review/SKILL.md`).

---

### Task 1: Batch Transaction Editing on `/records` & Event Whitelist

**Files:**
- Create: `src/lib/transactions/batch-update-transactions.ts`
- Create: `src/components/records-list-client.tsx`
- Modify: `src/lib/ops/event-metadata.ts`
- Modify: `src/app/(app)/records/actions.ts`
- Modify: `src/app/(app)/records/view.tsx`
- Modify: `src/lib/i18n.ts`
- Test: `tests/unit/batch-update-transactions.test.ts`
- Test: `tests/integration/batch-update-transactions.test.ts`

**Acceptance:** Active household members can select 1–100 editable records on the current `/records` page (archived-ledger rows excluded), apply any combination of category (disabled when mixed income/expense selected), active actor member, or active target ledger in a single atomic transaction with per-row `TRANSACTION_UPDATED`/`TRANSACTION_MOVED` audit logs and one whitelisted summary `AppEvent`, while invalid/concurrently deleted/archived/cross-household/over-limit batches reject atomically across unencrypted and encrypted households.

- [x] **Step 1 (RED):** Write unit tests in `tests/unit/batch-update-transactions.test.ts` covering payload validation (`1..100` deduplicated IDs, at least one patch field, invalid IDs) and `event-metadata.ts` whitelist rules (batch edit summary pattern `/^批量编辑 [1-9][0-9]{0,2} 笔记录$/`, mixed-direction `{ count }` metadata, and `/records/import/history` `PAGE_VIEW`); run `npm run test:unit -- tests/unit/batch-update-transactions.test.ts` to confirm failure.
- [x] **Step 2 (GREEN):** Update `src/lib/ops/event-metadata.ts` with batch summary pattern and `/records/import/history` `PAGE_VIEW` whitelist. Create `src/lib/transactions/batch-update-transactions.ts` implementing canonical lock order (`Household` → `HouseholdMember/User` → `AppSession` → sorted source/target `Ledger`s), full active/non-archived/household/category-type/active-member verification, chunked/batch update (preserving inactive original `actorMemberId` when unchanged), and per-row `TRANSACTION_MOVED` (`row.ledgerId !== targetLedgerId`) vs `TRANSACTION_UPDATED` audit logging.
- [x] **Step 3 (GREEN):** Add `submitBatchRecordUpdate` in `src/app/(app)/records/actions.ts` wrapped with `withHouseholdEncryption` and whitelisted summary `recordAppEvent`. Build `src/components/records-list-client.tsx` (current-page multi-select toggle, select-all editable, archived-row disabled checkboxes, sticky bottom bar, batch edit bottom sheet disabling category on mixed types, amount masking via `MaskedAmount`, auto-reset on page/filter change) and wire into `src/app/(app)/records/view.tsx` and `src/lib/i18n.ts`.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Add integration tests in `tests/integration/batch-update-transactions.test.ts` covering unencrypted and encrypted households (same-type category/member/ledger batch edit, partial already-in-target ledger audit split, mixed-direction rejection, archived source/target rejection, deleted/cross-household rejection, inactive member preservation, and persisted `AppEvent`); run targeted unit/integration tests and lint; defer git commit per `docs/user/git-preferences.md` (single feature commit at delivery).

---

### Task 2: Two-Tier Cross-Source Import Dedupe, Member Recomputation & Inline Candidate Diff

**Files:**
- Create: `src/lib/imports/cross-source-dedupe.ts`
- Modify: `src/lib/imports/types.ts`
- Modify: `src/lib/imports/sources/wechat-pay.ts`
- Modify: `src/lib/imports/sources/alipay.ts`
- Modify: `src/lib/imports/sources/cmb.ts`
- Modify: `src/lib/imports/drafts.ts`
- Modify: `src/lib/encryption/financial-queries.ts`
- Modify: `src/app/(app)/records/import/loader.ts`
- Modify: `src/app/(app)/records/import/view.tsx`
- Modify: `src/components/import-review-panel.tsx`
- Modify: `src/lib/i18n.ts`
- Test: `tests/unit/cross-source-dedupe.test.ts`
- Test: `tests/integration/import-cross-source-dedupe.test.ts`

**Acceptance:** Cross-source duplicate lookup excludes opposite transaction types, scores candidates deterministically into `high` (default `SKIP`) and `low` (default `KEEP`) using member match, time precision (CMB & midnight manual date-only vs exact timestamps), non-credit-card bidirectional channel matching, and stop-word-cleaned note similarity without persisting card numbers; member-mapping and owner-member saves recompute affected rows in 500-row bulk chunks within a `120_000` ms transaction while preserving manual overrides and syncing `CATEGORY_MAPPING_IGNORED` rows; review cards render candidate differences inline with amount masking.

- [x] **Step 1 (RED):** Write unit tests in `tests/unit/cross-source-dedupe.test.ts` covering opposite-direction exclusion, time precision (CMB `00:00`, midnight manual, `<= 15m` vs `> 15m` exact), bidirectional channel matching (excluding CMB credit card), stop-word filtering for `NOTE_SIMILAR`, legacy candidate fallback to `high`, and default decision override preservation on member recomputation; run `npm run test:unit -- tests/unit/cross-source-dedupe.test.ts` to confirm failure.
- [x] **Step 2 (GREEN):** Create `src/lib/imports/cross-source-dedupe.ts` and extend `src/lib/imports/types.ts` plus `wechat-pay.ts`, `alipay.ts`, and `cmb.ts` to attach in-memory non-sensitive `paymentChannelHint` (`"cmb"` excluding credit/loan cards for WeChat/Alipay). Update `src/lib/encryption/financial-queries.ts` (`scanImportTransactions` selecting `actorMemberId`, `ledgerId`, `note`) and `src/lib/imports/drafts.ts` (`findPossibleDuplicateCandidatesByKey` filtering by `type`, `buildParsedRowCreateInput` setting `high -> SKIP` / `low -> KEEP`, `updateDraftRowsForMapping` restoring tier-accurate defaults, `buildSummary` exposing `possibleDuplicateHigh`/`possibleDuplicateLow`, and `saveImportDraftMemberMappings`/`savePaymentImportDraftOwnerMember` running `120_000` ms transactions with chunked `bulkReplace`/SQL bulk updates and `CATEGORY_MAPPING_IGNORED` sync).
- [x] **Step 3 (GREEN):** Update `src/app/(app)/records/import/loader.ts`, `src/app/(app)/records/import/view.tsx`, `src/components/import-review-panel.tsx`, and `src/lib/i18n.ts` to pass household members (including inactive) and ledgers, show high/low duplicate breakdown in the draft summary card, and render candidate confidence badge, reason tags, source, member, ledger, occurred time, masked amount, and truncated note directly on each review row while retaining the full detail sheet.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Add integration tests in `tests/integration/import-cross-source-dedupe.test.ts` (unencrypted + encrypted households: opposite-direction exclusion, high vs low tier defaults, CMB/WeChat/Alipay bidirectional channel match & credit-card exclusion, owner-member & member-mapping recomputation with manual override preservation & `CATEGORY_MAPPING_IGNORED` sync, mapping restoration, and legacy candidate fallback) and verify existing `tests/integration/import-drafts.test.ts`; run targeted tests and lint; defer git commit per `docs/user/git-preferences.md`.

---

### Task 3: Import History Management (`/records/import/history`) & Pending Draft Discard

**Files:**
- Create: `src/lib/imports/history.ts`
- Create: `src/app/(app)/records/import/history/page.tsx`
- Create: `src/app/(app)/records/import/history/loader.ts`
- Create: `src/app/(app)/records/import/history/view.tsx`
- Create: `src/app/(app)/records/import/history/actions.ts`
- Create: `src/components/import-history-discard-button.tsx`
- Modify: `src/app/(app)/records/import/loader.ts`
- Modify: `src/app/(app)/records/import/view.tsx`
- Modify: `src/app/(app)/records/import/actions.ts`
- Modify: `src/lib/encryption/view-data.ts`
- Modify: `src/app/api/household/view/route.ts`
- Modify: `src/components/encryption-gate.tsx`
- Modify: `src/lib/i18n.ts`
- Test: `tests/integration/import-history.test.ts`

**Acceptance:** `/records/import/history` (both SSR and encrypted `/api/household/view` `"importHistory"`) lists all pending drafts (resumable or discardable with confirmation, including blocked drafts) and paginated completed batches (`completedAt desc, id desc`, 20/page, clamped page bounds) with conserved 4-bucket row counts (`POSSIBLE_DUPLICATE + SKIP` counted under skipped, aligned with `/records/import?draft=<id>` completed summary) and active household transaction counts (single `RepeatableRead` cursor scan in encrypted mode); `/records/import` empty upload state shows the latest 3 pending drafts + total count link; `deletePendingImportDraft` strictly rejects `COMPLETED` drafts under row lock.

- [x] **Step 1 (RED):** Write integration tests in `tests/integration/import-history.test.ts` covering pending draft summary list, latest-3 empty-state query, completed pagination ordering & clamping, `POSSIBLE_DUPLICATE + SKIP` count conservation & active transaction count (unencrypted + encrypted), discarding active & blocked pending drafts, and rejecting deletion of completed or cross-household drafts; run `npm run test:integration -- tests/integration/import-history.test.ts` to confirm failure.
- [x] **Step 2 (GREEN):** Create `src/lib/imports/history.ts` implementing `listPendingImportDraftPreviews` (latest 3 + total count), `listImportHistory` (pending + paginated completed with `groupBy ["draftId", "status", "userDecision"]` + SQL join active count for unencrypted; single `RepeatableRead` `orderBy: { id: "asc" }, take: 500` cursor scan under `MAX_FINANCIAL_SCAN_BYTES` for encrypted), `deletePendingImportDraft` (canonical household/member/session + `ImportDraft FOR UPDATE` lock, strictly `status === PENDING`), and `resolveCompletedImportBatchQuery`. Align completed summary skipped count on `src/app/(app)/records/import/view.tsx`.
- [x] **Step 3 (GREEN):** Create `src/app/(app)/records/import/history/{page,loader,view,actions}.tsx|ts` and `src/components/import-history-discard-button.tsx`; add header link and pending-draft shortcut banner to `src/app/(app)/records/import/{loader,view,actions}.tsx|ts`; register `"importHistory"` in `src/lib/encryption/view-data.ts`, `src/app/api/household/view/route.ts`, and `src/components/encryption-gate.tsx`; update `src/lib/i18n.ts`.
- [x] **Step 4 (VERIFY & CHECKPOINT):** Run `npm run test:integration -- tests/integration/import-history.test.ts` and `tests/integration/encryption-page-entry.test.tsx`, plus targeted lint; confirm all pass; defer git commit per `docs/user/git-preferences.md`.

---

### Task 4: `/records?importDraft=<draftId>` Batch Filter, 404 Pass-Through & Batch-Filtered Export

**Files:**
- Modify: `src/lib/records/filter.ts`
- Modify: `src/lib/records/list-records.ts`
- Modify: `src/app/(app)/records/loader.ts`
- Modify: `src/app/(app)/records/view.tsx`
- Modify: `src/app/(app)/records/search/route.ts`
- Modify: `src/app/api/household/view/route.ts`
- Modify: `src/components/encryption-gate.tsx`
- Modify: `src/lib/exports/input.ts`
- Modify: `src/lib/exports/service.ts`
- Modify: `src/components/record-export.tsx`
- Modify: `src/lib/i18n.ts`
- Test: `tests/unit/record-filter-summary.test.ts`
- Test: `tests/unit/record-export-input.test.ts`
- Test: `tests/integration/records-import-batch.test.ts`

**Acceptance:** Navigating to `/records?mode=all&ledger=all&importDraft=<draftId>` renders a pure-scalar `ImportBatchBanner` (zero fingerprints or `Set` in view payload), filters records/summary/batch-edit/search/export to that completed batch using SQL `EXISTS` (unencrypted) or single-pass `RepeatableRead` decryption (encrypted, also computing household-wide `activeCount`), returns 404 without existence leaks across `/records`, `/records/search`, and encrypted `/api/household/view` + `EncryptionGate` for invalid/pending/cross-household IDs, and validates `filters.importDraftId` before export lease acquisition (400 without quota deduction).

- [x] **Step 1 (RED):** Extend `tests/unit/record-filter-summary.test.ts` and `tests/unit/record-export-input.test.ts` for `importBatch` memory matching and `filters.importDraftId` validation; add `tests/integration/records-import-batch.test.ts` for unencrypted + encrypted `/records?importDraft=<id>` filtering, single-snapshot `activeCount` vs narrowed `summary`, `/api/household/view` & `/records/search` 404 handling, and pre-lease export 400 rejection without window deduction; run unit tests to confirm failure.
- [x] **Step 2 (GREEN):** Update `src/lib/records/filter.ts` and `src/lib/records/list-records.ts` to accept internal `CompletedImportBatchQuery` (unencrypted SQL `EXISTS` against `"ImportDraftRow"` + same-transaction `batchActiveCount`; encrypted single `RepeatableRead` decrypt pass reading `source`/`sourceFingerprint` internally without exposing them on `RecordListItem` and deferring `ledgerId`/`actorMemberId` checks to memory in batch mode). Update `src/app/(app)/records/{loader,view}.tsx|ts` and `src/app/(app)/records/search/route.ts` to render `ImportBatchBanner` with one-click exit and preserve `importDraft` across filters/pagination/batch edit.
- [x] **Step 3 (GREEN):** Update `src/app/api/household/view/route.ts` to catch Next.js `notFound` errors and return `404 { error: "not_found" }`, and update `src/components/encryption-gate.tsx` to display a non-leaking not-found state with a link back to `/records`. Update `src/lib/exports/input.ts`, `src/lib/exports/service.ts` (pre-lease + `recheck()` validation throwing `RecordExportError("invalid_input")`; unencrypted SQL `EXISTS` filter; encrypted batch fingerprint filter), and `src/components/record-export.tsx` (`importDraftId` in filter signature, chip summary, and payload).
- [x] **Step 4 (VERIFY & CHECKPOINT):** Run `tests/unit/record-filter-summary.test.ts`, `tests/unit/record-export-input.test.ts`, `tests/integration/records-import-batch.test.ts`, and `tests/integration/record-exports.test.ts`; confirm all pass; defer git commit per `docs/user/git-preferences.md`.

---

### Task 5: End-to-End Tests, Documentation, Wiki, Full Verification, Security Review & Delivery

**Files:**
- Create: `tests/e2e/batch-edit-import-history.spec.ts`
- Create: `docs/wiki/import-dedupe-and-history.md`
- Modify: `docs/wiki/wiki.md`
- Modify: `src/lib/i18n.ts` (`/help` tutorial sections)
- Modify: `README.md`
- Modify: `package.json` & `package-lock.json` (version bump `1.70.0` → `1.71.0`)

**Acceptance:** E2E tests cover `/records` batch editing (mixed-type guard, archived row guard, amount masking), `/records/import` two-tier cross-source dedupe inline comparison & member recomputation, and `/records/import/history` pending discard/resume plus completed batch drill-down into `/records?importDraft=<id>` chained with batch edit, batch export, and 404 handling; `/help`, `README.md`, and `docs/wiki/import-dedupe-and-history.md` are synced; `npm run verify:full` and security review pass; branch is rebased onto `origin/master`, merged, pushed, deployed, and cleaned up.

- [x] **Step 1 (E2E):** Write `tests/e2e/batch-edit-import-history.spec.ts` covering all user-visible flows (including global amount hiding and encrypted/404 paths) and run `npm run test:e2e -- tests/e2e/batch-edit-import-history.spec.ts`.
- [x] **Step 2 (DOCS & WIKI):** Update `/help` copy in `src/lib/i18n.ts`, update `README.md`, create `docs/wiki/import-dedupe-and-history.md`, and add its index entry in `docs/wiki/wiki.md`.
- [x] **Step 3 (SECURITY & FULL VERIFY):** Sync `package.json` and `package-lock.json` version to `1.71.0`; run full `npm run verify:full` in the worktree and execute security review per `skills/billboard-security-review/SKILL.md` (`$security-review` + BillBoard rules).
- [x] **Step 4 (GIT FINALIZE & DEPLOY CHECKPOINT):** Complete `git-workflow` `finalize` (commit spec, plan, wiki, code, tests, and version bump as one cohesive `v1.71.0` feature commit; refresh and rebase onto `origin/master`; fast-forward merge into `master`; push `master` and verify remote SHA; restart production service via `.\ops\windows\start-production.ps1` and verify health/login smoke check; clean up worktree junction, worktree, and local feature branch).
