> 由 scope skill 于 2026-12-18 生成
> 状态：已批准 2026-12-18
> 读者：实施 Agent 与审阅者

# 移除家庭账本加密功能

## 目标

彻底移除 BillBoard 的家庭账本静态加密功能及配套的导出临时文件加密机制（不再防范服务器拥有者查看账务），消除全链路的加密状态机、Prisma 拦截代理、客户端密钥存储与原生摄像头扫码权限等复杂度，使全部家庭统一回归单一明文读写、查询、导出、OPS 审计与页面渲染路径，同时完整保留家庭数据隔离、认证授权、AI／语音本人同意、资源并发与多批计费、浏览器草稿及在途任务恢复等既有非加密能力。

## 决策基线

### 需求决策

- **全面移除家庭账本加密**：下线家庭加密开关、解锁门槛、二维码扫码导入、换钥、离线恢复包与隔离转换流程；删除 `/account/household` 中的加密管理面板、全部客户端密钥持久化以及 OPS 对加密家庭的事件遮罩。
- **数据库正向删除迁移与前置防呆**：当前没有任何家庭使用加密功能。保留全部历史迁移文件以支持旧库升级与新库全链重放；新增一条正向迁移删除 `HouseholdEncryption`、`EncryptionOperation`、`EncryptionStaging` 三张表、12 张业务表的 `encrypted_payload`/`encryption_revision` 列以及 `BillAnalysisRequest` 的 `mode_revision`/`config_mode` 列。迁移执行删除前必须在 SQL 中校验以下四项异常态均不存在，否则立即报错中止并回滚，防止误在含密文或挂起状态的库／旧备份上静默丢失账务：
  1. `HouseholdEncryption` 中存在 `mode <> 'UNENCRYPTED'` 或 `active_operation_id IS NOT NULL`（已关闭加密、稳定为 `UNENCRYPTED` 且无活跃操作的家庭若仅残留历史 `sealed_key_ring`/`recovery_digest` 不应被误拦截）；
  2. `EncryptionOperation` 中存在非终态记录（`status NOT IN ('COMMITTED', 'ABORTED', 'EXPIRED')`）；
  3. 12 张业务表中任意一行存在 `encrypted_payload IS NOT NULL` 或 `encryption_revision IS NOT NULL`；
  4. `BillAnalysisRequest` 中存在 `config_mode <> 'UNENCRYPTED'`。
  恢复历史备份后、开放服务前须应用当前迁移；若误恢复含密文历史备份，迁移前置校验将中止执行且不再提供离线解密路径。
