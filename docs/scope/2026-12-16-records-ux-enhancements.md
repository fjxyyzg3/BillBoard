> 由 scope skill 于 2026-12-16 生成
> 状态：已批准 2026-12-16
> 读者：实施 Agent 与审阅者

# 记录查询、导出与隐私体验增强

## 目标

面向日常记账、查账与公共场合查看场景，在不改动数据库结构的前提下为 BillBoard 增加 4 项高频体验能力：记录页跨分页汇总、按当前筛选导出 Excel、历史账单快捷复制以及全局只读金额隐藏。所有能力须同时支持未加密与加密家庭，完整保留现有家庭授权、整数分精度、`Asia/Shanghai` 时区口径与弱网幂等保护。

## 决策基线

### 需求决策

- **范围边界**：本期交付搜索结果汇总、按筛选导出、复制账单、金额隐藏 4 项能力；「误删恢复」拆入下一独立批次，本期不涉及。
- **搜索结果汇总**：`/records` 常驻展示当前全部已生效筛选条件（时间范围或首页钻取范围、账本范围、归属成员、搜索词、收支方向、分类、金额条件）下的**全量匹配汇总**（跨分页），包含总笔数、支出合计、收入合计与账面结余；当筛选限定单一方向（仅支出或仅收入）时，只突出对应方向合计与笔数。
- **按筛选导出**：当 `/records` 存在搜索词、收支方向、分类或金额筛选时，导出弹窗默认沿用这些明细筛选并展示生效条件摘要，同时提供勾选开关允许一键取消（切回仅按账本、成员与日期导出全量有效记录）；无明细筛选时保持原表单。导出工作表列结构、字段隐私边界、行数／体积／时长上限及限流租约保持不变。
- **复制账单**：在 `/records` 记录详情抽屉提供「复制为新记录」，归档账本的只读历史记录同样可用。点击后跳转 `/add` 手工模式，预填原记录的收支方向、金额、分类、归属成员和备注，**发生时间重置为当前上海时间**，由用户确认或微调后手动保存为全新手工记录（不携带原导入来源与来源指纹）。已归档账本回退到当前有效记账账本，已退出或停用成员回退为当前登录成员，停用分类回退为该方向默认启用分类。
- **金额隐藏**：在手机顶栏与桌面侧栏直出「隐藏／显示金额」一键切换按钮。开启后，应用内全部只读财务金额展示（首页汇总／分类／趋势／账本分析、记录列表与汇总栏、已生效金额筛选标签、导入核对与原记录预览、AI 对账与历史分析报告、记账与语音结果提示）统一显示掩码（`••••`），不泄露金额位数、量级或正负方向；正在主动输入或筛选的金额输入框保持正常可见。开关状态按当前成员登录会话在本设备记住，切页与刷新保持，退出登录或切换账号／成员后重置为显示。
- **明确不做**：不修改 Prisma Schema 或迁移；不增加回收站、删除撤销、批量编辑或模板管理；不将金额、备注、搜索明文写入 URL 查询参数或非受保护持久化存储。

### 技术决策

