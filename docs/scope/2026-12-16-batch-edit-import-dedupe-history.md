> 由 scope skill 于 2026-12-16 生成
> 状态：已批准 2026-12-16
> 读者：实施 Agent 与审阅者

# 记录批量修改、跨来源去重优化与导入历史管理

## 目标

围绕日常整理与多来源账单导入后的高频痛点，在不改动数据库 Schema、迁移及家庭加密 v3 恢复包格式的前提下，为 BillBoard 交付第二阶段的 3 项能力：`/records` 当前页批量修改、`/records/import` 跨来源去重分级优化与候选对比、以及 `/records/import/history` 导入历史管理与批次记录回溯。所有能力同时支持未加密与加密家庭，完整保留整数分精度、`Asia/Shanghai` 时区口径、家庭授权隔离、归档账本只读、同源指纹长期去重与全局金额隐藏约束。

## 决策基线

### 需求决策

- **合并交付范围**：将「记录页批量修改」「跨来源去重优化」「导入历史管理」合并为同一第二阶段规格一次交付。
- **记录页批量修改（`/records`）**：
  - 仅支持**当前页内手动多选**（每页最多 100 笔），提供「全选本页可编辑项」与「清空选择」；归档账本的只读记录不可勾选且不计入全选。
  - 单次提交支持任意组合修改**分类**、**归属成员**、**目标账本**，未选字段保持原值；提交前展示命中笔数与拟变更字段摘要。
  - 所选记录同时包含收入与支出时，禁用「修改分类」并提示先按单一收支方向筛选或仅勾选同方向记录，仍允许修改归属成员与移动账本。
  - **不包含批量删除**（待后续回收站/误删恢复上线后再单独评估）。
- **跨来源去重优化（`/records/import`）**：
  - 跨来源候选匹配必须先按**收支方向一致**硬过滤（收支相反不再命中疑似重复）。
  - 结合**归属成员、交易时间差（区分招行日级日期与精确时分秒来源）、备注/商户相似度与支付渠道线索**将候选分为两级：**高度疑似**默认跳过（`SKIP`），**低度疑似**默认保留导入（`KEEP`）并给出温和提醒。
  - 修改草稿「账单归属成员」或「成员映射」后，立即同步重算受影响行的候选等级与默认选择。
  - 导入核对卡片直接展示候选原记录的来源、归属成员、账本、发生时间、备注摘要与命中理由，同时保留「查看原记录」完整详情弹窗。
  - 不新增「导入时合并/覆盖已有手工记录」，手工记录继续保持来源字段为空。
- **导入历史管理（`/records/import/history` + `/records` 联动）**：
  - 在 `/records/import` 顶部（与「管理分类映射」并列）提供「导入历史」入口，进入 `/records/import/history` 集中管理本家庭的**未完成草稿**（继续核对、删除放弃）与**已完成批次**（时间、来源、目标账本、操作成员、脱敏文件名、各状态笔数与当前仍有效笔数）。
  - `/records/import` 上传空态同步展示最近 3 份未完成草稿快捷提醒，可直接继续或放弃。
  - 允许有效成员删除放弃任意本家庭 `PENDING` 草稿（含因创建人退出或目标账本归档而受阻的草稿）；严禁删除 `COMPLETED` 草稿。
  - 已完成批次提供「查看入账记录」入口，跳转 `/records?mode=all&ledger=all&importDraft=<draftId>`，复用记录页搜索、汇总、按筛选导出、单条编辑及本次新增的批量修改。
  - **不做已完成导入撤回**，完整保留既有同源指纹唯一去重与招行退款历史元数据。
- **明确不做**：不修改 `prisma/schema.prisma` 或新增数据库迁移；不修改 `protectedFields` 或家庭加密 v3 恢复包格式；不做跨分页全量批量修改、批量删除、回收站、预算、自定义标签或已完成导入撤回；不在数据库持久化银行卡尾号、原始支付账号或原始上传文件名。

### 技术决策

- **零 Schema 扩展与加密兼容**：
  - 批量修改复用 `Transaction` 与既有 `LedgerAuditLog`（`TRANSACTION_UPDATED` / `TRANSACTION_MOVED`）及 `AppEvent`（`TRANSACTION_UPDATED`）。
  - 扩展 `src/lib/ops/event-metadata.ts` 白名单：放行批量编辑汇总摘要模式 `/^批量编辑 [1-9][0-9]{0,2} 笔记录$/`（`metadata` 传 `{ count }`，仅当全为单一收支方向时附带 `transactionType`），并放行 `/records/import/history` 的 `PAGE_VIEW` 路径与摘要 `"访问 导入历史"`，避免事件被白名单校验静默丢弃。
  - 跨来源候选扩展存入 `ImportDraftRow.duplicateCandidates` 既有受保护 JSON 列；对缺少 `confidence` 字段的历史旧草稿候选按 `"high"` 保守兼容，不破坏存量待处理草稿与历史加密载荷。
  - 导入历史与批次账目追踪复用 `ImportDraft` / `ImportDraftRow` 与 `Transaction(householdId, source, sourceFingerprint)` 既有全表唯一索引（对已完成批次，`userDecision === KEEP` 且 `status ∈ {READY, POSSIBLE_DUPLICATE}` 的非空 `sourceFingerprint` 与该批实际创建的交易一一对应）。
