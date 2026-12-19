# Remove Household Encryption Implementation Plan

> **For agentic workers:** REQUIRED SKILL: Use implement to execute this plan task-by-task. Respect the handed-off git_state: inherit prepared, otherwise prepare; use git-workflow for checkpoint/finalize. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 彻底移除 BillBoard 的家庭账本加密与导出临时文件落盘加密，同步清理数据库表列、ORM 代理、前后端接口、OPS 遮罩、帮助页演示与双端原生客户端权限，同时完整保留非加密授权、资源并发计费、对账回收与浏览器草稿恢复能力。
**Scope Source:** `docs/scope/2026-12-18-remove-household-encryption.md`
**Architecture:** 以单条带 4 类异常态 PL/pgSQL 前置防呆的正向迁移删除 3 张加密表与 12 张表加密列及 `BillAnalysisRequest` 模式列；去掉 `src/lib/db.ts` 的 `encryptionDatabase` 拦截代理并迁出 `canonicalJson`、显式列批量更新与通用受限请求体读取函数后删除 `src/lib/encryption/`；全站页面直接服务端渲染并通过 `AppShell` 透传 `accountId`，以 best-effort 轻量清理模块接管登出状态与旧库清理，导出恢复私有目录分块流式读写，双端原生客户端清理密钥桥接与摄像头权限。
**Tech Stack:** Next.js 16 (App Router, Server Actions), React 19, TypeScript, Prisma 6 + PostgreSQL 17, Vitest, Playwright, Android (Java/Gradle), Windows Desktop (Electron/Node test).
**Verification:** `npm run test:prepare`, `npm run verify:full`, `npx vitest run tests/integration/encryption-removal-migration.test.ts`, `node --import tsx ops/reports/reap-bill-analysis.mjs` 退出检查, `npm run android:check`, `npm run desktop:check`, 以及按 `skills/billboard-security-review/SKILL.md` 执行安全审查。

---

### Task 1: Worktree 依赖准备、Prisma Schema 与正向删库迁移

**Files:**
- Create: `prisma/migrations/20261218000000_remove_household_encryption/migration.sql`
- Create: `tests/integration/encryption-removal-migration.test.ts`
- Modify: `prisma/schema.prisma`

**Acceptance:** 隔离 PostgreSQL 17 数据库中，常规非加密业务库（含稳定 `UNENCRYPTED` 家庭残留 `sealed_key_ring`）应用新迁移后加密表与列全部删除且其余数据逐行不变；4 类异常态（非 `UNENCRYPTED` 或非空 `active_operation_id`、非终态 `EncryptionOperation`、任意业务表非空 `encrypted_payload`/`encryption_revision`、非 `UNENCRYPTED` 的 `BillAnalysisRequest.config_mode`）均报错回滚；空库按顺序全链重放无任何加密结构且核心业务表与 `ResourceExecution`/`VoiceProcessingAdmission` 完整存在。

- [x] **Step 1:** 在隔离 worktree `.worktrees/remove-household-encryption` 中准备独立 `node_modules`（严禁与主工作区共享，避免 `prisma generate` 污染主工作区）与 `desktop/node_modules`，核实本地 PostgreSQL 17 开发库可连接。
- [x] **Step 2:** 按 `tests/integration/diagnostic-removal-migration.test.ts` 模式新建 `tests/integration/encryption-removal-migration.test.ts`，覆盖常规升级无损（含已关闭加密家庭残留 `sealed_key_ring`）、4 类异常态前置中止回滚、以及空库全链重放 3 组场景；先运行该测试确认在新增迁移文件前处于 RED 失败状态。
- [x] **Step 3:** 编写 `prisma/migrations/20261218000000_remove_household_encryption/migration.sql`（开头执行 PL/pgSQL 4 类异常态断言，随后删除 `EncryptionStaging`、`EncryptionOperation`、`HouseholdEncryption`、12 张表 `encrypted_payload`/`encryption_revision` 与 `BillAnalysisRequest.mode_revision`/`config_mode`），并同步更新 `prisma/schema.prisma` 移除对应模型、关系与字段。
- [x] **Step 4:** 在 worktree 中执行 `npx prisma generate` 并运行 `npx vitest run tests/integration/encryption-removal-migration.test.ts`，验证全部用例 GREEN 通过。
- [x] **Step 5:** 遵循 `docs/user/git-preferences.md` 检查当前工作单元 diff（本仓库偏好不在任务分支为中间阶段额外创建独立提交，记录验证结果待整体验收后统一按工作单元或最终 feature 提交完成 checkpoint）。