- **统一记录筛选谓词与双模式单次快照**：从现有记录查询抽离共享筛选条件构造、本地化分类搜索解析与内存行谓词，供分页列表、全量汇总与 Excel 导出共用。未加密家庭在只读事务内执行 SQL 分页列表与 `groupBy` 整数分聚合；加密家庭仿照 `queryEncryptedHomeReport`，在单次 `RepeatableRead` 事务内仅解密一次，同时产出分页结果与 `RecordListSummary`，避免双重全表解密与双快照不一致。
- **导出与搜索统一校验口径**：沿用同源 `POST /api/records/export` JSON 正文通道（`no-store`、4 KiB 上限、同源校验），新增严格校验的可选明细筛选字段，不经 URL 传递财务过滤明文。导出 `amountFilter` 复用 `isRecordAmountFilter` 口径（非负整数分且 `<= 2_147_483_647`，`range` 至少填一端且 `minFen <= maxFen`）；记录页搜索框、`POST /records/search` 与导出接口统一限制搜索词 trim 后最多 200 字符。未加密家庭下推 SQL 过滤，加密家庭在分批解密流中复用同一内存谓词过滤。
- **无明文 URL 跨页复制与一次性消费**：复制跳转仅携带 `copyFrom=<transactionId>` 与目标 `entryLedger`（保留当前查看范围 `ledger`），金额与备注由 `/add` 加载器（同时覆盖未加密 SSR 与 `/api/household/view` 加密视图路径）在当前家庭权限内实时读取；`loadAddPage` 安全处理异常数组参数，当显式 `entryLedger` 在竞态下已归档或不可写时兜底回退到当前有效记账账本；无效或跨家庭 ID 安全降级为空白表单，不泄露记录存在性。
- **弱网草稿、存储保护与 URL 清理**：`/add` 收到复制预填后：若目标账本本地存在 `awaiting-confirmation` 在途提交或加密家庭受保护存储不可读（`PROTECTED_DRAFT_UNAVAILABLE`），严禁覆盖，保持原核验／冻结界面并提示；若无阻断态（含存在普通未提交 `draft` 草稿），直接以本次复制内容覆盖并初始化手工表单（不复用旧 `clientRequestId`）。消费或检测到阻断态后立即通过 `router.replace` 从 URL 剥离 `copyFrom`；`buildLedgerSelectionHref` 切换查看范围或记账账本时同步删除 `copyFrom`。`AccountingInput` 默认进入手工模式，不对模式切换施加额外禁用。
- **会话绑定无财务偏好与双壳层透传**：金额隐藏状态使用绑定当前 `householdId + memberId + appSessionId` 的偏好 Cookie `bb_amount_hidden`（仅存版本、身份与会话键及 `0|1` 标记，不含任何财务数据），并在 `signOutCurrentAccount` 显式清理，确保同账号退出重登、会话过期、OPS 撤销或切换身份均自动重置为显示。初始状态同时由 `src/app/(app)/layout.tsx`（未加密家庭）与 `src/app/api/household/view/route.ts` 的 `shell` 对象（加密家庭）透传给 `AppShellView`，避免首屏刷新闪现明文。
- **原始整数分下发与客户端即时切换**：`loadHomePage` 改为下发原始整数分与笔数（取消服务端预拼接含金额的分类摘要文案），全站只读金额统一由客户端辅助组件／Hook 按隐藏态即时切换，无需重新请求。
- **中英文与文档同步**：新增界面文案、掩码态模板与 `/help` 教程变更同步写入 `src/lib/i18n.ts`，导出规则同步更新 `README.md`。本次无新增独立架构子系统，`docs/wiki/` 不更新。

## 设计视图

### 功能设计

#### 1. 记录页搜索与筛选汇总
- 位置：`/records` 筛选栏下方、记录列表上方常驻展示。
- 展示口径：
  - 未限定方向时：展示总笔数、支出合计、收入合计与结余（带正负号）。
  - 仅筛选支出或仅筛选收入时：展示匹配笔数与该方向合计，隐藏另一方向和结余项。
  - 无匹配记录时展示 0 笔与对应零值提示，与现有列表空态一致。
- 边界行为：切换页码（第 1 页／第 2 页）时汇总数值保持当前筛选全量一致；删除、编辑或移出记录后随页面刷新重算；包含所选范围内的归档账本与历史成员记录，排除软删除记录。搜索输入框统一限制最长 200 字符。

#### 2. 按当前筛选导出 Excel
- 入口与弹窗：位于 `/records` 顶栏现有「导出」按钮。
  - 无明细筛选（仅账本、成员、日期）时：保持原弹窗结构，只展示范围、成员下拉与起止日期。
  - 存在搜索词、收支方向、分类或金额筛选之一时：弹窗新增默认勾选的「应用当前列表筛选」选项，并逐项列出即将生效的条件摘要（搜索关键词、收支方向、分类名、金额范围或精确金额）。取消勾选后置灰／收起筛选明细并切回全量导出。
- 状态同步：当页面生效的明细筛选组合发生变化后重新打开弹窗，重置「应用当前列表筛选」为默认勾选；同一次弹窗内提交失败重试时，保留用户当前勾选、成员与起止日期选择。
- 失败与边界：导出结果为 0 笔匹配记录时正常生成仅含表头的 `.xlsx` 文件；超限或非法筛选参数返回明确输入错误提示；繁忙、超时、超容量、取消及会话失效沿用现有提示与重试行为。

