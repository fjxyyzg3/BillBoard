> 摘要：跨来源导入两级去重评分、成员重算覆写保留、导入历史管理与批次记录回溯的设计边界与约定。

# 跨来源导入去重与导入历史管理

本文记录 BillBoard 在零 Schema 变更前提下实现的跨来源导入两级去重评分、未完成与已完成导入历史管理，以及记录页批次筛选和批量修改联动的核心约定与边界。

## 跨来源两级去重

### 硬过滤前提

跨来源疑似重复候选匹配发生在导入解析写入 `ImportDraftRow` 时（由 `src/lib/imports/cross-source-dedupe.ts` 与 `src/lib/imports/drafts.ts` 协同完成），须同时满足以下前提：

- 所属家庭一致且 `deletedAt === null`；
- 与待导入行同 `Asia/Shanghai` 日期、同整数分 `amountFen`；
- 交易方向 `type`（`EXPENSE` / `INCOME`）完全一致，收支相反不再命中疑似重复；
- 来源 `source` 不同（同源重复仍走长期 `sourceFingerprint` 唯一索引，且包含软删除历史）。

### 确定性两级评分与时间精度

命中硬前提的候选按确定性规则划分为两级，并存储在既有受保护 JSON 列 `ImportDraftRow.duplicateCandidates` 中：

- **时间精度区分**：招商银行流水（`source === "cmb"`）固定为日级；手工记录（`source === null`）在上海时刻恰好为 `00:00:00.000` 时视作日级；其余来源按精确时分秒比较。
- **双向非敏感渠道匹配（`channelMatched`）**：
  - 微信支付／支付宝导入行匹配已有招行记录：解析阶段仅在内存中将命中「招商银行／招行」且排除「信用卡／贷记卡」的支付方式映射为 `paymentChannelHint = "cmb"`（不持久化银行卡号、尾号或原始支付方式），并与已有招行记录文本中的「财付通／微信」或「支付宝」互相印证。
  - 招行导入行匹配已有微信支付／支付宝记录：由于已入库微信／支付宝记录不持久化原始支付方式，当招行摘要或对手信息显式包含「财付通／微信」或「支付宝」且与候选记录 `source` 一致时，记为 `channelMatched = true`。**已知边界**：该方向为基于招行文本的单侧渠道推断，若用户同日用同一平台非招行借记卡发生同金额消费，仍可能提示高度疑似并由用户在核对卡片中手动改为导入。
- **备注相似度（`NOTE_SIMILAR`）**：先剔除结构前缀（`交易对方：`、`商品：`、`招商银行：`、`对手信息：`）及通用支付／银行停用词（如「快捷支付」「银联快捷支付」「财付通」「微信支付」「支付宝」「招商银行」「一卡通」「借记卡」「储蓄卡」「消费」「支付」「转账」等）和标点空白，仅按剩余有效词元计算包含或重合度（重合总长 ≥ 2 且占较短有效文本 ≥ 40%）。
- **高度疑似（`confidence = "high"`）**：要求 `row.actorMemberId === candidate.actorMemberId`，且满足以下任一条件：
  1. 双方均为精确时间且 `|Δt| ≤ 15 分钟`；
  2. `channelMatched === true`；
  3. 满足 `NOTE_SIMILAR` 且（任一方为日级或 `|Δt| ≤ 2 小时`）；
  4. 候选为手工记录（`source === null`）且（任一方为日级或 `|Δt| ≤ 2 小时`）。
- **低度疑似（`confidence = "low"`）**：其余命中硬前提的候选（如不同成员同日同额消费、同成员精确时刻相距较远且无渠道或备注重合、微信／支付宝招行信用卡支付对招行借记卡等）。

候选列表按 `high` 优先、`occurredAt` 升序排列。行内最高候选等级为 `high` 时默认 `userDecision = SKIP`；全为 `low` 时默认 `userDecision = KEEP` 并展示温和提示。缺少 `confidence` 字段的历史旧草稿候选一律保守按 `high` 解释。

### 成员变更重算与人工覆写保留

在未完成草稿中保存「账单归属成员」（`savePaymentImportDraftOwnerMember`）或「成员映射」（`saveImportDraftMemberMappings`）时：