- **导出临时文件取消落盘加密**：移除 Excel 导出临时文件的 `BBEF1` 随机密钥落盘加密，恢复在私有 `0700` 临时目录中直接流式写入与分块读取 `.xlsx`，继续保留会话与范围复核、`O_NOFOLLOW`／inode 校验、32 MiB／十万行／超时限制、TTL 清理与资源租约。
- **同步清理双端原生客户端源码但不发包**：清理 Android（密钥存储、WebView 窄桥、`CAMERA` 权限与对应测试）及 Windows Desktop（摄像头与剪贴板权限、`.json`/`.txt` 下载白名单及加密验证测试）的源码、配置与测试并跑通本地检查，本次不重新构建或发布 Android APK 与 Windows EXE；为满足 `ops/desktop/check-desktop.mjs` 的独立锁版本校验，本次提交同步更新 `desktop/package.json` 与 `desktop/package-lock.json` 的项目版本号以对齐根 `package.json`（不改变不构建／不发布 EXE 的边界）。iOS 原生工程（`ios/`）本身不含家庭加密或摄像头代码，不做改动（仅同步清理 Web 侧 `IosUpdateProvider` 对加密上下文的引用）。
- **桌面端冷重启行为收敛**：移除加密后不再把 `sessionStorage` 中的自然语言在途 UUID 镜像到加密 IndexedDB，因此 Electron 客户端冷重启不再跨进程保留该 `sessionStorage` 在途 UUID；同步调整 `desktop/test-windows.mjs`、`desktop/test-web.mjs` 与 `docs/runbooks/windows-exe.md` 对下载类型、摄像头响应头及持久化检查的口径。
- **帮助页与文档同步**：移除 `/help` 顶部的 `security` 演示区、第 9 章“家庭加密与恢复”及对应中英文静态截图，保留其余 3 个核心演示区，将 FAQ 目录编号改为按章节数动态计算（`09`）并清理其余章节、FAQ、桌面更新与报表中的加密残余文案；删除离线加密恢复 CLI 与加密专用 runbook，将加密 wiki 改写为移除约定记录并同步更新其余受影响的 wiki、README 与运维清单。
- **明确保留的非加密边界**：保留 `AppSession` 认证与家庭／成员／账本隔离锁序、`ResourceExecution`（含延迟扣额 `charged_at` 与多批窗口计费 `charged_calls`）、`VoiceProcessingAdmission`、URL 搜索令牌 `v3`（`AUTH_SECRET` 密封）、`AppEvent` 白名单清洗与 90 天留存（OPS 直接展示清洗后的常规业务摘要与 metadata）、AI 对账执行归属与生产宿主机崩溃回收（`ops/reports/reap-bill-analysis.mjs`）、对账提交前的数据库 `clock_timestamp()` 会话复核、浏览器 `sessionStorage` 手工草稿及自然语言／语音在途 UUID 恢复，以及登出／切号／重认证时的本地浏览器状态与对账指针清理。
- **明确不做**：不改写或删除既有历史迁移文件；不移除 `ResourceExecution`、`VoiceProcessingAdmission` 或搜索令牌 `v3`；不在 Android `MainActivity` 恢复 `WebStorage.deleteAllData()`（避免清空对账本地指针）；不构建或发布原生客户端安装包；不保留旧加密快照离线恢复能力。

### 技术决策

- **ORM 与共享工具解耦**：移除 `encryptionDatabase` Prisma 拦截代理及 `db`／`physicalDb` 双客户端区分，统一导出标准 `PrismaClient` 为 `db`（同步迁移 `ops/reports/reap-bill-analysis.mjs` 与 `src/lib/reports/bill-analysis-owner.ts` 改为导入 `db`）。整体删除 `src/lib/encryption/` 前，将其内仍被非加密路径复用的 3 项能力干净迁出并消除对 `protected-models.ts`／`EncryptionRequestError` 的耦合：
  - `canonicalJson` 迁至常规规范化工具模块供对账 `inputHash` 复用；
  - 批量更新收敛为面向 `ImportDraftRow`（`duplicate_candidates`/`user_decision`/`updated_at`）与 `Transaction`（`amount_fen`/`deleted_at`/`updated_at`）两处调用的显式列 `jsonb_populate_recordset` 辅助函数，不再依赖 `Prisma.dmmf` 通用反射；
  - 受限请求体读取函数迁至通用 HTTP 工具模块，定义非加密错误码（`TOO_LARGE` / `TIMEOUT` / `INVALID`），供 `src/lib/ios-install.ts` 与 `/records/search` 等路由复用；`/records/search` 将该错误映射为常规 HTTP `413` / `408` / `400`，不再返回 HTTP `423` 或 `ENCRYPTION_*`。
