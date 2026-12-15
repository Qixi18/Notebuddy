# 后端数据契约

核验基线：`be1034e6063cd1cf5510cbb9e8a4538180b0d7be`。本文说明当前数据归属与写入约束；字段结构以 ORM 和迁移、接口字段以 Router/Schema 为准。

## 数据库与主体

运行时 `DATABASE_URL` 必须是 psycopg PostgreSQL DSN（`app/core/config.py`）。Backend 业务库使用 `apps/backend/migrations_pg/`，Gateway 认证库使用 `apps/gateway/migrations/`，两库独立。`apps/backend/migrations/` 是退役 SQLite 迁移记录，不是运行时迁移路径。测试使用专用测试库。迁移和恢复操作见 [运维](operations.md)。

Gateway/Better Auth 拥有会话及认证数据；Backend `UserPrincipal` 保存最小主体身份、角色与生命周期版本。Gateway 注入签名身份，Backend 在 `core/identity.py` 验证；浏览器声明的身份不可信。课程、Notebook、Asset、会话、关联和任务必须按 owner/资源范围检查。账户认领使用授权、Outbox/Inbox 与资源清单；确认返回 202 表示排队，不等于数据转移完成。注销与认领状态机应保留冻结、重试和 blocked 的处理语义。相关入口：`gateway/src/main.ts`、`api/v1/account_claims.py`、`services/account_claim.py`、`services/account_deletion.py`。

`UserSystemPolicy` 的数据库默认值包括匿名账户关闭、全局 Worker 8、每主体 2、注册用户 AI 每日 500 次。字段存在不等于功能开启：`core/identity.py` 拒绝匿名 AI；注册用户日次数限制由 `NOTEBOOK_ENABLE_DAILY_AI_LIMIT` 控制；管理页/API 由 `NOTEBOOK_ENABLE_USER_ADMIN` 控制。配置默认值核对 `core/feature_flags.py` 和 `.env.example`。

注册用户的 AI Provider 凭据保存在 `user_ai_providers`，`owner_id` 只取自 Gateway 签名 principal。`api_key_ciphertext` 由 AES-GCM 加密，关联数据绑定记录、主体和 Provider；密钥从运行环境 `NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1` 读取（Base64 编码的 32 字节），活动版本由 `NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION` 选择。未配置有效密钥时 API Key 写入关闭。个人服务只支持 OpenAI/DeepSeek 官方 HTTPS 固定端点；当前覆盖文本对话、Notebook 答疑、Agent（含 SSE 流式阶段）、会话标题、选区修订、测验提交后的模型判定、知识森林关系生成，以及持有主体上下文的后台 Notebook 正文生成（含 `llm` 路线正文阶段）。资料直读/解析、培养方案导入、Embedding、联网检索以及源处理阶段的显式 Provider 快照仍使用系统配置。已选择的个人服务不可用时不回退到部署密钥；`GET /api/v1/account/ai-providers` 返回 `credential_storage_available` 与 `system_provider_available`，后者按部署配置判断系统默认服务是否可用。连接测试使用保存的个人凭据与固定官方端点，响应经结构校验和有限分类，不返回供应商原始响应正文，也不计入每日 AI 配额（按账户/服务商独立限时）。

头像元数据在 `user_profile_avatars`，私有文件保存于 Backend `data_dir/profile-avatars`。服务端限制 JPG/PNG/WebP 输入不超过 2 MiB，验证后裁剪并重编码成 256px WebP，剥离 EXIF/原始元数据，输出不超过 512 KiB。读取接口要求当前注册账户身份且使用 `private, no-store`；用户替换/删除和账户注销均清理被引用的文件。常规完整备份把头像加入已校验的私有文件清单；按课程导出不包括账户资料。Backend 与 Worker 多实例需共享同一数据挂载。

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

## 当前业务准入与写入边界