- 在 `120_000` ms 事务内，仅对 `actorMemberId` 实际变化且含候选的行重算等级与理由，并以 500 行为一块批量写回（加密家庭复用 `bulkReplace` 重封，未加密家庭执行批量 SQL 更新）。
- **人工覆写判定**：先根据重算前的旧候选推导原默认决定（`high -> SKIP`，`low -> KEEP`）。若当前 `row.userDecision` 与原默认一致，则随新最高等级刷新默认决定；若已不一致，则视为人工手动调整并保留原 `userDecision`。
- `savePaymentImportDraftOwnerMember` 同步更新 `CATEGORY_MAPPING_IGNORED` 行的 `actorMemberId` 与候选评分，同时保持其 `USER_SKIPPED` / `SKIP` 状态不变，确保后续取消忽略分类时按最新成员与最高候选等级恢复默认决定；普通手工 `USER_SKIPPED`、受保护退款行、`INVALID` 与 `SOURCE_DUPLICATE` 保持不变。

## 导入历史与批次记录回溯

### 未完成草稿与已完成批次的保留边界

- `/records/import/history` 集中展示本家庭全部 `PENDING` 草稿（按创建时间倒序）与分页 `COMPLETED` 批次（按 `completedAt desc, id desc`，每页 20 条，越界页码自动钳制）。`/records/import` 上传空态同步展示最新 3 份未完成草稿及总数入口。
- 任意有效成员均可经二次确认放弃本家庭的 `PENDING` 草稿（含因原创建人退出或目标账本归档而受阻的草稿）；`deletePendingImportDraft` 按 `Household` → `HouseholdMember/User` → `AppSession` → `ImportDraft FOR UPDATE` 锁序严格校验 `status === PENDING` 后级联删除。
- **严禁删除或撤回已完成导入批次**：`ImportDraft` 与 `ImportDraftRow` 承载同源指纹唯一去重与招商银行退款历史关联，任何删除 `COMPLETED` 草稿的请求均在服务端被拒绝。
- **已完成批次计数守恒**：历史页与 `/records/import?draft=<id>` 完成摘要页统一口径——`imported` 计 `userDecision === KEEP && status ∈ {READY, POSSIBLE_DUPLICATE}`，`userSkipped` 计 `status === USER_SKIPPED || (status === POSSIBLE_DUPLICATE && userDecision === SKIP)`，`sourceDuplicate` 与 `invalid` 按原状态计，四项之和恒等于 `total`；历史页另行展示该批在全家庭中 `deletedAt === null` 的当前有效交易笔数。

### 记录页批次筛选、批量修改与导出联动

- 已完成批次的「查看入账记录」跳转到 `/records?mode=all&ledger=all&importDraft=<draftId>`，复用既有 `Transaction(household_id, source, source_fingerprint)` 唯一索引追踪该批次导入的交易。
- 服务端严格隔离内部批次谓词 `CompletedImportBatchQuery`（仅加密路径在内存中持有 `fingerprints: ReadonlySet<string>`）与纯标量展示 DTO `ImportBatchBanner`，来源指纹绝不进入 `encodeViewData`、页面 props 或 `RecordListItem`。
- 未加密记录查询与导出采用数据库侧对 `"ImportDraftRow"` 的 `EXISTS` 关联过滤，避免大导入批次拼接万级 `IN (...)` 参数；加密家庭在单次 `RepeatableRead` 解密游标扫描内同时产出全家庭 `activeCount` 与当前筛选结果。
- 传入非法、多值、未完成或跨家庭 `importDraft` 时，`/records`、`/records/search` 与加密 `/api/household/view` 统一返回 HTTP 404（不泄露存在性）；`POST /api/records/export` 在申请 `export` 租约前及 `recheck()` 校验 `filters.importDraftId`，无效时返回 400 且不扣除窗口额度。
- 在批次视图或常规记录页均可开启当前页多选批量修改（每次 1–100 笔，归档账本只读行禁用、混合收支禁用分类修改、不包含批量删除），由 `batchUpdateTransactions` 按统一锁序原子更新并逐笔记录 `TRANSACTION_UPDATED` / `TRANSACTION_MOVED` 审计及一条白名单汇总 `AppEvent`。

## 来源

- `docs/scope/2026-12-16-batch-edit-import-dedupe-history.md`
- `src/lib/imports/cross-source-dedupe.ts`
- `src/lib/imports/history.ts`
- `src/lib/transactions/batch-update-transactions.ts`