#### 3. 历史账单复制
- 入口：`/records` 记录详情抽屉内提供「复制为新记录」操作按钮（位于编辑表单与删除区域之间；对归档账本记录同样启用，在保存或删除提交中禁用）。
- 离开保护：若用户在抽屉中已修改字段但未保存，点击复制先触发与关闭抽屉一致的放弃修改确认，确认后基于原已保存记录跳转。
- 预填行为：跳转 `/add` 并默认处于「手工填写」模式（不禁用切换到自然语言模式），预填原记录方向、金额（精确两位小数文本）、分类、归属成员及备注（有备注时自动展开备注区），发生时间设为当前 `Asia/Shanghai` 时间，目标账本指向原记录有效账本（原账本已归档或跳转竞态中归档时回退为当前有效记账账本）。消费预填后立即清理 URL 中的 `copyFrom`，防止编辑后刷新覆写草稿或保存成功后刷新重复预填。
- 失败与降级：目标账本存在 `awaiting-confirmation` 在途请求或加密家庭受保护草稿不可读时，不覆盖原提交，保留原核验／冻结界面并清理 `copyFrom`；原记录已删除或不可访问时，安全降级为空白 `/add` 表单。

#### 4. 全局金额隐藏
- 切换入口：
  - 手机端：顶部栏右侧「更多选项」按钮左侧放置一键切换图标按钮（眼睛／闭眼图标）。
  - 桌面端：左侧导航栏顶部语言切换旁放置一键切换图标按钮。
  - 具备清晰的 `aria-pressed` 与中英文无障碍标签（隐藏金额／显示金额）。
- 遮蔽规则与覆盖范围：
  - 开启后，所有只读财务金额统一替换为纯掩码 `••••`：去掉 `¥` 前缀、正负号（`+`/`-`/`−`）与亏损红色样式差异，并基于展示文本而非真实金额长度计算字号，不透露位数、量级或正负方向。
  - 完整覆盖：
    - `/home`：支出／收入／结余汇总卡片、支出分类占比金额与摘要文本、趋势图 Y 轴刻度／选点详情／滑块 `aria-valuetext`、账本分析全部视图（含消费日历格子数值与 `title`/`aria-label`、累计支出图 Y 轴与 `aria-valuetext`、分类月度走势表单元格与 `aria-label`、金额分布与月度复盘文字）；
    - `/records`：列表行金额、搜索结果汇总栏、已生效金额筛选只读标签 chip；
    - `/records/import`：草稿核对行、疑似重复候选、退款抵扣提示与原记录预览金额；
    - `/records/reconcile`：AI 对账建议与预览、人工核对分组与影响预览、对账证据记录详情、以及历史分析报告金额；
    - `/add` 与全局反馈：手工保存成功提示、自然语言与语音任务完成反馈浮条及列表中的金额（掩码态不拼接额外 `¥`）。
  - 保持可见：`/add` 金额输入框与算式预览、记录编辑抽屉金额输入框、`/records` 金额筛选输入框，确保隐藏状态下仍可顺畅记账和筛选。
- 跨页与会话边界：切换路由、刷新页面（含加密家庭）保持当前状态；点击退出登录、会话失效重登或切换家庭／成员身份后自动重置为显示。

### 技术设计

#### 整体方案

```mermaid
flowchart LR
  subgraph RecordsPage ["/records 页面与导出"]
    Filter["共享筛选谓词<br/>(SQL where + 内存谓词)"]
    Unenc["未加密: 单只读事务<br/>list + groupBy"]
    Enc["加密: 单 RepeatableRead<br/>单次解密产出分页与汇总"]
    ExportAPI["POST /api/records/export"]
    Filter --> Unenc
    Filter --> Enc
    Filter --> ExportAPI
  end

  subgraph CopyFlow ["复制账单流程"]
    Drawer["TransactionEditorDrawer<br/>(含 entryLedger 与 ledger)"] -->|"/add?ledger=...&entryLedger=...&copyFrom=id"| AddLoader["loadAddPage<br/>(SSR / household view + 归档兜底)"]
    AddLoader -->|"initialCopy"| Form["TransactionForm<br/>(校验在途/受保护存储 -> 消费并剥离 copyFrom)"]
  end

  subgraph PrivacyFlow ["金额隐藏"]
    Cookie["会话绑定 Cookie<br/>(householdId + memberId + appSessionId + 0|1)"]
    Cookie --> UnencShell["layout.tsx -> AppShell"]
    Cookie --> EncShell["/api/household/view shell -> EncryptionGate"]
    UnencShell --> Provider["AmountVisibilityProvider"]
    EncShell --> Provider
    Provider --> Toggle["手机顶栏 / 桌面侧栏按钮"]
    Provider --> Display["MaskedAmount / useAmountVisibility"]
    SignOut["signOutCurrentAccount"] -.->|"清除 Cookie"| Cookie
  end
```