- **批量修改统一锁序与原子写入**：新增 `batchUpdateTransactions` 服务，单次上限 100 笔；在单事务内按规范锁序（`Household` → `HouseholdMember/User` → `AppSession` → 按 ID 升序排列的全部涉及源账本及目标账本 `Ledger`）复核会话、全部目标记录归属本家庭且 `deletedAt: null`、原账本未归档、目标账本有效且未归档、分类启用且与全部所选记录 `type` 匹配、若改归属则目标成员有效（不改归属时保留历史已退出成员原归属）。任一校验失败整批回滚并拒绝，不产生部分修改；通过后批量更新并逐笔按实际是否跨账本（`row.ledgerId !== targetLedgerId`）写入 `LedgerAuditLog`（跨账本记 `TRANSACTION_MOVED` 至目标账本，原已在目标账本或未改账本记 `TRANSACTION_UPDATED`），随后记录一条汇总 `AppEvent`。加密家庭经 `withHouseholdEncryption` 与 `encryptionDatabase` 自动重封（移账自动更新 `ledgerId` AAD 绑定）。
- **跨来源去重确定性评分与大草稿批量重算**：
  - 抽离纯函数模块 `src/lib/imports/cross-source-dedupe.ts` 统一处理时间精度判断、文本归一化与通用词过滤、非敏感渠道互配及两级评分。
  - 解析阶段仅在内存中将微信/支付宝 `rawPaymentMethod`（命中`招商银行`/`招行`且排除`信用卡`/`贷记卡`）映射为非敏感渠道提示 `paymentChannelHint: "cmb"`，不持久化原始支付方式文本；招行流水通过现有 `primaryCategory` / `secondaryCategory` / `note` 识别 `wechat_pay` / `alipay` 渠道，比对后仅将布尔 `channelMatched` 存入候选 JSON。
  - `saveImportDraftMemberMappings` 与 `savePaymentImportDraftOwnerMember` 统一配置长事务超时（`120_000` ms）：仅对 `actorMemberId` 实际变化且含候选的行重算，并采用分块批量写回（每块 500 行；加密模式复用 `bulkReplace`，未加密模式批量 SQL 更新），避免事务内逐行 `update` 超时。
  - 无 Schema 条件下的“人工覆写”判定口径：对 `actorMemberId` 发生变化的 `POSSIBLE_DUPLICATE` 行，先用重算前旧候选最高等级推导原默认决定（`high -> SKIP`，`low -> KEEP`）；若当前 `row.userDecision` 与原默认一致，则刷新为新最高等级对应的默认决定；若已不一致（说明用户手动调整过），则保留用户 `userDecision` 仅更新候选等级与理由。`USER_SKIPPED` 行一律保持 `USER_SKIPPED` / `SKIP` 不变；`savePaymentImportDraftOwnerMember` 额外同步更新 `CATEGORY_MAPPING_IGNORED` 行的 `actorMemberId` 与 `duplicateCandidates`（仍排除普通手工 `USER_SKIPPED`、受保护退款、`INVALID` 和 `SOURCE_DUPLICATE` 行），避免取消分类忽略时残留旧成员与旧候选等级。
- **导入历史双模式单扫、计数守恒与删除隔离**：
  - 新增 `/records/import/history` 路由，同步注册至 `householdPages`、`EncryptionGate` 与 `POST /api/household/view`（`page: "importHistory"`），加密家庭初始响应不返回财务数据。
  - 已完成历史按 `completedAt desc, id desc` 分页（每页 20 条，越界或非法页码钳制至有效范围）；未加密路径按 `["draftId", "status", "userDecision"]` 执行 `groupBy` 并用单次关联查询统计当页已完成批次的有效交易数；加密路径在单次 `RepeatableRead` 事务中对当页草稿以 `orderBy: { id: "asc" }, take: 500` 游标分块单扫 `ImportDraftRow`（受 `MAX_FINANCIAL_SCAN_BYTES` 约束）同时产出计数与指纹集，再单扫 `Transaction` 汇总当页 `activeTransactionCount`。
  - 已完成批次计数守恒口径（历史页与 `/records/import?draft=<id>` 完成摘要页同步对齐）：`imported` 计 `userDecision === KEEP && status ∈ {READY, POSSIBLE_DUPLICATE}`；`userSkipped` 计 `status === USER_SKIPPED || (status === POSSIBLE_DUPLICATE && userDecision === SKIP)`；`sourceDuplicate` 计 `status === SOURCE_DUPLICATE`；`invalid` 计 `status === INVALID`，保证四项之和等于 `total`（未完成草稿仍保持疑似重复与已跳过分开展示）。
  - `/records/import` 上传空态仅对最新 3 份 `PENDING` 草稿读取行计数，并辅以轻量 `count()` 判断是否展示「查看全部历史」。
  - `deletePendingImportDraft` 按 `Household` → `HouseholdMember/User` → `AppSession` → `ImportDraft FOR UPDATE` 锁序严格校验 `householdId` 与 `status === PENDING` 后级联删除草稿；允许清理 `INACTIVE_CREATOR` / `ARCHIVED_LEDGER` 受阻草稿，但绝不删除 `COMPLETED` 草稿。