- **接口、查询、对账与任务单一路径**：下线 `/api/household/encryption`、`/api/household/view`、语音转写加密 `multipart/form-data` 分支与语音查询加密 POST 分支；移除全部 Server Action、Route Handler 与 AI 分析／对账中的 `withHouseholdEncryption`、`withHouseholdEncryptionResponse`、`extractEncryption`、`parseEncryptionInput`、`bill-analysis-task-context` 及全部 `ENCRYPTION_*` / `ENCRYPTION_CHANGED` 枚举与错误处理分支。移除 `bill-reconciliation-receipts.ts` 与 `bill-reconciliation-snapshot.ts` 中 4 处无条件读取 `encrypted_payload` 的原生 SQL，回执改为按 `COALESCE(octet_length(definition::text), 0)` 对照 `MAX_JSON_BYTES` 校验，快照改为明文条件与主键分页并保留 `MAX_ROWS`、`MAX_INPUT_BYTES`、`MAX_EVIDENCE_BYTES` 及备注字节预算；对账应用提交前保留基于 PostgreSQL `SELECT clock_timestamp() AS now` 的会话有效期校验与时间写入。全部列表、报表、分析、导入去重、历史统计、导出、搜索令牌（仅保留 `v3`）与 `AppEvent` 写入均收敛回单一明文 SQL／Prisma 路径。
- **最小权限与响应头收紧**：响应头 `Permissions-Policy` 由 `camera=(self)` 收紧为 `camera=()`（仅保留 `microphone=(self)`），`noReferrerApis` 移除已删除的两个家庭加密路由；Android 清单移除 `CAMERA` 及相机硬件特性声明，Windows Desktop 权限策略仅保留 `audio` 媒体权限与 `.xlsx` 下载白名单（继续保留导出所需的 `blob:` 下载）。
- **布局身份传递、Web 组件与客户端状态清理**：取消 `EncryptionProvider` 后，在应用布局中将 `accountId`（`user.id`）直接向下传递至 `AppShell`／`AppShellView`、`DesktopUpdateProvider` 与 `BillAnalysisProvider`（`BillAnalysisProvider` 明确接收必填 `accountId` 且 React `key` 纳入 `accountId`）；同步移除 `IosUpdateProvider` 对 `useOptionalEncryption()` 的依赖以及 `DesktopAccountSafety` 对 IndexedDB 加密操作的等待（改为直接就绪）。手工表单草稿与自然语言／语音队列直接使用 `window.sessionStorage`（同时删除 `src/lib/transactions/entry-context.ts` 中的 `protectedDraftSchema`）；登出、重认证、切换账号与无家庭态改用轻量的非加密浏览器清理模块，以 best-effort 方式清理 `sessionStorage` 记账草稿／在途队列、`localStorage` 对账指针、历史残留的 `billboard:encryption-identity:v1` 键与 `billboard-household-keys-v1` IndexedDB 库并发送跨标签页广播，任何本地存储异常均不阻断服务端登出或重认证。
- **页面结构控制改动面**：8 个业务页面（`/home`、`/add`、`/records`、`/records/reconcile`、`/records/import`、`/records/import/history`、`/records/import/mappings`、`/ledgers`）去掉模式判断后直接由服务端渲染视图，沿用既有 `loader`/`view` 拆分以控制无谓重构。

## 设计视图

### 功能设计

- **日常业务与页面进入**：所有已认证家庭成员登录后直接服务端渲染 8 个业务页面，不再出现解锁门槛页、设备密钥存储异常阻塞页或加密 404 兜底页；手工记账、编辑、删除、批量修改、自然语言／语音记账、账单导入与映射管理、导入历史、账本管理、报表分析、AI 对账与 Excel 导出全部按既有权限直接执行，表单使用原生提交或常规 Server Action／API，不再附带家庭码或模式代次。
- **家庭与账号管理**：`/account/household` 保留家庭名称、成员与邀请、负责人转让与家庭关闭等功能，不再显示任何账本加密状态、开关、家庭码展示／复制、恢复包验证或“忘记本机解锁码”区块。成员登出、改密／改邮箱重认证、切换账号或进入无有效家庭状态时，仍以 best-effort 自动清理本机 `sessionStorage` 记账草稿／在途队列、`localStorage` 对账应用指针及旧浏览器遗留密钥库并通过跨标签页通知同步清理其他打开标签页，清理异常不再阻断登出。
- **公开帮助页 `/help`**：特性演示区依次展示“自然语言与语音记账、账单导入、报表与复盘”3 个场景；使用指南目录与正文移除原“家庭加密与恢复”章节及两张配图，FAQ 目录编号按章节总数动态计算显示为 `09`；保留章节、FAQ、桌面更新提示与报表错误文案中不再提及家庭解锁码、加密备份或家庭加密操作。
- **OPS 本机后台**：最近事件列表与活动统计直接读取 `AppEvent`，常规展示经白名单清洗后的业务 `summary` 与 `metadata`，不再因家庭加密模式隐藏摘要或执行双段查询；原有账号密码重置、会话撤销、注册申请审批与平台邀请边界不变。
- **导出与客户端体验**：Excel 导出保持现有筛选条件、文件名、32 MiB／十万行限制、实时权限校验与单次领取行为，文件以明文直接流式写入并分块流出，不再将整包读入内存解密。Android 与 Windows 客户端不再请求或提示摄像头权限，不再拦截或注入家庭密钥存储桥接；Windows 桌面关闭／更新保护继续依据页面忙碌与未保存标记工作，`/account/*` 页面直接上报就绪状态，不再等待或检查 IndexedDB 加密操作。
- **已下线入口与错误收敛**：访问已移除的 `/api/household/encryption` 或 `/api/household/view` 返回常规 404；语音转写仅接受原 `audio/wav` 请求，语音结果查询统一通过 `GET /api/voice/entry` 进行；`/records/search` 请求体超限／超时／非法返回常规 HTTP `413` / `408` / `400`；全站不再向前端暴露或翻译任何 `ENCRYPTION_*` 错误码。