- **记录筛选与汇总模块**：在 `src/lib/records/` 封装 `buildRecordFilterWhere`、本地化分类搜索解析 `resolveSearchCategoryIds` 及内存匹配谓词 `matchesRecordFilter`。`loadRecordsPage` 在未加密模式下通过同一只读事务获取分页列表与 `groupBy` 汇总；在加密模式下通过单次 `RepeatableRead` 事务扫描解密一次，在内存中完成过滤、排序分页与 `RecordListSummary` 汇总。
- **导出协议与服务**：扩展 `src/lib/exports/input.ts` 的 Zod 校验对象（复用 `isRecordAmountFilter` 并限制 `search` 最长 200 字符）与 `src/lib/exports/service.ts` 的未加密 SQL／加密内存过滤逻辑；`RecordExport` 按明细筛选签名同步默认勾选态并在 POST JSON 中携带 `filters`。
- **复制预填链路**：`RecordsView` 向 `TransactionEditorDrawer` 透传当前查看范围 `ledgerId` 与 `view.entryLedgerId`。`loadAddPage` 读取 `copyFrom`（规范化单值），在 `copyFrom` 模式下如显式 `entryLedger` 已归档或不可写则自动回退到当前有效记账账本；按家庭权限读取单条有效交易并完成成员／分类回退后返回 `initialCopy`（纯标量字段，兼容 `encodeViewData`/`decodeViewData`）。`TransactionForm` 在草稿水合阶段优先保护 `awaiting-confirmation` 与 `PROTECTED_DRAFT_UNAVAILABLE`，无阻断态时应用 `initialCopy` 写入新草稿，并立即调用 `router.replace` 剥离 URL 中 `copyFrom`；`buildLedgerSelectionHref` 切范围或切账本时同步删除 `copyFrom`。
- **金额隐藏架构**：在 `src/lib/privacy/` 定义 `AMOUNT_VISIBILITY_COOKIE`（`bb_amount_hidden`）及绑定 `householdId + memberId + appSessionId` 的序列化／解析函数；`signOutCurrentAccount` 主动删除该 Cookie。服务端两条壳层入口（`src/app/(app)/layout.tsx` 与 `src/app/api/household/view/route.ts` 的 `shell`）均读取初始态传入 `AppShellView` 内的 `AmountVisibilityProvider`，前端切换时即时更新上下文并写回 `SameSite=Lax` Cookie。全站只读金额统一通过 `<MaskedAmount>`／`useAmountVisibility` 渲染，取消服务端预拼接金额字符串。

#### 关键结构

- **记录汇总结构 `RecordListSummary`**：
  - `totalCount: number`、`expenseCount: number`、`incomeCount: number`、`expenseFen: number`、`incomeFen: number`、`netFen: number`。
- **导出筛选载荷 `RecordExportFilters`（POST JSON 可选字段）**：
  - `type?: "income" | "expense"`
  - `categoryId?: string`（非空，最长 128）
  - `search?: string`（trim 后非空，最长 200）
  - `amountFilter?: RecordAmountFilter`（严格满足 `isRecordAmountFilter`：非负整数分、`<= 2_147_483_647`，`range` 至少填一端且 `minFen <= maxFen`）
- **复制预填结构 `TransactionCopySeed`**：
  - `sourceTransactionId: string`、`type: "income" | "expense"`、`amount: string`、`categoryId: string`、`actorMemberId: string`、`note: string`、`occurredAt: string`（当前上海时间）。