- **记录页、加密视图 404 与导出批次联动**：
  - 严格拆分服务端内部批次谓词 `CompletedImportBatchQuery`（含 `fingerprints: ReadonlySet<string>`，绝不进入 loader 返回值、`encodeViewData` 或客户端 DTO）与前端横幅展示 DTO `ImportBatchBanner`（纯标量字段，不含指纹）。
  - 横幅 `activeCount` 固定表示**该批次在当前家庭仍有效的交易总笔数**（便于对照原始入账笔数；下方 `RecordsSummaryBar` 继续反映当前全部筛选条件下的匹配汇总）。`queryRecordsPageWithSummary` 在同一个 `RepeatableRead` 事务内产出 `records`、`summary`、`selectedRecord` 与 `batchActiveCount`：未加密路径使用数据库侧对 `"ImportDraftRow"` 的 `EXISTS` 关联过滤（避免万级 `IN (...)` 参数放大）；加密路径在单次解密扫描中内部读取 `source`/`sourceFingerprint`（不映射到 `RecordListItem`），批次模式下将 `ledgerId`/`actorMemberId` 过滤下沉至内存从而一次解密同时得到全家庭 `batchActiveCount` 与当前筛选结果。
  - `loadRecordsPage` 与 `/records/search` 规范校验 `importDraft`（单值非空、最长 128；多值、未完成或跨家庭直接 404 拒绝且不泄露存在性）。同步在 `src/app/api/household/view/route.ts` 显式捕获 Next.js `notFound()` 异常返回 `404 { error: "not_found" }`（而非 `503`），并在 `EncryptionGate` 为 `not_found` 提供无存在性泄露提示与返回 `/records` 入口。
  - `POST /api/records/export` 扩展可选 `filters.importDraftId`：在 `generateRecordExport` 申请 `export` 租约**之前**的鉴权事务（及 `recheck()`）内校验该草稿属本家庭且为 `COMPLETED`，不满足时抛出 `RecordExportError("invalid_input")` 返回 400（不扣额、不返 503、不泄露存在性）；未加密分页导出复用数据库侧 `EXISTS` 过滤避免每批循环发送万级 `IN (...)` 参数；前端 `RecordExport` 同步将 `importDraftId` 纳入 `hasDetailFilters`、`getFilterSignature`、条件摘要标签与提交载荷。
- **文案、隐藏掩码与知识沉淀**：新增 UI 金额全部复用 `MaskedAmount` / `useAmountVisibility`；同步更新 `src/lib/i18n.ts`（含 `/help` 教程）与 `README.md`；新建 `docs/wiki/import-dedupe-and-history.md` 并在 `docs/wiki/wiki.md` 登记索引。

## 设计视图

### 功能设计

#### 1. 记录页批量修改（`/records`）

- **入口与多选交互**：
  - `/records` 列表上方工具区（有记录时）提供「批量修改」开关按钮，点击进入多选模式；多选模式下点击任意可编辑行切换勾选，不再打开单条编辑抽屉。
  - 归档账本记录行显示禁用的勾选框与只读提示，无法选中；顶部多选条提供「全选本页可编辑项（N 笔）」「清空选择」和「退出批量」。
  - 切换分页、修改日期/账本/成员/搜索/明细筛选时自动清空并退出多选模式，防止误改非当前视图记录。
- **批量修改面板与校验**：
  - 选中至少 1 笔后，底部浮出/固定操作栏展示已选笔数与「批量修改」按钮，点击打开底部抽屉/面板。
  - 面板提供 3 个可选字段（默认均为「保持不变」）：
    - **分类**：仅当所选记录全部为同一种收支方向（全支出或全收入）时启用，下拉仅列出该方向的启用分类；当所选同时含收入与支出时禁用该项并显示说明提示。
    - **归属成员**：列出当前家庭全部有效成员。
    - **目标账本**：列出当前家庭全部未归档有效账本。
  - 至少选择一项变更后才启用「确认修改」；提交区明确展示即将修改的笔数与变更项摘要（如“将修改 12 笔记录：分类改为「餐饮」，移动到「家庭日常」”）。
- **结果与失败处理**：
  - 成功后关闭面板、退出多选并刷新当前列表与汇总栏，展示简洁成功提示（含更新笔数）。
  - 若期间有记录被其他成员删除、所属账本或目标账本被归档、所选成员已退出或发生加密状态变更，服务端整批拒绝并提示刷新重试，不产生部分写入。

#### 2. 跨来源去重优化（`/records/import`）