---

### Task 2: 迁出共享工具、移除 `src/lib/encryption/` 与重构后端业务及导出

**Files:**
- Create: `src/lib/canonical-json.ts`
- Create: `src/lib/http/bounded-body.ts`
- Delete: `src/lib/encryption/`（全部 19 个文件）
- Delete: `src/lib/exports/encrypted-file.ts`
- Delete: `src/lib/reports/bill-analysis-task-context.ts`
- Delete: `ops/encryption/verify-recovery.mts`
- Modify: `src/lib/db.ts`
- Modify: `src/lib/auth/household-context.ts`
- Modify: `src/lib/resources/admission.ts`
- Modify: `src/lib/exports/workbook.ts`, `src/lib/exports/service.ts`
- Modify: `src/lib/ops/dashboard.ts`, `src/lib/ops/event-metadata.ts`, `src/lib/ops/record-event.ts`
- Modify: `src/lib/records/list-records.ts`, `src/lib/records/search-token.ts`
- Modify: `src/lib/imports/category-mapping-rules.ts`, `src/lib/imports/cmb-refund-history.ts`, `src/lib/imports/drafts.ts`, `src/lib/imports/history.ts`
- Modify: `src/lib/transactions/natural-language-entry.ts`, `src/lib/transactions/query-category-preferences.ts`, `src/lib/transactions/entry-context.ts`
- Modify: `src/lib/reports/query-home-report.ts`, `src/lib/reports/query-report-analytics.ts`, `src/lib/reports/bill-report-http.ts`, `src/lib/reports/bill-analysis-runtime.ts`, `src/lib/reports/bill-analysis-store.ts`, `src/lib/reports/bill-analysis-service.ts`, `src/lib/reports/bill-analysis-owner.ts`, `src/lib/reports/bill-analysis-snapshot.ts`, `src/lib/reports/bill-analysis-types.ts`, `src/lib/reports/bill-analysis-controller.ts`, `src/lib/reports/bill-reconciliation-snapshot.ts`, `src/lib/reports/bill-reconciliation-receipts.ts`, `src/lib/reports/bill-reconciliation-application.ts`, `src/lib/reports/bill-reconciliation-application-protocol.ts`, `src/lib/reports/bill-reconciliation-controller.ts`
- Modify: `src/lib/ios-install.ts`, `ops/reports/reap-bill-analysis.mjs`

**Acceptance:** 全后端不再依赖 `src/lib/encryption/` 或 `physicalDb`；导出改为在私有 `0700` 临时目录直接流式写入并按 128 KiB 分块直读 `.xlsx`（无 `BBEF1` 头）；`bill-reconciliation-receipts.ts` 与 `bill-reconciliation-snapshot.ts` 不再查询 `encrypted_payload` 且保留明文字节／行数预算；`bill-reconciliation-application.ts` 保留 `clock_timestamp()` 会话复核；搜索令牌仅保留 `v3`；`ops/reports/reap-bill-analysis.mjs` 改用 `db` 正常断开连接退出。