### 技术设计

#### 整体方案

```mermaid
flowchart LR
    Client["浏览器 / Android / Windows / iOS 客户端\n(sessionStorage 草稿与队列 + localStorage 对账指针)"]
    App["Next.js 页面 / Server Actions / API Routes\n(AppSession 认证 + 家庭/成员/账本授权)"]
    Services["业务服务层\n(记账 / 导入 / 报表 / 导出 / AI 对账 / OPS)"]
    DB["PostgreSQL 17\n(标准 PrismaClient 直接读写明文业务表)"]
    Temp["私有 0700 临时目录\n(直写与分块流式读取 .xlsx)"]

    Client -->|"HTTPS 常规业务请求 (无家庭码)"| App
    App --> Services
    Services <-->|"SQL / Prisma 直接查询与锁序校验"| DB
    Services <-->|"权限复核 + inode/TTL 校验"| Temp
```

服务端去掉 `AsyncLocalStorage` 加密请求上下文与 `encryptionDatabase` Proxy 后，`src/lib/db.ts` 仅导出单一标准 `PrismaClient` 实例 `db`。认证与授权继续由 `requireAppSession()`、`resolveHouseholdContext()` 的 `Household -> HouseholdMember/User -> AppSession -> Ledger` 锁序以及对账事务内 `clock_timestamp()` 复核保障；`ResourceLease` 与 `ResourceExecution` 继续承担并发控制、延期扣额与 AI 多批窗口限流。

#### 关键结构

| 结构 / 模块 | 调整后职责与约束 |
| --- | --- |
| 正向删除迁移与 `prisma/schema.prisma` | 前置 PL/pgSQL 断言覆盖 4 类异常态（非 `UNENCRYPTED` 或非空 `active_operation_id`、非终态 `EncryptionOperation`、12 表任意非空 `encrypted_payload`/`encryption_revision`、非 `UNENCRYPTED` 的 `BillAnalysisRequest.config_mode`），放行已关闭加密家庭残留的 `sealed_key_ring`；通过后删除 `EncryptionStaging`、`EncryptionOperation`、`HouseholdEncryption` 表，12 张业务表的 `encrypted_payload`/`encryption_revision` 列，以及 `BillAnalysisRequest.mode_revision`/`config_mode` 列。保留 `ResourceExecution` 与全部非加密约束和触发器。 |
| 迁出与收敛的共享工具 | `canonicalJson` 迁至常规规范化模块；`ImportDraftRow` 与 `Transaction` 批量更新收敛为显式列 `jsonb_populate_recordset` 辅助函数（不依赖 Prisma DMMF）；受限请求体读取函数迁至通用 HTTP 工具模块并抛出非加密类型化错误，供 `ios-install.ts` 与 `/records/search` 使用。 |
| 对账与宿主机回收 (`src/lib/reports/`、`ops/reports/`) | 删除 `bill-analysis-task-context.ts` 与全部 `ENCRYPTION_CHANGED` 类型／映射；`bill-reconciliation-receipts.ts` 与 `bill-reconciliation-snapshot.ts` 去掉 4 处 `encrypted_payload` 原生 SQL 并保留明文字节／行数预算；`bill-reconciliation-application.ts` 保留 `clock_timestamp()` 会话复核；`bill-analysis-owner.ts` 与 `ops/reports/reap-bill-analysis.mjs` 统一改为使用 `db`。 |
| 导出临时文件流 (`src/lib/exports/`) | 删除 `encrypted-file.ts`；`workbook.ts` 直接向私有 `0700` 临时文件流式写入 `.xlsx`，`service.ts` 校验实际文件字节数与 `dev`/`ino` 后按 128 KiB 分块读取流出，每块前继续执行 `recheck()` 并在结束／取消／超时时安全关闭并删除临时文件。 |
| 客户端布局与轻量清理模块 | `AppShell`／`AppShellView` 接收 `accountId` 并透传给 `DesktopUpdateProvider` 与 `BillAnalysisProvider`（`BillAnalysisProvider` 必填 `accountId` 且纳入 React `key`）；`IosUpdateProvider` 去除加密上下文依赖，`DesktopAccountSafety` 直接就绪；`TransactionForm` 与 `NaturalLanguageProvider` 直接读写 `window.sessionStorage`；新增轻量清理模块以 best-effort 清理 `sessionStorage` 记账状态、`localStorage` 对账指针、旧 `billboard:encryption-identity:v1` 键与 `billboard-household-keys-v1` IndexedDB 并通过 `BroadcastChannel` 同步。 |
| 双端原生客户端与测试脚本 | Android 删除 `HouseholdKeyBridge`、`HouseholdKeyStore`、`CameraGate` 与 `CAMERA` 权限，保持 WebView `WebStorage` 持久化；Windows Electron 删除 `video`、`clipboard-sanitized-write`、`.json`/`.txt` 下载规则与摄像头提示文案，保留 `audio`、`blob:` 及 `.xlsx` 下载，并同步 `desktop/package.json`／`desktop/package-lock.json` 版本号与改造 `test-windows.mjs`（`.xlsx` 下载、`camera=()`、非加密持久化）和 `test-web.mjs`（移除加密流程、冷重启 UUID 断言与已删表清理）。 |