- **金额隐藏偏好 Cookie**：
  - 名称 `bb_amount_hidden`，值仅包含版本、`householdId`、`memberId`、`appSessionId` 与 `0|1` 标记；任一身份或会话键不匹配当前请求时固定返回 `false`。

#### 实现流程

1. **记录查询与汇总**：`loadRecordsPage` 解析范围、成员、搜索（限 200 字符）与金额 token → 未加密路径在只读事务中执行分页查询与 `groupBy` 聚合，加密路径在单次 `RepeatableRead` 事务内单次解密后产出分页记录与 `RecordListSummary` → 渲染 `RecordsView` 汇总条与列表。
2. **按筛选导出**：用户打开 `RecordExport` → 若页面明细筛选签名变化则重置「应用当前筛选」为 `true`，同弹窗重试则保留选择 → 提交 `POST /api/records/export` → 服务端校验同源、会话、账本与成员权限及可选 `filters`（含 `isRecordAmountFilter` 与 200 字搜索上限），申请 `export` 租约 → 在 `RepeatableRead` 事务中按未加密 SQL 条件或加密内存谓词流式写入临时加密 `.xlsx` → 复核租约与权限后流式返回并释放资源。
3. **复制账单**：用户在 `TransactionEditorDrawer` 点击「复制为新记录」→ 如存在未保存编辑先确认放弃 → 客户端路由跳转 `/add?ledger=...&entryLedger=...&copyFrom=<id>` → `loadAddPage` 兜底归档 `entryLedger` 回退并按家庭权限生成 `initialCopy` → `AccountingInput` 默认进入手工模式（不禁用模式切换）→ `TransactionForm` 校验本地存储：存在 `awaiting-confirmation` 或 `PROTECTED_DRAFT_UNAVAILABLE` 时保持原核验／冻结态，否则应用 `initialCopy` 覆盖普通草稿并展开非空备注 → 立即 `router.replace` 剥离 URL 中 `copyFrom` → 用户修改后提交，走既有 `createTransaction` 生成全新手工记录。
4. **金额隐藏**：服务端未加密 `layout.tsx` 与加密 `/api/household/view` 读取 `bb_amount_hidden` 并按 `householdId + memberId + appSessionId` 校验得到初始 `hidden` → 注入 `AppShellView` 内的 `AmountVisibilityProvider` → 用户点击手机顶栏或桌面侧栏切换按钮即时更新全站只读金额、图表刻度与无障碍文本并写回 Cookie；退出登录时由 `signOutCurrentAccount` 清除 Cookie，重登或切换身份自动回到显示态。

### 预估改动面

- **记录查询与页面**：`src/lib/records/`、`src/app/(app)/records/`（含 `/records/search/route.ts`）、`src/components/records-filter-bar.tsx` 及新增汇总展示组件。
- **导出模块**：`src/lib/exports/`、`src/app/api/records/export/route.ts`、`src/components/record-export.tsx`。
- **复制与记账表单**：`src/components/transaction-editor-drawer.tsx`、`src/app/(app)/add/`、`src/components/accounting-input.tsx`、`src/components/transaction-form.tsx`、`src/components/ledger-provider.tsx`。
- **全局金额隐藏**：`src/lib/privacy/`、`src/lib/auth/sign-out.ts`、`src/app/(app)/layout.tsx`、`src/app/api/household/view/route.ts`、`src/components/encryption-gate.tsx`、`src/components/amount-visibility-provider.tsx`、`src/components/app-shell.tsx`、`src/components/app-shell-view.tsx`、`src/components/mobile-utilities.tsx`、`src/components/desktop-nav.tsx`，以及首页／图表／分析（`home/loader.ts`、`home/view.tsx`、`summary-card.tsx`、`category-breakdown.tsx`、`trend-chart*.tsx`、`report-analytics*.tsx`）、记录与筛选标签（`records/view.tsx`、`records-filter-bar.tsx`）、导入与对账（`import-review-panel.tsx`、`bill-reconciliation-panel.tsx`、`bill-reconciliation-manual-review.tsx`、`bill-reconciliation-record.tsx`、`bill-analysis-panel.tsx`）和自然语言／语音反馈（`natural-language-feedback.tsx`、`voice-task-feedback.tsx`）。
- **文案与文档**：`src/lib/i18n.ts`（含 `/help` 教程与掩码态模板）与 `README.md`。
- **测试范围**：新增／扩展单元测试（筛选谓词、汇总计算、导出 `isRecordAmountFilter` 与 200 字校验、会话绑定 Cookie 编解码、`buildLedgerSelectionHref` 清理 `copyFrom`）、集成测试（未加密与加密家庭单次解密跨分页汇总、按筛选导出与边界拒绝、跨家庭／停用分类／退出成员／归档 `entryLedger` 竞态复制预填、登出清理 Cookie）、E2E 测试（记录汇总、按筛选导出与勾选重置／切回全量、复制账单含归档记录／URL 清理／刷新不覆盖／在途草稿保护、全站金额隐藏覆盖与登出重登／加密家庭刷新行为）。
- **wiki 目标**：`none`（不更新 `docs/wiki/`）。

