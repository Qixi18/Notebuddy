# 后端数据契约

核验基线：`8f4747ed857172e28fae0288717e154869cbf3a8`。本文说明当前数据归属与写入约束；字段结构以 ORM 和迁移、接口字段以 Router/Schema 为准。

## 数据库与主体

运行时 `DATABASE_URL` 必须是 psycopg PostgreSQL DSN（`app/core/config.py`）。Backend 业务库使用 `apps/backend/migrations_pg/`，Gateway 认证库使用 `apps/gateway/migrations/`，两库独立。`apps/backend/migrations/` 是退役 SQLite 迁移记录，不是运行时迁移路径。测试使用专用测试库。迁移和恢复操作见 [运维](operations.md)。

Gateway/Better Auth 拥有会话及认证数据；Backend `UserPrincipal` 保存最小主体身份、角色与生命周期版本。Gateway 注入签名身份，Backend 在 `core/identity.py` 验证；浏览器声明的身份不可信。课程、Notebook、Asset、会话、关联和任务必须按 owner/资源范围检查。账户认领使用授权、Outbox/Inbox 与资源清单；确认返回 202 表示排队，不等于数据转移完成。注销与认领状态机应保留冻结、重试和 blocked 的处理语义。相关入口：`gateway/src/main.ts`、`api/v1/account_claims.py`、`services/account_claim.py`、`services/account_deletion.py`。

`UserSystemPolicy` 的数据库默认值包括匿名账户关闭、全局 Worker 8、每主体 2、注册用户 AI 每日 500 次。字段存在不等于功能开启：`core/identity.py` 拒绝匿名 AI；注册用户日次数限制由 `NOTEBOOK_ENABLE_DAILY_AI_LIMIT` 控制；管理页/API 由 `NOTEBOOK_ENABLE_USER_ADMIN` 控制。配置默认值核对 `core/feature_flags.py` 和 `.env.example`。

## Notebook 正文

`Notebook.document_json` 是唯一正式可编辑正文。`notes/store.py:write_document` 以预期 `document_revision` 执行 CAS，冲突不得静默覆盖，并保留版本历史。用户编辑和生成任务均遵守该写入路径；AI 对已有正文的选区建议经审核再应用。NotebookSection、检索块、森林目录可重建，不作为第二套正文。旧 Note/NoteRevision 模型仅在具体兼容、迁移或历史调用中保留；不能恢复为新正文源。

## 来源资料与生成

```text
上传 → Asset/批次/处理任务 → DocumentParseRun → DocumentIR → 生成输入快照
     → 质量与来源检查 → Notebook 正文 CAS → 历史版本与派生数据
```

Asset 标识原件和归属；ParseRun 区分每次解析及当前版本；DocumentIR 保存结构、来源位置和质量问题，不是讲解正文。新 Notebook 资料上传由 `services/uploads.py` 固定写入 `SOURCE_ROUTE='llm'`，使用 DeepSeek 原文件读取；通用 `document_processing_route='standard'` 配置仍服务于其他或兼容流程，不决定该入口。文档有效上限为 `source_upload_limit()` 对通用、LLM 与 Provider 原文件限制取最小值；格式和有效限制以上传校验及 `GET /api/v1/config/capabilities` 为准。主模型连接承担图片读取，旧独立视觉字段只作兼容；上传不以视觉预检为前置。费用估算默认关闭，旧固定费用硬闸门不是当前新任务契约。实际 Token 审计与费用估算须分开。

生成任务固定输入与基准 revision；Worker 复用成功检查点，质量失败或版本冲突不得部分覆盖用户正文。新 PDF 的来源页仅在本地文字层能够唯一核实原文时直达；扫描、重复或无法匹配的段落打开整份资料。真实资料的解析、公式、表格和模型质量需独立验收。

## Worker 与生命周期

`services/task_scheduler.py:reserve_task_slot` 在策略行锁下统计 ProcessingJob、AssetProcessingJob、NotebookGenerationJob、ForestJob 的活动任务，再决定全局及主体准入。认领、租约、取消、重试和主体状态检查分别见 `workers/`、`services/worker_leases.py` 及对应任务服务。多 Worker 支持不等于严格全局优先级、消息队列或自动扩缩容。

## 文件和派生数据

原始上传和备份位于配置的数据根目录；`.env`、密钥和真实用户资料不进入 Git。读取来源时应绑定当前 owner、ParseRun 和版本；派生索引可重建。删除、恢复及导入均须维持归属和历史语义。具体路径与备份步骤见 [运维](operations.md)。
