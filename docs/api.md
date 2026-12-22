# 当前 HTTP 接口导航与核心契约

核验基线：`be1034e6063cd1cf5510cbb9e8a4538180b0d7be`。Backend 在 `app/main.py` 将 `api/v1/routes.py` 注册到 `/api/v1`；本页路径均含该前缀。字段以 Router/Schema 与实际运行实例的 OpenAPI 为准。Gateway 路由以 `apps/gateway/src/main.ts` 和 Better Auth 配置为准。

## 身份、权限与写入

正常 Web/Electron 请求先到 Gateway：会话及 Origin 检查后，代理清除客户端伪造的内部身份头，再向 Backend 注入签名主体。Backend shared 模式校验主体和生命周期；生产 Compose 另启用绑定 HTTP 方法与原始编码路径的 HMAC v2 请求签名。除健康检查、OpenAPI 和少数内部生命周期接口外，Backend 开启强制身份时要求主体；这些内部接口另有独立签名或调用方约束，不能当作普通公开 API。所有资源操作还须检查 owner/课程/Notebook 范围。标记 `@ai_endpoint` 的写入或生成入口另拒绝匿名主体，可选的日次数限制单独控制。`GET /api/v1/config/capabilities` 也经 Gateway 会话代理，不能因 Backend 未加额外路由权限而视为匿名公网接口。

`GET` 通常读取，但解析页渲染等读取路径可能写派生缓存；`POST/PUT/PATCH/DELETE` 可能直接写数据库、文件或只创建异步任务，以对应 Service 为准。认证或主体缺失通常为 401，资源越权可能以 404 隐藏存在性，冻结或禁止使用为 403；正文 revision、重复上传或任务状态冲突可能为 409；文件过大为 413，格式无效为 415；功能/Provider 不可用及日次数限制另有 503/429。不要把这些概括当作每个端点的固定返回码。

## Gateway 入口

| 方法与路径 | 作用及状态 |
| --- | --- |
| `GET /healthz` | 仅 Gateway 进程健康，不代表数据库或 Worker 健康 |
| `GET /api/auth/public-config`、`GET /api/auth/list-sessions`、`POST /api/auth/revoke-session` | 前者公开认证前端配置；后两者读取或修改当前会话 |
| `POST /api/auth/sign-up/email`、`POST /api/auth/email-otp/verify-email`、`POST /api/auth/email-otp/send-verification-otp`、`POST /api/auth/email-otp/request-password-reset`、`/api/auth/*` | Gateway 显式包装与 Better Auth 的邮箱、OTP、会话路由；实际请求体和细项以 Better Auth/Gateway 为准 |
| `POST /api/v1/account/claims/authorize`、`GET /api/v1/account/claims/availability`、`POST /api/v1/account/claims/preview`、`POST /api/v1/account/claims/confirm`、`GET /api/v1/account/claims/events/:eventId` | 认领授权与可用性检查后预览、确认、查询事件；`confirm` 的 202 仅表示 Outbox 入队，必须继续查询结果 |
| `POST /api/v1/identity/deletion` | 接收账户注销；后续业务侧生命周期异步推进 |
| `/api/*` 代理 | 需会话及可信 Origin；`X-Expected-User-Id` 不匹配返回 409 和 `ACCOUNT_CHANGED`，旧身份写请求不得在新 Cookie 下重放；配置写入与备份路由被 Gateway 拒绝 |

## Backend 已注册模块

`routes.py` 注册以下全部业务 Router：`config.py`、`courses.py`、`materials.py`（含 `material_routes/`）、`jobs.py`、`knowledge.py`、`notebook.py`（含 `notebook_routes/`）、`generation.py`、`assistant.py`、`conversations.py`、`agent.py`、`feedback.py`、`backup.py`、`terms.py`、`forest.py`、`forest_imports.py`、`quiz.py`、`identity.py`、`account_claims.py`、`user_admin.py`（另含 `internal_router`）。`materials`、`knowledge` 等带旧名称的 Router 仍注册；旧 `/notes/...` Router 未注册。新功能应使用现行 Notebook 正文路径，不根据历史名称推断接口已下线。