- `services/notebook_lifecycle.py` 对同一课程的有效 Notebook 实施最多 3 本的容量准入；创建、移动、恢复时在事务中预留名额，超限返回 HTTP 409、`course_notebook_limit`。软删除不等于清除历史，恢复仍须重新检查归属、目标课程和容量。
- `NOTEBOOK_ENABLE_USER_ADMIN` 只控制管理能力；`NOTEBOOK_ENABLE_DAILY_AI_LIMIT` 独立控制注册用户 AI 日次数。`core/identity.py` 拒绝匿名主体的 AI 请求，匿名账户准入另由主体策略控制。`services/user_usage.py:assert_storage_quota` 在相关上传写入路径按主体类型检查实际已用量及新增字节，超限返回 413；不因管理页面关闭而停用。四类业务任务的 Worker 并发准入由 `task_scheduler.py` 执行，不能推广为认领、注销等所有后台任务的共同队列策略。
- `services/worker_leases.py` 校验任务 ID、`attempt_count`、`lease_token`、`owner_id`、`principal_version` 及活动主体状态。任务执行器提交结果时须再次满足对应租约和主体版本条件，防止失去租约或主体已变化的旧 Worker 写入；各类任务的实际提交条件以执行器为准。
- `services/notebook_generation_inputs.py` 将上传批次、Asset 与生成输入绑定；批次 ID 只能归属同一 Notebook，关闭后不再接收新输入，重复请求不得产生重复输入。生成任务固定输入快照及正文基准 revision，成功检查点可供恢复，质量或 CAS 失败不可部分覆盖正文。
- Notebook 专属答疑见 `ai/notebook_qa.py`：先检查当前保存正文的 revision，仅收集当前 Notebook 及其有效来源范围内的证据。草稿保留在服务端，SSE 在来源核验完成前仅输出阶段状态；最终答案经证据检查后才发出 `verified_result`。外部搜索若启用，须另经来源审查，不能扩展到其他用户、课程或 Notebook 的私有资料。
- 知识森林、知识关系和培养方案导入以课程、Notebook、正文和来源为依据，不另存第二套权威正文。导入的预览、确认和撤销受所属主体、版本及后续使用冲突约束；撤销前创建检查点，冲突时整批拒绝。账户认领和注销使用独立生命周期；`blocked` 保留数据与冻结状态，不自动丢弃或解冻。

## 原文件读取、上传与失败语义

新资料上传在 `services/uploads.py` 固定 `SOURCE_ROUTE='llm'`；`llm` 是持久化的路线值，`DIRECT_FILE_POLICY='deepseek-original-file-v1'` 是冻结在处理配置中的原文件读取策略标识，两者不是可互换的配置。Worker 仅接受该策略；旧配置缺失或不匹配时返回 `processing_route_retired`，没有自动回退到标准 OCR。此入口要求主模型及配置快照均为官方 `deepseek-flash`（`https://api.deepseek.com` 或 `/v1`），且当前 `DEEPSEEK_API_KEY` 非空；缺失时解析返回 `deepseek_file_provider_required`，不改走其他路线。服务可以在没有 AI 密钥时启动。

文档原件仅支持 `.pdf`、`.pptx`、`.docx`；流式接收会检查非空、大小、PDF 签名或 Office ZIP 容器。有效上传上限为通用、LLM 与 DeepSeek Files 100 MiB 三者最小值。原文件直读不做标准路线的本地页数或 DOCX 位置数检查；PDF 来源页只有在本地文字层唯一匹配后才可精确定位。文件上传至 DeepSeek 后保留不透明的意图与回执检查点；响应丢失且远端状态未确认时返回 `deepseek_file_upload_unconfirmed`，避免盲目重传与重复计费。

`Idempotency-Key` 在资料上传路径以 Notebook、路线及键组合查找既有处理任务，兼查旧 `standard` 路线键；相同键返回既有上传，不得重新读取并生成第二份资料。相同 Notebook 中内容哈希重复且未显式 `allow_duplicate` 时返回 409；显式允许才作为新讲次。`X-Upload-Batch-ID` 将上传关联到该 Notebook 的批次与生成输入；批次关闭后不再接收新输入。解析任务经历 pending/processing/completed 或 failed，批次输入据此转为 waiting_parse/parsing/ready/parse_failed；失败后通过资料/Asset 重试接口重新建解析尝试，沿用原文件读取策略。批次关闭且输入就绪后，协调器以输入指纹创建幂等生成任务；解析或生成失败保留状态供检查与显式重试，不能把失败解释为自动 OCR 回退。