#### 实现流程

1. **数据库升级与回放流程**：执行 `prisma migrate deploy` 时，历史迁移按原顺序完整重放；到达本次移除迁移后，先运行 PL/pgSQL 前置校验块覆盖上述 4 类异常态（命中即 `RAISE EXCEPTION` 事务回滚），通过后按外键顺序删除 3 张加密表、12 张表的密文列与 `BillAnalysisRequest` 的模式列。
2. **业务读写、导出与对账流程**：8 个业务页面直接由服务端 loader 经标准 `db` 读取渲染；Server Action 与 Route Handler 校验 `AppSession` 及家庭／成员／账本范围后直接执行 SQL／Prisma 查询、显式列批量写入或私有目录分块流式 `.xlsx` 导出；AI 分析与对账的 `after()` 后台任务及宿主机回收脚本 `reap-bill-analysis.mjs` 在既有执行归属与 `ResourceExecution` 租约下直接读写 `db` 并保留 `clock_timestamp()` 会话复核；搜索参数继续通过 `search-token` `v3`（`AUTH_SECRET`）加密密封。
3. **客户端会话与清理流程**：用户正常使用时，手工草稿与在途自然语言／语音 UUID 写入 `window.sessionStorage`，对账应用指针写入 `window.localStorage`；切换账号、重认证、主动登出或进入无家庭状态时，客户端以 best-effort 清理上述存储及旧版残留 IndexedDB／标识键并向同源标签页广播清理事件，无论清理是否遇到存储受限均继续执行服务端登出或跳转。
4. **文档与历史记录收敛流程**：删除加密恢复脚本与加密 runbook；参照 `docs/wiki/client-diagnostic-reports.md`，将 `docs/wiki/household-encryption.md` 改写为简明移除约定并指向已失效的历史 spec；在 `docs/runbooks/restore.md` 写明恢复旧备份后、开放服务前须先应用当前迁移（并说明含密文历史备份会被前置校验中止且无离线解密路径），同时同步 `docs/runbooks/windows-exe.md` 移除加密备份与冷重启 UUID 恢复基线。

### 预估改动面