## 验收

- `/records` 叠加搜索词（最长 200 字符）、分类、收支方向、金额或首页钻取筛选且结果超过单页 100 笔 → 汇总栏始终展示全部匹配记录的整数分合计与笔数，切换分页数值不变；限定单一方向时仅展示对应方向合计与笔数；加密家庭在单次事务中单次解密产出一致结果；单元测试与集成测试（含加密家庭）验证通过。
- `/records` 存在明细筛选时点击「导出」→ 弹窗默认勾选「应用当前列表筛选」并展示生效条件摘要，下载的 `.xlsx` 仅包含匹配记录且保持原 10 列结构；取消勾选后导出全量记录；切换列表筛选后重开弹窗恢复默认勾选，同次提交失败重试保留用户选择；未加密与加密家庭的集成测试及 E2E 测试验证通过。
- 向 `/api/records/export` 传入超过 200 字的搜索词、超 `2_147_483_647` 整数分或空 `range` 对象、非法范围、跨家庭账本或成员 ID → 服务端返回 400／401 明确拒绝且不触发数据库溢出或泄露其他家庭数据；集成测试验证通过。
- 从 `/records` 记录详情（含普通记录与归档账本只读记录）点击「复制为新记录」→ URL 不含金额与备注明文，跳转到 `/add` 手工模式（且不禁用模式切换）并预填方向、金额、分类、成员（已退出回退当前成员）和备注，发生时间为当前上海时间，归档账本或归档竞态回退到当前有效记账账本；消费预填后 URL 中 `copyFrom` 被剥离，编辑后刷新、保存后刷新及切账本均不重复覆盖草稿；保存后生成来源字段为空的新记录；集成测试与 E2E 测试验证通过。
- 向 `/add?copyFrom=<id>` 传入跨家庭／已删除交易 ID 或异常数组参数，或目标账本存在 `awaiting-confirmation` 在途请求／`PROTECTED_DRAFT_UNAVAILABLE` 受保护存储不可用 → 非法参数安全降级为空白表单且不泄露存在性，在途提交与不可读受保护草稿不被覆盖并剥离 `copyFrom`；集成测试与 E2E 测试验证通过。
- 在手机顶栏或桌面侧栏切换「隐藏金额」→ `/home`（汇总卡片无 `¥` 与正负色差／位数缩放、分类占比、趋势图 Y 轴与 `aria-valuetext`、账本分析全部视图含日历与表格 `title`/`aria-label`）、`/records`（列表、汇总与已生效金额筛选标签）、`/records/import`、`/records/reconcile`（含人工核对、证据记录与历史分析报告）及手工／自然语言／语音结果提示中的只读金额即时变为纯 `••••`，而 `/add`、编辑抽屉与金额筛选输入框保持可编辑明文；未加密与加密家庭刷新和切页均保持隐藏，同一账号退出重登或切换账号／成员后重置为显示；单元测试、集成测试与 E2E 测试验证通过。
- 完成中英文文案、`/help` 说明与 `README.md` 同步并执行全量质量门禁 → `npm run verify:full`（lint、unit、integration、e2e）与安全审查（`$security-review` + BillBoard 项目规则）全部通过；以命令输出与安全审查结论作为最终交付证据。