- [x] **Step 1:** 新建 `src/lib/canonical-json.ts`（保留严格规范化 JSON 与字节上限）和 `src/lib/http/bounded-body.ts`（`readBoundedBody` 及抛出 `TOO_LARGE`/`TIMEOUT`/`INVALID` 的 `BoundedBodyError`），更新 `src/lib/ios-install.ts` 改用 `readBoundedBody`。
- [x] **Step 2:** 简化 `src/lib/db.ts` 仅导出标准 `PrismaClient` 实例 `db`，更新 `ops/reports/reap-bill-analysis.mjs` 与 `src/lib/reports/bill-analysis-owner.ts` 改为导入 `db`；在 `src/lib/imports/drafts.ts` 与 `src/lib/reports/bill-reconciliation-application.ts` 中分别以显式列 `jsonb_populate_recordset` 辅助函数替代通用 `bulkReplace`。
- [x] **Step 3:** 移除 `src/lib/resources/admission.ts`、`src/lib/auth/household-context.ts`、`src/lib/ops/*`、`src/lib/records/*`（仅保留 `v3` 搜索令牌）、`src/lib/imports/*`、`src/lib/transactions/*`（含删除 `protectedDraftSchema`）中的所有 `isEncryptedRequest`/`getEncryptionContext`/`householdEncryption` 分支与加密扫描代码。
- [x] **Step 4:** 重构 `src/lib/exports/workbook.ts` 与 `src/lib/exports/service.ts` 删除 `encrypted-file.ts` 加密逻辑，改为直写私有 `0700` 临时文件并按 128 KiB 分块 `FileHandle.read()` 流出，保留 `recheck()`、`O_NOFOLLOW`、`dev`/`ino`/`size` 校验、32 MiB／十万行／超时与租约清理。
- [x] **Step 5:** 清理 `src/lib/reports/*`：删除 `bill-analysis-task-context.ts`，移除 `bill-reconciliation-receipts.ts` 与 `bill-reconciliation-snapshot.ts` 中 4 处无条件 `encrypted_payload` 原生 SQL（改为 `octet_length(definition::text)` 与明文条件分页并保留容量护栏），在 `bill-reconciliation-application.ts` 中保留 `SELECT clock_timestamp() AS now` 会话复核，移除全部 `modeRevision`/`configMode`/`ENCRYPTION_CHANGED` 引用。
- [x] **Step 6:** 删除 `src/lib/encryption/` 与 `ops/encryption/verify-recovery.mts`，确认无残留导入（`git grep` 核查），进入 Task 3 联调编译与 checkpoint。

---

### Task 3: 重构 API Routes、Server Actions、页面、组件、`/help` 与配置

**Files:**
- Create: `src/lib/client/browser-state-cleanup.ts`
- Create: `src/components/browser-state-lifecycle.tsx`
- Delete: `src/app/api/household/encryption/route.ts`, `src/app/api/household/view/route.ts`
- Delete: `src/components/encrypted-form.tsx`, `src/components/encryption-code-scanner.tsx`, `src/components/encryption-gate.tsx`, `src/components/encryption-lifecycle.tsx`, `src/components/encryption-provider.tsx`, `src/components/encryption-settings.tsx`
- Delete: `public/images/help/encryption-zh-CN.png`, `public/images/help/encryption-en-US.png`
- Modify: `src/app/layout.tsx`, `src/app/(app)/layout.tsx`, `src/app/account/layout.tsx`, `src/app/account/household/page.tsx`, `src/app/account/actions.ts`, `src/app/help/page.tsx`
- Modify: 8 个业务页 `src/app/(app)/*/page.tsx`、`src/app/(app)/records/reconcile/loader.ts`、`src/app/(app)/records/import/view.tsx`
- Modify: 全部受影响 Server Actions 与 API Routes（`add/actions.ts`, `add/natural-language-actions.ts`, `records/actions.ts`, `records/search/route.ts`, `records/import/actions.ts`, `records/import/agent-actions.ts`, `records/import/history/actions.ts`, `records/import/mappings/actions.ts`, `ledgers/actions.ts`, `api/records/export/route.ts`, `api/voice/entry/route.ts`, `api/voice/transcribe/route.ts`）
- Modify: `src/components/app-shell.tsx`, `src/components/app-shell-view.tsx`, `src/components/desktop-account-safety.tsx`, `src/components/desktop-update-provider.tsx`, `src/components/ios-update-provider.tsx`, `src/components/bill-analysis-provider.tsx`, `src/components/natural-language-provider.tsx`, `src/components/transaction-form.tsx`, `src/components/transaction-editor-drawer.tsx`, `src/components/records-list-client.tsx`, `src/components/records-filter-bar.tsx`, `src/components/record-export.tsx`, `src/components/import-category-mapping-form.tsx`, `src/components/import-category-mapping-manager.tsx`, `src/components/import-history-discard-button.tsx`, `src/components/import-review-panel.tsx`, `src/components/ledger-management.tsx`, `src/components/account-access-state.tsx`, `src/components/identity-form.tsx`, `src/components/identity-link.tsx`, `src/components/help-showcase.tsx`, `src/components/help-showcase-scenes.tsx`, `src/components/help-showcase.module.css`
- Modify: `src/lib/i18n.ts`, `next.config.ts`, `ops/nginx/billboard-location.conf`

