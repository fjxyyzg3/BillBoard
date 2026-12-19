> 摘要：家庭账本加密与导出临时文件落盘加密已移除；不再提供解锁码管理、加密转换或本机密钥存储，历史加密表与列由正向数据库迁移删除。

# 家庭账本加密移除约定

家庭账本加密功能已整体移除，不再支持开启／关闭／轮换家庭加密密钥、客户端解锁门禁、本机二维码扫描或受保护密钥存储，也不再对 Excel 导出临时文件执行 `BBEF1` 落盘加密。服务端不再依赖客户端提交的解锁码或 ORM 加密拦截代理，继续以 `AppSession`、家庭／成员／账本权限隔离与资源限流保护业务访问；OPS 后台直接展示经白名单清洗后的业务 `AppEvent` 摘要；Excel 导出改为私有 `0700` 临时目录直写与 128 KiB 分块流式下载，保留原有权限复核、`O_NOFOLLOW`、`dev`/`ino`/`size` 校验、容量上限与租约清理。

`EncryptionStaging`、`EncryptionOperation`、`HouseholdEncryption` 三张表、12 张业务表的 `encrypted_payload`/`encryption_revision` 列以及 `BillAnalysisRequest` 的 `mode_revision`/`config_mode` 列通过新增正向迁移 `20261218000000_remove_household_encryption` 删除。所有历史迁移保留，以支持旧数据库升级和全新数据库按顺序重放。该迁移开头执行 4 类异常态 PL/pgSQL 前置防呆检查：任意家庭处于非 `UNENCRYPTED` 或存在 `active_operation_id`、存在非终态 `EncryptionOperation`、12 张业务表任意行存在非空 `encrypted_payload`/`encryption_revision`、或 `BillAnalysisRequest.config_mode <> 'UNENCRYPTED'` 时均立即报错回滚；对已稳定处于 `UNENCRYPTED` 的历史残留 `sealed_key_ring`/`recovery_digest` 放行清理。

恢复旧备份后，必须在开放服务前应用当前迁移，清除备份中的加密表和列；若旧备份仍含密文或非终态加密记录，迁移前置检查会中止并回滚，当前代码库不再提供离线解密恢复脚本。浏览器侧保留登出、重认证和切号时的 best-effort 轻量清理，同步清理本地草稿、对账核验指针与历史残留的 `billboard-household-keys-v1` IndexedDB，且绝不阻断服务端登出。全站 `Permissions-Policy` 收敛为 `camera=()`，保留 `microphone=(self)`；Android 与 Windows 桌面端同步移除密钥桥接、摄像头权限及 `.json`/`.txt` 恢复文件下载规则。

原功能的历史设计见历史 `docs/scope/` 记录，移除决策与验收边界见 [移除家庭账本加密 spec](../scope/2026-12-18-remove-household-encryption.md)。