- **精准过滤与两级疑似**：
  - 同日同金额但收支方向不同的已有记录不再作为疑似重复候选。
  - 命中的跨来源候选分为两级：
    - **高度疑似**：默认选择「不导入（`SKIP`）」，标签醒目提示高度疑似重复。
    - **低度疑似**：默认选择「导入（`KEEP`）」，标签温和提示低度疑似、默认导入，可按需改为跳过。
  - 草稿概览的「疑似重复」计数卡细分展示或副标题标注高度疑似（默认跳过）与低度疑似（默认导入）笔数；修改账单归属成员或成员映射保存后，页面立即刷新重算后的疑似等级与待导入笔数。
- **核对卡片直接对比**：
  - 每条含疑似候选的核对行直接展示候选区（最多先展示 3 条，超出折叠展开），每条候选直出：**分级徽章（高度疑似 / 低度疑似）**、**命中理由标签**（如“同成员 · 时间接近”“支付渠道吻合”“备注相似”“不同成员”）、**候选来源**、**归属成员**、**账本名（含归档标记）**、**发生时间**、**金额（遵循全局隐藏）**与**备注摘要**。
  - 保留「查看原记录」按钮打开完整详情弹窗，用于核对创建人、完整备注等细节。
  - 分类映射从「待映射」或「已忽略分类」恢复为有效分类时，若行存在跨来源候选，按行内最高候选等级恢复默认选择（含高度疑似 → `SKIP`，全低度疑似 → `KEEP`）。

#### 3. 导入历史管理（`/records/import/history` 与 `/records` 联动）

- **入口与快捷续传**：
  - `/records/import` 顶栏新增「导入历史」链接（与「管理分类映射」并列），进入 `/records/import/history`。
  - `/records/import` 未打开具体草稿（上传页）时，若本家庭存在未完成草稿，在上传表单上方展示简洁的「未完成导入草稿」提示区（展示最新 3 份，超出 3 份时展示总数与「查看全部历史」链接），支持直接「继续处理」或「放弃草稿」。
- **导入历史页（`/records/import/history`）**：
  - **未完成草稿区**：按创建时间倒序展示本家庭全部 `PENDING` 草稿，每项显示来源、创建时间、目标账本（含归档标记）、创建成员（含历史身份标记）、脱敏文件名及待映射/高度疑似/低度疑似/可导入统计。未受阻草稿提供「继续处理」与「放弃草稿」；因创建人退出或目标账本归档而受阻的草稿显示受阻原因、禁用继续处理，但仍提供「放弃草稿」。点击「放弃草稿」弹出确认提示，确认后删除该未完成草稿并刷新列表。
  - **已完成导入区**：按完成时间倒序分页（每页 20 条），每项显示来源、完成时间、目标账本、操作成员、脱敏文件名、总行数、原始入账/跳过（含未导入的疑似重复）/同源重复/异常笔数及**当前仍有效笔数**。提供「查看入账记录」（原始入账 > 0 时跳转 `/records?mode=all&ledger=all&importDraft=<draftId>`）与「查看摘要」（跳转 `/records/import?draft=<draftId>`）。已完成批次不提供删除或撤回按钮。
- **记录页批次筛选联动（`/records?importDraft=<draftId>`）**：
  - 列表顶部展示「导入批次」上下文横幅，显示来源、完成时间、原目标账本、原始入账笔数与该批全家庭当前有效笔数，以及「退出批次查看」按钮。
  - 支持在该批次范围内继续叠加搜索、分类、收支方向、归属成员、账本、金额与排序筛选；`RecordsSummaryBar`、**批量修改**以及「导出」弹窗（在「应用当前列表筛选」摘要中列出该导入批次）均同步生效。
  - 切换时间范围、账本或筛选条件时保持 `importDraft` 直到用户点击「退出批次查看」；从导航直接进入 `/records` 不带 `importDraft`。
  - 若传入无效、未完成或跨家庭 `importDraft`，未加密与加密家庭均返回 404 不存在提示（不泄露存在性），加密家庭提供直接返回 `/records` 的链接。

### 技术设计

#### 整体方案

```mermaid
flowchart LR
  subgraph BatchEdit ["记录页批量修改"]
    RecordsUI["RecordsView / RecordsBatchControls"] -->|"batchIds + patch"| BatchAction["submitBatchRecordUpdate"]
    BatchAction --> BatchSvc["batchUpdateTransactions<br/>(统一锁序 + 原子校验 + 审计)"]
    BatchSvc --> EncDB["encryptionDatabase / Prisma"]
    BatchAction --> EventMeta["recordAppEvent + event-metadata 白名单"]
  end

  subgraph CrossDedupe ["跨来源去重优化"]
    Parsers["WeChat / Alipay / CMB / SuiShouJi<br/>(内存提取非敏感渠道提示)"] --> Scorer["cross-source-dedupe.ts<br/>(方向过滤 + 两级评分)"]
    Scorer --> DraftCreate["createAdmittedImportDraft"]
    MemberSave["savePaymentOwner / saveMemberMappings<br/>(120s timeout + 分块批量写回)"] -->|"新 actorMemberId 重算"| Scorer
    MappingSave["saveImportDraftMappings"] -->|"按最高等级恢复默认 KEEP/SKIP"| DraftRow["ImportDraftRow.duplicateCandidates"]
    DraftRow --> ReviewUI["ImportReviewPanel<br/>(卡片直出差异 + 理由)"]
  end

  subgraph ImportHistory ["导入历史与批次联动"]
    HistoryPage["/records/import/history<br/>(SSR + /api/household/view importHistory)"] --> HistorySvc["listImportHistory / deletePendingImportDraft"]
    HistoryPage -->|"/records?mode=all&ledger=all&importDraft=id"| RecordsLoader["loadRecordsPage"]
    RecordsLoader --> BatchQuery["resolveCompletedImportBatchQuery<br/>(内部谓词，不透传客户端)"]
    BatchQuery --> ListQuery["queryRecordsPageWithSummary<br/>(单事务单扫: 记录 + 汇总 + activeCount)"]
    BatchQuery --> ExportAPI["POST /api/records/export<br/>(租约前校验 + EXISTS / 单扫过滤)"]
  end
```