| 业务 | 核心方法与路径 | 调用顺序及写入/错误语义 |
| --- | --- | --- |
| 课程与 Notebook 生命周期 | `GET/POST /api/v1/courses`；`GET/POST /api/v1/courses/{course_id}/notebooks`；`POST /api/v1/notebooks/unbound`、`POST /api/v1/notebooks/{notebook_id}/bind`、`/associations`、`/bulk-manage`、`/unbind`、`/move`、`/restore`；`PUT /api/v1/notebooks/{notebook_id}/associations`、`DELETE /api/v1/notebooks/{notebook_id}/associations/{course_id}` | `POST /notebooks/unbound` 可带 `course_ids` 原子创建未分类或多课程笔记；创建、绑定、添加/移除单条课程关联、原子替换单篇笔记全部标签、移动、删除和恢复均检查归属；`associate` 批量关联和 `remove` 批量移除同一事务提交并拒绝部分无权 ID；`move` 仍按旧语义处理；单门课程不限制 Notebook 数量 |
| 正文与历史 | `GET/PUT /api/v1/courses/{course_id}/notebooks/{notebook_id}/document`；`GET/PUT /api/v1/notebooks/unbound/{notebook_id}/document`、`/api/v1/notebooks/{notebook_id}/document`；`GET /api/v1/notebooks/{notebook_id}/revisions`、`GET /api/v1/notebooks/{notebook_id}/revisions/{revision}`、`POST /api/v1/notebooks/{notebook_id}/revisions/{revision}/restore` | 直接笔记 ID 路径支持有关联课程的笔记；PUT 和恢复携带预期 revision，冲突 409，不得覆盖或自动重放。课程内历史另有 `/courses/{course_id}/notebooks/{notebook_id}/revisions` 同族路径 |
| 来源与编辑建议 | `GET /api/v1/notebooks/{notebook_id}/blocks/{block_id}/sources`；`POST /api/v1/notebooks/{notebook_id}/edit-suggestions/selection`、`POST /api/v1/notebooks/{notebook_id}/edit-suggestions/{suggestion_id}/review`、`POST /api/v1/courses/{course_id}/notebook-edit-suggestions/apply-all` | 模型建议需审核，再受控应用；写入仍须版本保护 |
| 资料上传与批次 | `POST /api/v1/notebooks/{notebook_id}/assets`、`POST /api/v1/notebooks/{notebook_id}/files`、`POST /api/v1/courses/{course_id}/materials`；`GET /api/v1/notebooks/{notebook_id}/upload-batches`、`GET /api/v1/notebooks/{notebook_id}/upload-batches/{batch_id}`、`POST /api/v1/notebooks/{notebook_id}/upload-batches/{batch_id}/complete` | 上传写 Asset/Material、批次输入及处理任务；`X-Upload-Batch-ID` 关联批次，资料路径可带 `Idempotency-Key`。同 Notebook 重复哈希默认 409；关闭批次后由协调器等待解析并安排生成 |
| 资料解析与结果 | `GET /api/v1/notebooks/{notebook_id}/assets/{asset_id}/processing-jobs`、`GET /api/v1/assets/{asset_id}/parse-runs`、`GET /api/v1/assets/{asset_id}/document`、`GET /api/v1/jobs/{job_id}`；`POST /api/v1/assets/{asset_id}/parse-retries`、`/cancel-processing`；`POST /api/v1/materials/{material_id}/retry`、`/reparse` | 查询任务及 DocumentIR，重试新建尝试，取消更新任务状态；资料原文件直读失败不会自动切换标准 OCR。失败的 PDF 可显式请求 `/retry?local_parse=true`，校验原件后改用本地文本解析，后续重试沿用本地方式。正文生成仍使用配置的生成器 |
| 正文生成 | `POST /api/v1/notebooks/{notebook_id}/generation-jobs`；`GET /api/v1/notebooks/{notebook_id}/generation-jobs`、`GET /api/v1/notebooks/{notebook_id}/generation-jobs/{job_id}`；`POST /api/v1/notebooks/{notebook_id}/generation-jobs/{job_id}/retry`、`/cancel` | 创建返回 202 并可用 `Idempotency-Key`；列表/详情读状态，重试和取消改变持久任务；正文写入受质量与 revision/CAS 保护 |
| 森林与关系 | `GET /api/v1/forest`、`GET /api/v1/forest/courses/{course_id}/tree`、`GET/POST /api/v1/forest/relations`；`POST /api/v1/forest/courses/{course_id}/suggest-relations`、`/rank-relations`；`GET /api/v1/forest/jobs/{job_id}`、`POST /api/v1/forest/jobs/{job_id}/retry` | 关系修改写库；建议/排序创建持久任务，先查任务结果再使用；另有课程最新任务查询 |
| 培养方案 | `POST /api/v1/forest/curriculum-imports`；`GET /api/v1/forest/curriculum-imports/{import_id}`；`POST /api/v1/forest/curriculum-imports/{import_id}/retry`、`/confirm`；`GET /api/v1/forest/curriculum-imports/{import_id}/revert-preview`、`POST /api/v1/forest/curriculum-imports/{import_id}/revert` | 创建后查询解析状态，预览再确认；撤销前查影响，版本或使用冲突时整批拒绝 |
| 测验、术语、反馈 | `GET /api/v1/courses/{course_id}/quizzes`、`POST /api/v1/quizzes/{quiz_id}/attempts`、`GET /api/v1/courses/{course_id}/review-artifacts`；`POST /api/v1/courses/{course_id}/terms/explain`；`GET/POST /api/v1/courses/{course_id}/feedback`、`PATCH /api/v1/courses/{course_id}/feedback/{feedback_id}` | 尝试、复习更新、术语解释与反馈写入按 Router/Service 检查课程及主体范围 |
| 会话与 Agent | `POST /api/v1/notebooks/{notebook_id}/conversations`、`GET /api/v1/conversations/{conversation_id}/messages`、`POST /api/v1/conversations/{conversation_id}/agent-messages`、`PATCH /api/v1/conversations/{conversation_id}/permission-mode`、`POST /api/v1/conversations/{conversation_id}/auto-title` | Agent 返回 SSE；建流前校验会话及请求中的资料/Notebook 归属。会话有 ask/write 权限：ask 只回答，write 允许 Agent 按范围提出待审笔记修改建议（不直接改正文），切换立即落库且只影响当前会话。首轮回答完成后自动使用 AI 提炼会话主题（不可用时降级首问截断），也可按归属触发 AI 自动命名；会话消息可持久化 |
| 身份与管理 | `GET /api/v1/identity`；`GET /api/v1/identity/claim-events/{event_id}`；`GET/PUT /api/v1/admin/user-system/policy`、`GET /api/v1/admin/user-system/principals` | 管理路由需功能开关及管理员角色，关闭时 404；内部认领与主体同步接口只供可信服务调用，不应由浏览器直接请求 |
| 账户个人设置 | `GET /api/v1/account/ai-providers`、`PUT/DELETE /api/v1/account/ai-providers/{provider_type}`、`PATCH /api/v1/account/ai-providers/default`、`POST /api/v1/account/ai-providers/{provider_type}/test`；`GET/PUT/DELETE /api/v1/account/profile/avatar` | Gateway 会话代理后的注册账户接口；主体只从已验证的 principal 获取。API Key 不回显，按 principal 隔离并以 AES-GCM 加密；只允许 OpenAI/DeepSeek 官方 HTTPS 端点。列表同时返回 `credential_storage_available` 与 `system_provider_available`；连接测试返回有限状态分类且不返回供应商原始正文。头像最大上传 2 MiB，服务端重编码 WebP 并存到私有文件目录；注销时清理关联记录与文件 |
| 配置与备份 | `GET /api/v1/config/capabilities`、`GET /api/v1/health`；`GET/PATCH /api/v1/settings`；`POST /api/v1/backups/export`、`/preview`、`/restore` | 运营设置与备份接口在 Gateway 普通会话代理处被拒绝；仅受控本地操作，恢复有隔离目标约束 |

表内用斜杠简写的同族末尾路径只为导航，精确方法、完整路径、请求体与响应码以源码和当前 OpenAPI 为准。资料来源上限以 `GET /api/v1/config/capabilities` 的当前值及服务端校验为准，不能把配置默认值当成所有路线的有效限制。