- **数据库与 Prisma（`prisma/`）**：更新 `prisma/schema.prisma`，新增一条正向删除迁移 SQL，保留全部历史迁移。
- **服务端核心与业务库（`src/lib/`）**：整体移除 `src/lib/encryption/`，迁出 `canonicalJson`、显式列批量更新与通用受限请求体读取函数；简化 `src/lib/db.ts`、`src/lib/auth/household-context.ts`、`src/lib/resources/admission.ts`、`src/lib/exports/`（删除 `encrypted-file.ts` 并改为直写与分块流式直读）、`src/lib/records/`（移除加密扫描分支与 `v4` 令牌）、`src/lib/imports/`、`src/lib/transactions/`（含删除 `protectedDraftSchema`）、`src/lib/reports/`（删除 `bill-analysis-task-context.ts`、4 处 `encrypted_payload` 原生 SQL、`ENCRYPTION_CHANGED` 分支并保留 `clock_timestamp()` 复核）、`src/lib/ops/`、`src/lib/ios-install.ts` 与 `src/lib/i18n.ts`（删除 `getEncryptionMessages` 并清理帮助页、桌面更新与报表的加密残余文案）。
- **路由、页面与组件（`src/app/`、`src/components/`、`public/images/help/`）**：删除 `/api/household/encryption`、`/api/household/view`、6 个加密组件与 2 张帮助页加密截图；简化 `(app)/layout.tsx`、8 个业务页、全部 Server Action／API Route（含 `/records/search` 状态码收敛与语音路由简化）、`/account/*`、`/help`（动态 FAQ 编号）与 `HelpShowcase`；传递 `accountId` 至 `AppShell`/`AppShellView`/`DesktopUpdateProvider`/`BillAnalysisProvider`，改造 `IosUpdateProvider` 与 `DesktopAccountSafety`，并引入 best-effort 轻量浏览器状态清理模块。
- **配置、运维与双端客户端（`next.config.ts`、`ops/`、`android/`、`desktop/`）**：更新 `next.config.ts` 与 `ops/nginx/billboard-location.conf` 响应头；删除 `ops/encryption/verify-recovery.mts`；更新 `ops/reports/reap-bill-analysis.mjs` 改用 `db`；清理 `android/` 密钥桥接／存储／相机权限及 4 组加密测试；清理 `desktop/` 摄像头／剪贴板／下载规则、同步 `desktop/package.json` 与 `desktop/package-lock.json` 版本号并改造 `desktop/test-windows.mjs`、`desktop/test-web.mjs` 及单元测试。
- **测试范围（`tests/`、`android/`、`desktop/`）**：
  - 删除纯加密单元／集成／E2E 测试与 Android 4 组加密测试；
  - 从 `tests/integration/encryption-deferred-resource.test.ts` 迁出 5 个非加密 `ResourceExecution` 延迟扣额集成用例为独立测试文件；
  - 将 `tests/integration/encryption-export-capacity.test.ts` 中的十万行导出通过与第 100,001 行拒绝用例迁入明文导出测试，并补充无 `BBEF1` 加密头与分块读取验证；
  - 将 `tests/unit/bill-reconciliation-lifecycle.test.tsx` 迁至新轻量清理模块、更新 `tests/unit/bill-analysis-panel.test.tsx` 传入 `accountId`、保留 `tests/e2e/desktop-update.spec.ts` 的导出忙碌与 `/account/*` 安全心跳断言；
  - 新增数据库加密移除迁移隔离测试（正常升级数据无损、4 类异常态前置中止与残留 `sealed_key_ring` 放行、新库全链重放）；同步更新安全配置、帮助页、导入／报表／对账／语音等受影响测试。
- **文档与 Wiki 目标**：删除 `docs/runbooks/household-encryption.md`；更新 `README.md`、`docs/runbooks/home-network-checklist.md`、`docs/runbooks/windows-exe.md`、`docs/runbooks/restore.md`；更新 `docs/wiki/household-encryption.md`（改写为移除约定）、`docs/wiki/wiki.md`、`docs/wiki/households-and-ledgers.md`、`docs/wiki/ai-bill-analysis.md`、`docs/wiki/home-trends.md`、`docs/wiki/import-dedupe-and-history.md`、`docs/wiki/natural-language-accounting.md`、`docs/wiki/android-app.md`、`docs/wiki/windows-app.md`。

## 验收