**Acceptance:** TypeScript 编译与 `npm run lint` 零错误；8 个业务页直接服务端渲染；`AppShell` 透传 `accountId` 至 `DesktopUpdateProvider` 与 `BillAnalysisProvider`（含 React `key`）；`IosUpdateProvider` 与 `DesktopAccountSafety` 无加密依赖；登出／重认证／切号 best-effort 清理本地状态与旧 IndexedDB 且不阻断服务端登出；`/records/search` 将超限／超时／非法映射为 `413`/`408`/`400`；`/help` 移除 `security` 演示区及第 9 章并动态显示 FAQ 为 `09`；`Permissions-Policy` 为 `camera=()` 且保留 `microphone=(self)`。

- [x] **Step 1:** 新建 `src/lib/client/browser-state-cleanup.ts`（best-effort 清理 `sessionStorage` 记账草稿／队列、`localStorage` 对账指针、`billboard:encryption-identity:v1` 与 `billboard-household-keys-v1` IndexedDB，并通过 `BroadcastChannel("billboard-browser-state")` 广播）及 `src/components/browser-state-lifecycle.tsx`（含 `<BrowserStateLifecycle />` 与不阻断提交的 `<AccountSignOutForm />`）。
- [x] **Step 2:** 删除 `/api/household/encryption`、`/api/household/view`、6 个加密组件与 2 张帮助页加密截图；更新全部 Server Actions 与 API Routes 移除加密包装、参数与错误映射，将 `/records/search/route.ts` 改为使用 `readBoundedBody` 并映射 `TOO_LARGE`->413、`TIMEOUT`->408、`INVALID`->400，简化 `/api/voice/entry`（移除加密 POST `query`）与 `/api/voice/transcribe`（移除加密 multipart）。
- [x] **Step 3:** 更新 `src/app/layout.tsx`、`src/app/(app)/layout.tsx`、`src/components/app-shell.tsx`、`src/components/app-shell-view.tsx` 透传 `accountId={user.id}` 至 `DesktopUpdateProvider` 与 `BillAnalysisProvider`（必填 `accountId` 并纳入 React `key`）；移除 8 个业务页模式门禁、`reconcile/loader.ts` 加密分支、`import/view.tsx` 的 `<EncryptedForm>` 以及 `/account/household` 的 `<EncryptionSettings>`。
- [x] **Step 4:** 改造 `IosUpdateProvider`、`DesktopAccountSafety`（直接 `ready: true, busy: false`）、`DesktopUpdateProvider`、`BillAnalysisProvider`、`NaturalLanguageProvider`（直接 `window.sessionStorage`）、`TransactionForm`（直接 `window.sessionStorage`）、业务表单／操作组件及 `AccountAccessState`/`IdentityForm`/`IdentityLink`（改用 best-effort 轻量清理）。
- [x] **Step 5:** 更新 `src/app/help/page.tsx`（FAQ 目录号改为 `String(labels.chapters.length + 1).padStart(2, "0")`）、`help-showcase.tsx`/`help-showcase-scenes.tsx`/`help-showcase.module.css`（移除 `security` 演示区）、`src/lib/i18n.ts`（删除 `getEncryptionMessages` 与 `security`/第 9 章文案，清理其余章节、FAQ、`desktopUpdate`、`identity.errors`、`billAnalysis`/`billReconciliation` 的残余加密文案）、`next.config.ts` 与 `ops/nginx/billboard-location.conf`。
- [x] **Step 6:** 运行 `npx tsc --noEmit` 与 `npm run lint`，确认零类型与 lint 报错，记录本单元检查点结果（checkpoint）。

---

### Task 4: 清理 Android 与 Windows Desktop 源码、权限、版本号与测试