- **批量修改模块**：在 `src/lib/transactions/batch-update-transactions.ts` 实现校验与原子写入服务，在 `src/lib/ops/event-metadata.ts` 扩展批量编辑汇总事件与历史页访问白名单，在 `src/app/(app)/records/actions.ts` 暴露经 `withHouseholdEncryption` 包装的 Server Action，在 `src/components/records-list-client.tsx`（或拆分的客户端多选壳与批量修改抽屉）承接多选交互与提交流程，保持原 `RecordsView` 服务端与加密视图双路径透传兼容。
- **跨来源去重模块**：新增 `src/lib/imports/cross-source-dedupe.ts` 集中定义时间精度判定、停用词清理与文本相似度、双向非敏感渠道匹配及两级评分函数，并在 `src/lib/imports/drafts.ts` 的草稿创建、成员映射保存、账单归属成员保存、分类映射保存与行决策恢复路径中统一复用。
- **导入历史与批次筛选模块**：在 `src/lib/imports/history.ts` 实现未完成草稿列表、分页已完成批次列表（未加密 `groupBy` + 关联有效计数；加密单事务游标分块单扫）、上传空态前 3 条提醒查询、`deletePendingImportDraft` 与 `resolveCompletedImportBatchQuery`；新增 `src/app/(app)/records/import/history/{page,loader,view,actions}.tsx|ts`，注册至 `src/lib/encryption/view-data.ts`、`src/app/api/household/view/route.ts`（同步透传 404）与 `src/components/encryption-gate.tsx`；扩展 `src/lib/records/{filter,list-records}.ts`、`src/app/(app)/records/search/route.ts`、`src/lib/exports/{input,service}.ts` 与 `src/components/record-export.tsx`。

#### 关键结构

- **批量修改载荷 `BatchUpdateTransactionsInput`**：
  - `transactionIds: string[]`（去重后 `1..100` 个合法 ID）
  - `categoryId?: string`（可选，目标启用分类 ID）
  - `actorMemberId?: string`（可选，目标当前有效家庭成员 ID）
  - `targetLedgerId?: string`（可选，目标未归档账本 ID）
  - 约束：上述 3 个可选字段至少提供 1 项。
- **跨来源候选结构 `DuplicateCandidate`（向后兼容扩展，存入 `ImportDraftRow.duplicateCandidates`）**：
  - 原有必填字段：`id: string`、`amountFen: number`、`categoryId: string`、`occurredAt: string`、`source: string | null`、`type: TransactionType`
  - 新增可选字段：`actorMemberId?: string`、`ledgerId?: string`、`note?: string | null`（截断至最多 120 字摘要）、`confidence?: "high" | "low"`（缺省按 `"high"` 解释）、`reasons?: DuplicateMatchReason[]`（枚举：`SAME_MEMBER` | `DIFFERENT_MEMBER` | `TIME_CLOSE` | `TIME_FAR` | `DATE_ONLY_SOURCE` | `CHANNEL_MATCH` | `NOTE_SIMILAR` | `MANUAL_RECORD`）、`channelMatched?: boolean`。