- 数据库移除迁移（常规升级无损与已关闭残留兼容） → 对包含完整非加密家庭业务数据（含归档账本、历史成员、软删除交易、导入草稿、自然语言请求、AI 报告／对账回执、`AppEvent`、有效／已撤销 `AppSession` 及稳定 `UNENCRYPTED` 家庭残留的历史 `sealed_key_ring`）的旧 schema 库应用新迁移后，3 张加密表、12 张表的密文列与 `BillAnalysisRequest` 模式列全部消失，其余全部表结构与行内容逐行不变；以新增隔离迁移集成测试通过为证据。
- 数据库移除迁移（4 类异常态前置防呆） → 存在 `HouseholdEncryption.mode <> 'UNENCRYPTED'` 或 `active_operation_id IS NOT NULL`、非终态 `EncryptionOperation`、任意业务表非空 `encrypted_payload` 或 `encryption_revision`、`BillAnalysisRequest.config_mode <> 'UNENCRYPTED'` 任一情形时，新迁移在删表删列前报错中止且事务回滚，原表与数据保持完整；以新增隔离迁移集成测试通过为证据。
- 数据库移除迁移（全链重放） → 在空 PostgreSQL 17 隔离库中按顺序重放全部历史迁移与新迁移，最终不含任何加密表或列，且全部核心业务表与 `ResourceExecution`、`VoiceProcessingAdmission` 完整存在；以新增隔离迁移集成测试通过为证据。
- 加密接口、代码、错误契约与响应头清理 → `/api/household/encryption`、`/api/household/view`、`src/lib/encryption/`、`ops/encryption/` 不再存在，`next.config.ts` 中 `Permissions-Policy` 为 `camera=()` 且保留 `microphone=(self)`，搜索令牌仅保留 `v3`，`/records/search` 超限／超时返回常规 HTTP `413`/`408`/`400` 且全站无 `ENCRYPTION_*` 错误响应；以代码扫描、`npm run lint`、安全配置单测与搜索路由集成测试通过为证据。
- 全站业务流程、保留测试与宿主机回收脚本 → 新增迁移后先执行 `npm run test:prepare`，再执行 `npm run verify:full` 全量通过：8 个业务页直接服务端渲染，记账／编辑／批量修改／自然语言与语音记账／导入与历史／账本管理／报表／AI 对账（含移除 4 处 `encrypted_payload` SQL 后的快照与回执容量护栏及 `clock_timestamp()` 会话校验）／Excel 流式分块直读导出（无 `BBEF1` 头且覆盖十万行上限与第 100,001 行拒绝）／迁出的非加密 `ResourceExecution` 延迟扣额测试均通过，`AppShell` 向桌面更新与对账传递 `accountId`，`IosUpdateProvider` 与 `DesktopAccountSafety` 正常工作，登出／切号 best-effort 清理本地状态且不阻断登出，OPS 直接展示清洗后的 `AppEvent` 摘要，`/help` 移除 `security` 演示区及第 9 章并动态显示 FAQ 为 `09`；另以执行 `ops/reports/reap-bill-analysis.mjs` 使用 `db` 正常退出为证据。
- 双端原生客户端源码清理与检查 → Android 不再包含 `HouseholdKeyBridge`/`HouseholdKeyStore`/`CAMERA` 权限且不调用 `WebStorage.deleteAllData()`；Windows 客户端不再开放摄像头／剪贴板权限与 `.json`/`.txt` 下载、保留 `.xlsx`/`blob:`、`desktop/package.json` 与 `desktop/package-lock.json` 版本号与根版本一致且 `test-windows.mjs`/`test-web.mjs` 已按新口径更新；在隔离 worktree 按 `docs/runbooks/windows-exe.md` 准备好依赖后，以 `npm run android:check` 与 `npm run desktop:check` 均通过为证据。
- 文档、Wiki 与安全审查 → 9 篇受影响 wiki、`README.md` 与受影响 runbook（含 `restore.md` 修正后的恢复顺序与 `windows-exe.md` 桌面基线更新）与当前实现一致，旧加密 runbook 已删除且不含真实凭据或生产入口标识；以文本检查与按 `skills/billboard-security-review/SKILL.md` 执行的安全审查报告（含 Findings、Verification、Residual Risk）为证据。