**Files:**
- Delete: `android/app/src/main/java/com/billboard/app/HouseholdKeyBridge.java`, `android/app/src/main/java/com/billboard/app/HouseholdKeyStore.java`
- Delete: `android/app/src/test/java/com/billboard/app/HouseholdKeyBridgeTest.java`, `android/app/src/test/java/com/billboard/app/HouseholdKeyCameraGateTest.java`, `android/app/src/test/java/com/billboard/app/HouseholdKeyStoreTest.java`, `android/app/src/androidTest/java/com/billboard/app/HouseholdKeyDeviceTest.java`
- Modify: `android/app/src/main/java/com/billboard/app/MainActivity.java`, `android/app/src/main/AndroidManifest.xml`
- Modify: `desktop/src/main.mjs`, `desktop/src/policy.mjs`, `desktop/src/messages.mjs`, `desktop/test-windows.mjs`, `desktop/test-web.mjs`, `desktop/tests/fixtures/windows-page.html`, `desktop/tests/policy.test.mjs`
- Modify: `package.json`, `package-lock.json`, `desktop/package.json`, `desktop/package-lock.json`（同步版本至 `1.73.1`）

**Acceptance:** Android 不再含密钥桥接／存储与 `CAMERA` 权限且保留 `WebStorage` 持久化，`npm run android:check` 通过；Windows Desktop 移除摄像头／剪贴板权限与 `.json`/`.txt` 下载规则、保留 `audio`/`blob:`/`.xlsx`、`test-windows.mjs` 与 `test-web.mjs` 改为新口径、版本号与根 `1.73.1` 一致，`npm run desktop:check` 通过；本次不构建或发布 APK/EXE。

- [x] **Step 1:** 删除 Android 2 个密钥源文件与 4 个加密／相机测试文件；清理 `MainActivity.java` 中的 `householdKeys`/`cameraGate`/`cameraPermission`/`VIDEO_CAPTURE` 逻辑（保持不恢复 `WebStorage.deleteAllData()`）；清理 `AndroidManifest.xml` 中的 `CAMERA` 权限与相机硬件特性声明。
- [x] **Step 2:** 运行 `npm run android:check`，确认 `:app:lintDebug :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest` 全部通过。
- [x] **Step 3:** 清理 `desktop/src/main.mjs`、`desktop/src/policy.mjs`、`desktop/src/messages.mjs` 中的 `video`、`clipboard-sanitized-write`、camera 提示与 `.json`/`.txt` 下载白名单；改造 `desktop/tests/policy.test.mjs`、`desktop/test-windows.mjs`（`.xlsx` 下载、`camera=()`、非加密 `localStorage` 持久化）、`desktop/tests/fixtures/windows-page.html` 与 `desktop/test-web.mjs`（移除加密开启流程、冷重启 UUID 断言与已删 Prisma 表清理）。
- [x] **Step 4:** 将 `package.json`、`package-lock.json`、`desktop/package.json` 与 `desktop/package-lock.json` 根项目版本同步更新为 `1.73.1`，运行 `npm run desktop:check`，确认独立锁、版本、语法与桌面行为单测全部通过，记录检查点结果（checkpoint）。

---

### Task 5: 迁移保留的非加密测试、删除加密测试并执行全量验证

**Files:**
- Create: `tests/integration/resource-deferred-charge.test.ts`
- Delete: 全部纯加密 `tests/unit/encryption-*.test.*`、`tests/integration/encryption-*.test.*`、`tests/integration/bill-analysis-encryption.test.ts`、`tests/integration/bill-reconciliation-encryption.test.ts`、`tests/e2e/household-encryption.spec.ts`
- Modify: `tests/integration/record-export.test.ts`, `tests/integration/records-search-route.test.ts`, `tests/unit/bill-reconciliation-lifecycle.test.tsx`, `tests/unit/bill-analysis-panel.test.tsx`, `tests/unit/security-config.test.ts`, `tests/e2e/desktop-update.spec.ts`, `tests/e2e/help.spec.ts`, `tests/e2e/db-cleanup.ts`, `tests/integration/server-action-exports.test.ts` 以及其他引用已删加密符号的测试文件