- **两级评分规则（确定性）**：
  - 硬前提：`candidate.type === row.transactionType` 且同上海日期、同 `amountFen`、不同 `source`、`candidate.deletedAt === null`。
  - 时间精度：`source === "cmb"` 固定日级；手工记录（`source === null`）在上海时刻恰好为 `00:00:00.000` 时视作日级；其余来源为精确时分秒。
  - 双向渠道匹配 `channelMatched`：
    - 微信/支付宝导入行匹配已有招行交易：要求导入行内存中 `rawPaymentMethod` 命中 `招商银行`/`招行` 且不含 `信用卡`/`贷记卡`（`paymentChannelHint = "cmb"`），且已有招行候选文本命中对应来源渠道（微信对应 `财付通`/`微信`，支付宝对应 `支付宝`）。
    - 招行导入行匹配已有微信/支付宝交易：因已入库微信/支付宝交易不持久化支付方式，当招行行摘要/对手/备注显式识别出 `wechat_pay`（`财付通`/`微信`）或 `alipay`（`支付宝`）且与 `candidate.source` 一致时，记 `channelMatched = true`（此单侧渠道推断作为不落库支付方式的已知边界写入 wiki）。
  - 文本相似度 `NOTE_SIMILAR`：先去除结构前缀（`交易对方：`、`商品：`、`招商银行：`、`对手信息：`）与通用支付/银行停用词（`快捷支付`、`银联快捷支付`、`银联消费`、`网上支付`、`消费`、`支付`、`转账`、`财付通`、`微信支付`、`微信`、`支付宝`、`招商银行`、`一卡通`、`借记卡`、`储蓄卡`）及标点空白，提取长度 ≥ 2 的连续词元；剩余有效文本满足包含关系或重合词元总长 ≥ 2 且占较短有效文本 ≥ 40% 时判为 `NOTE_SIMILAR`。
  - `confidence = "high"` 判定：要求 `row.actorMemberId === candidate.actorMemberId`，且满足以下任一条件：
    1. 双方均为精确时间且 `|Δt| <= 15 分钟`；
    2. `channelMatched === true`；
    3. 满足 `NOTE_SIMILAR` 且（任一方为日级或 `|Δt| <= 2 小时`）；
    4. 任一方为手工记录（`source === null`）且（任一方为日级或 `|Δt| <= 2 小时`）。
  - 其余命中候选均判为 `confidence = "low"`（如不同归属成员、同成员但双方精确时间差 `> 15 分钟` 且无渠道/备注吻合、招行借记卡与微信/支付宝信用卡支付且无备注重合等）。
  - 候选列表按 `high` 优先、`occurredAt` 升序排列；行最高等级为 `high` 时默认 `userDecision = SKIP`，全为 `low` 时默认 `userDecision = KEEP`。
- **导入历史与批次查询/展示分离结构**：
  - `PendingImportDraftItem`：`id`、`source`、`fileName`、`ledgerId`、`ledgerName`、`ledgerArchivedAt`、`createdByMemberId`、`createdByMemberName`、`createdByMemberInactive`、`createdAt`、`blockedReason`、`counts`（`total`、`needsMapping`、`possibleDuplicateHigh`、`possibleDuplicateLow`、`importable`）。
  - `CompletedImportDraftItem`：`id`、`source`、`fileName`、`ledgerId`、`ledgerName`、`ledgerArchivedAt`、`createdByMemberId`、`createdByMemberName`、`createdByMemberInactive`、`completedAt`、`counts`（`total`、`imported`、`userSkipped`、`sourceDuplicate`、`invalid`、`activeTransactionCount`）。
  - `CompletedImportBatchQuery`（仅服务端内部使用）：`draftId: string`、`source: ImportSource`、`fingerprints?: ReadonlySet<string>`（仅加密路径在内存中持有；未加密路径走数据库侧 `EXISTS` 关联）。
  - `ImportBatchBanner`（纯标量展示 DTO，兼容 `encodeViewData`）：`draftId: string`、`source: ImportSource`、`completedAt: Date`、`ledgerId: string`、`ledgerName: string`、`ledgerArchivedAt: Date | null`、`importedCount: number`、`activeCount: number`。

#### 实现流程

1. **批量修改流程**：用户在 `/records` 开启多选模式并勾选当前页 1–100 笔可编辑记录 → 打开批量修改面板选择分类（混合方向时禁用）/归属成员/目标账本并确认 → 客户端经 `invokeEncryptedAction` 调用 `submitBatchRecordUpdate` → `batchUpdateTransactions` 校验输入后开启事务，按规范锁序锁定 `Household`、`HouseholdMember/User`、`AppSession` 及排序后的源/目标 `Ledger` → 查询并复核全部目标交易仍有效、未归档、分类与各笔方向匹配、成员与账本合法 → 批量更新记录并按单条 `row.ledgerId !== targetLedgerId` 写入 `LedgerAuditLog`（跨账本写 `TRANSACTION_MOVED` 至目标账本，否则写 `TRANSACTION_UPDATED`）→ 提交后写一条通过 `event-metadata.ts` 白名单的汇总 `AppEvent` → 前端退出多选并刷新页面数据与汇总。
2. **跨来源去重与重算流程**：
   - 上传解析：各来源 parser 产出 `ParsedImportRow`（WeChat/Alipay 附带内存态非信用卡 `paymentChannelHint?: "cmb"`，CMB 通过摘要/对手识别 `wechat_pay` / `alipay`）→ `findPossibleDuplicateCandidatesByKey` 查询同家庭未删同方向跨来源记录（含 `type`、`actorMemberId`、`ledgerId`、`note`；加密路径在 `scanImportTransactions` 补充对应字段）→ `scoreCrossSourceCandidates` 计算两级 `confidence` 与 `reasons` → 写入 `ImportDraftRow`（有分类且含 `high` 候选设为 `POSSIBLE_DUPLICATE + SKIP`，仅 `low` 候选设为 `POSSIBLE_DUPLICATE + KEEP`）。
   - 映射与成员变更：保存分类映射后恢复 `NEEDS_MAPPING` / `CATEGORY_MAPPING_IGNORED` 行时按行内最高候选等级设置 `SKIP` 或 `KEEP`；保存「账单归属成员」或「成员映射」在 `120_000` ms 事务锁下，更新受影响行 `actorMemberId`（账单归属更新包含 `CATEGORY_MAPPING_IGNORED` 行但不改其 `USER_SKIPPED` 状态，仍跳过手工 `USER_SKIPPED`、受保护退款、`INVALID` 和 `SOURCE_DUPLICATE`），仅对 `actorMemberId` 实际变化且含候选的行重算等级与理由、按原默认比对规则决定是否刷新 `userDecision`，并以 500 行分块批量写回（加密用 `bulkReplace`）。
   - 核对展示：`loadImportPage` 透传家庭成员（含历史成员）与账本映射给 `ImportReviewPanel`，卡片直接渲染候选差异、分级徽章与理由标签，并保留原记录弹窗。