**Acceptance:** 保留的非加密回归（5 组 `ResourceExecution` 延迟扣额用例、十万行通过与第 100,001 行拒绝导出及无 `BBEF1` 头／分块读取断言、对账指针清理、`/records/search` 413/408/400、桌面更新忙碌保护）全部通过；`npm run test:prepare`、`npm run verify:full` 以及 `ops/reports/reap-bill-analysis.mjs` 退出检查全部通过。

- [x] **Step 1:** 从 `tests/integration/encryption-deferred-resource.test.ts` 迁出 5 组非加密延迟扣额集成测试至 `tests/integration/resource-deferred-charge.test.ts`；将 `tests/integration/encryption-export-capacity.test.ts` 的十万行通过与第 100,001 行拒绝用例迁入 `tests/integration/record-export.test.ts` 并新增临时文件无 `BBEF1` 头及分块读取验证。
- [x] **Step 2:** 删除全部纯加密 unit/integration/e2e 测试文件，更新 `tests/unit/bill-reconciliation-lifecycle.test.tsx`、`tests/unit/bill-analysis-panel.test.tsx`、`tests/unit/security-config.test.ts`、`tests/integration/records-search-route.test.ts`、`tests/integration/server-action-exports.test.ts`、`tests/e2e/db-cleanup.ts`、`tests/e2e/desktop-update.spec.ts`、`tests/e2e/help.spec.ts` 及任何其他受影响测试。
- [x] **Step 3:** 执行 `npm run test:prepare` 更新 `billboard_integration_test` 与 `billboard_e2e_test`。
- [x] **Step 4:** 执行 `npm run verify:full`，并对 `ops/reports/reap-bill-analysis.mjs` 执行 dry/help/连接退出核验；如有失败定位根因修复后按 `AGENTS.md` §6 重跑完整或受影响范围直至全量通过，记录检查点结果（checkpoint）。

---

### Task 6: 文档、Wiki、Runbook 同步、安全审查与 Git／发布收尾

**Files:**
- Delete: `docs/runbooks/household-encryption.md`
- Modify: `README.md`, `docs/runbooks/home-network-checklist.md`, `docs/runbooks/windows-exe.md`, `docs/runbooks/restore.md`
- Modify: `docs/wiki/household-encryption.md`, `docs/wiki/wiki.md`, `docs/wiki/households-and-ledgers.md`, `docs/wiki/ai-bill-analysis.md`, `docs/wiki/home-trends.md`, `docs/wiki/import-dedupe-and-history.md`, `docs/wiki/natural-language-accounting.md`, `docs/wiki/android-app.md`, `docs/wiki/windows-app.md`

**Acceptance:** 9 篇 wiki、README 与受影响 runbook 均与代码真实现状一致（`restore.md` 写明恢复旧备份后、开放服务前应用当前迁移及含密文备份拒绝边界，`windows-exe.md` 更新桌面基线）；全仓零真实凭据或生产入口标识；按 `skills/billboard-security-review/SKILL.md` 完成安全审查；完成最终验证、`git-workflow finalize` 与适用的生产重启健康检查（若主工作区存在未提交改动导致无法安全发布则按规则明确隔离与汇报）。

- [x] **Step 1:** 删除 `docs/runbooks/household-encryption.md`，参照 `docs/wiki/client-diagnostic-reports.md` 改写 `docs/wiki/household-encryption.md` 为移除约定记录，同步更新其余 8 篇 wiki、`README.md` 与 3 篇 runbook。
- [x] **Step 2:** 按 `skills/billboard-security-review/SKILL.md` 与 `$security-review` 对全部实际改动面执行安全审查，形成包含 Findings、Verification、Residual Risk 的审查结论。
- [x] **Step 3:** 确认最终改动对应的 `npm run verify:full`、`npm run android:check`、`npm run desktop:check` 均仍有效且通过；核对 `git status -sb`、版本号与 diff 仅含本任务改动。
- [x] **Step 4:** 在 `remove-household-encryption` 分支按 `AGENTS.md` §7.1 完成单次完整 `v1.73.1` 提交（checkpoint），再执行 `git-workflow finalize`（刷新并 rebase `origin/master`，核查主工作区既有 7 个无关未提交文件后按安全约束推进合入、推送与生产重启或按真实状态汇报阻塞点）。