3. **导入历史与批次查看流程**：
   - 历史页加载：`loadImportHistoryPage`（未加密 SSR 与加密 `/api/household/view` `importHistory` 共用）读取本家庭全部 `PENDING` 草稿与按 `completedAt desc, id desc` 分页的 20 条 `COMPLETED` 批次；未加密以 `["draftId", "status", "userDecision"]` `groupBy` 及单次关联查询算有效数，加密在单次 `RepeatableRead` 事务中游标分块单扫本页草稿行与有效交易。`/records/import` 空态仅查 `PENDING` 总数与最新 3 份草稿统计。
   - 放弃未完成草稿：用户确认放弃 → 调用 `discardPendingImportDraft` → 锁家庭、成员、会话及目标 `ImportDraft FOR UPDATE` → 严格校验 `status === PENDING` 后级联删除草稿并刷新页面；若期间已被并发确认完成则明确拒绝。
   - 批次筛选与导出：点击已完成批次「查看入账记录」进入 `/records?mode=all&ledger=all&importDraft=<draftId>` → `loadRecordsPage` 校验草稿归属与 `COMPLETED` 状态（失败抛 `notFound()`，加密 `/api/household/view` 映射为 `404 not_found` 由 `EncryptionGate` 展示无泄露返回页）→ `queryRecordsPageWithSummary` 在单次 `RepeatableRead` 事务中产出 `records`、`summary`、`selectedRecord` 与 `batchActiveCount`（未加密走数据库侧 `EXISTS` 关联；加密单次解密扫描同时产出）并组装纯标量 `ImportBatchBanner` → 列表顶部显示批次上下文条并无缝支持搜索（`/records/search` 同步校验 `importDraft`）、汇总、批量修改与按筛选导出（`POST /api/records/export` 在申请租约前及 `recheck()` 校验 `filters.importDraftId`，未加密导出同样采用数据库侧 `EXISTS` 过滤）。

### 预估改动面

- **批量修改与事件白名单**：`src/lib/transactions/batch-update-transactions.ts`、`src/lib/ops/event-metadata.ts`、`src/app/(app)/records/actions.ts`、`src/app/(app)/records/view.tsx`、`src/components/`（多选列表壳与批量修改抽屉组件）。
- **跨来源去重优化**：`src/lib/imports/cross-source-dedupe.ts`、`src/lib/imports/types.ts`、`src/lib/imports/sources/{wechat-pay,alipay,cmb}.ts`、`src/lib/imports/drafts.ts`、`src/lib/encryption/financial-queries.ts`、`src/app/(app)/records/import/{loader,view}.tsx|ts`、`src/components/import-review-panel.tsx`。
- **导入历史与批次联动**：`src/lib/imports/history.ts`、`src/app/(app)/records/import/history/{page,loader,view,actions}.tsx|ts`、`src/app/(app)/records/import/{loader,view,actions}.tsx|ts`、`src/lib/encryption/view-data.ts`、`src/app/api/household/view/route.ts`、`src/components/encryption-gate.tsx`、`src/lib/records/{filter,list-records}.ts`、`src/app/(app)/records/{loader,view}.tsx|ts`、`src/app/(app)/records/search/route.ts`、`src/lib/exports/{input,service}.ts`、`src/components/record-export.tsx`。
- **文案与文档**：`src/lib/i18n.ts`（中英文文案与 `/help` 教程）、`README.md`。
- **测试范围**：
  - 单元测试：批量修改输入校验与 `event-metadata` 白名单、跨来源去重评分/时间精度/通用词过滤/信用卡排除/双向渠道互配/旧候选兼容、批次筛选内存谓词与导出 `importDraftId` 校验。
  - 集成测试（覆盖未加密与加密家庭）：批量修改分类/成员/跨账本（含部分原已在目标账本）原子成功、`TRANSACTION_UPDATED`/`TRANSACTION_MOVED` 审计与汇总 `AppEvent` 落库、混合方向分类拒绝、归档账本/已删记录/跨家庭/非活跃目标成员整批拒绝与历史成员保留；跨来源同日同额异方向排除、同成员近时/双向渠道互配（含排除招行信用卡与通用摘要词）/手工高度疑似默认跳过、异成员/远时无重合低度疑似默认导入、改账单归属成员（含 `CATEGORY_MAPPING_IGNORED` 同步与人工覆写保留）与成员映射重算、分类映射恢复按等级设置默认决定；导入历史分页（含次键与越界钳制）、`POSSIBLE_DUPLICATE + SKIP` 计数守恒与当前有效笔数统计、放弃正常及受阻未完成草稿、拒绝删除已完成草稿、`/records?importDraft=<id>` 单事务单扫与跨家庭/未完成草稿 404（含 `/api/household/view` 与 `/records/search`）、按批次导出扣额前校验与拒绝不扣额。
  - E2E 测试：`/records` 多选批量改分类/成员/账本与混合方向禁用提示、归档行不可选；`/records/import` 跨来源高度/低度疑似卡片直出差异与改成员后重算；`/records/import/history` 续传与放弃未完成草稿、从已完成批次跳入 `/records?importDraft=<id>` 串联批量修改与按批次导出（含未加密/加密 404 与金额隐藏态检查）。
- **wiki 目标**：新建 `docs/wiki/import-dedupe-and-history.md`，并在 `docs/wiki/wiki.md` 补充索引条目。

## 验收

- `/records` 多选当前页多笔同方向有效记录批量修改分类、归属成员或移动账本 → 全部选中记录在单事务中原子更新，列表与 `RecordsSummaryBar` 同步刷新，各笔按实际是否跨账本生成 `TRANSACTION_UPDATED` / `TRANSACTION_MOVED` 审计且成功落库一条通过 `event-metadata` 白名单的汇总 `AppEvent`，加密家庭正常解密重封；单元测试、未加密与加密集成测试及 E2E 验证通过。
- `/records` 勾选混合收支记录、尝试包含归档账本只读行、或在并发下其中一笔已被删除/所属或目标账本被归档/传入跨家庭 ID/超过 100 笔 → 前端禁用混合方向分类修改与归档行勾选，服务端严格整批拒绝且零部分写入，不改写其他记录或原历史成员归属；集成测试与 E2E 验证通过。
- 上传跨来源账单命中同日同金额记录时 → 收支相反不再标为疑似重复；同成员近时间窗（≤ 15 分钟）、双向支付渠道匹配（微信/支付宝借记卡与招行互配，且招行信用卡不误命中）、剔除通用支付词后的备注相似或手工记录近窗口命中判为高度疑似（默认 `SKIP`），不同成员（如两人同日各花 20 元）或同成员精确时刻相距较远且无渠道/备注重合判为低度疑似（默认 `KEEP` 并提示）；核对卡片直接展示来源、成员、账本、时间、备注摘要与分级理由，且不持久化银行卡尾号或敏感账号；单元测试、集成测试（含加密家庭）与 E2E 验证通过。
- 在未完成草稿中修改微信/支付宝「账单归属成员」、随手记/招行「成员映射」或保存分类映射 → 仅对成员实际变化且含候选的行分块批量重算候选等级与理由，`POSSIBLE_DUPLICATE` 未手动覆写行随新等级更新默认选择、已手动覆写行保留原 `userDecision`，`CATEGORY_MAPPING_IGNORED` 同步更新成员与候选但不改 `USER_SKIPPED` 状态，人工 `USER_SKIPPED` 与受保护退款行不被覆盖，旧格式无 `confidence` 候选保守按高度疑似处理；集成测试与 E2E 验证通过。
- 访问 `/records/import` 上传空态与 `/records/import/history`（未加密与加密家庭）→ 上传空态仅展示最新 3 份未完成草稿与总数链接；历史页支持继续处理和二次确认放弃未完成草稿（含因创建人退出或账本归档受阻的草稿），已完成批次按完成时间与 ID 倒序分页展示守恒的四类状态计数（含将未导入 `POSSIBLE_DUPLICATE + SKIP` 计入跳过并对齐完成摘要页）及当前仍有效笔数，对已完成草稿的任何删除请求均在服务端被拒绝且招行退款元数据不受影响；集成测试与 E2E 验证通过。
- 从导入历史已完成批次点击「查看入账记录」进入 `/records?mode=all&ledger=all&importDraft=<draftId>` → 顶部显示纯标量批次横幅（不含指纹，显示原始入账与该批全家庭当前有效笔数），列表、跨分页汇总、搜索筛选、批量修改与按筛选导出（`filters.importDraftId`）均限定在该批次内且加密家庭在单次 `RepeatableRead` 解密扫描内产出一致结果；传入未完成或跨家庭 `importDraft` 时 `/records`、`/records/search` 与 `/api/household/view` 统一返回 404 不泄露存在性，导出接口在申请租约前返回 400 且不扣除窗口额度；未加密与加密家庭集成测试及 E2E 验证通过。
- 开启全局「隐藏金额」后查看批量修改界面、导入核对候选卡片与导入历史关联页面 → 所有只读财务金额统一显示纯掩码 `••••`；中英文文案、`/help` 教程、`README.md` 与 `docs/wiki/import-dedupe-and-history.md` 同步完成，且最终交付通过 `npm run verify:full` 与安全审查（`$security-review` + BillBoard 项目规则）；以验证命令输出、测试报告与安全审查结论为证据。
