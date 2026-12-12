# 当前 HTTP 接口导航

核验基线：`8f4747ed857172e28fae0288717e154869cbf3a8`。本页是接口入口与安全边界，不复制全部字段。Backend 的实时字段以 `apps/backend/app/api/v1/routes.py` 注册的 Router、`schemas/` 和运行实例 `/openapi.json` 为准；Gateway 以 `apps/gateway/src/main.ts`、`auth/server.ts` 为准。

## Gateway 与身份

| 前缀/路径 | 用途 |
| --- | --- |
| `/api/auth/*` | Better Auth 会话、邮箱密码、OTP 验证/登录/重置；Gateway 另提供会话列表及撤销 |
| `/api/v1/account/claims/*` | Gateway 持有 HttpOnly 授权引用；authorize、availability、preview、confirm、events 查询 |
| `/api/v1/identity/deletion` | Gateway 账户注销入口 |
| `/api/*` | 经 Gateway 会话、Origin 和身份检查后代理到 Backend；拒绝客户端伪造的内部头 |
| `/healthz` | Gateway 进程健康，不代表数据库、Backend 或 Worker 均健康 |

认领 `confirm` 返回 202 表示事件入队，必须继续查询事件状态。内部预览与 Outbox 投递使用额外请求体签名；共享模式对受保护 Backend 请求要求绑定方法和原始编码路径的 HMAC v2。普通浏览器不得直调内部接口。

## Backend `/api/v1`

| 路由模块 | 主要能力 |
| --- | --- |
| `courses.py` | 课程列表、创建、概览、软删除与恢复 |
| `notebook.py`、`notebook_routes/` | Notebook、正文、资源、历史、附件与选区建议 |
| `materials.py`、`jobs.py`、`generation.py` | 资料、上传批次、处理与生成任务 |
| `conversations.py`、`agent.py`、`assistant.py` | 持久会话、Agent 消息、课程答疑 |
| `forest.py`、`forest_imports.py`、`knowledge.py` | 森林、培养方案导入、知识关系及兼容提案 |
| `identity.py`、`account_claims.py`、`user_admin.py` | 主体、内部认领和可选管理能力 |
| `config.py`、`backup.py` | 能力/健康/配置与受限备份操作 |

当前正式正文接口位于 Notebook 路由；旧 `/notes/...` Router 未在 `routes.py` 注册。`materials` 与 `knowledge` Router 仍注册，不能仅凭旧名称推断已经下线。Web 旧 `/courses/:courseId/notes` 等地址是前端重定向，不等于旧 Backend API 可用。

## 调用约束

Web 的请求封装在 `apps/web/src/api/`；身份切换要处理 `ACCOUNT_CHANGED`，不能在新会话下重放旧写请求。正文 PUT 带预期 revision，409 冲突不得覆盖；生成及认领是持久异步操作。上传能力及限制读取 `/config/capabilities`，不要把配置默认值直接当成所有入口的有效限制。管理员能力需功能开关及角色检查；配置、备份等操作另有环境/主体限制。扩展接口前先核对 Router、Schema、调用方和测试，再同步本页。

## 核心调用契约（路径均以 `/api/v1` 为前缀）

| 场景 | 方法与路径 | 调用及错误语义 |
| --- | --- | --- |
| Notebook 正文 | `GET/PUT /courses/{course_id}/notebooks/{notebook_id}/document`；`GET/PUT /notebooks/unbound/{notebook_id}/document` | PUT 携带预期 revision；409 表示并发冲突，不得静默覆盖或在新身份下重放 |
| 正文历史 | `GET /notebooks/{notebook_id}/revisions`、`GET /notebooks/{notebook_id}/revisions/{revision}`、`POST /notebooks/{notebook_id}/revisions/{revision}/restore` | 课程内 Notebook 另有 `/courses/{course_id}/notebooks/{notebook_id}/revisions` 同族路径；恢复仍受当前版本保护 |
| 来源与建议 | `GET /notebooks/{notebook_id}/blocks/{block_id}/sources`；`POST /notebooks/{notebook_id}/edit-suggestions/selection`；`POST /notebooks/{notebook_id}/edit-suggestions/{suggestion_id}/review` | 建议须先审核，再由受控操作应用；不得由模型直接覆盖既有正文 |
| 资料与批次 | `POST /notebooks/{notebook_id}/assets`；`GET /notebooks/{notebook_id}/upload-batches/{batch_id}`；`POST /notebooks/{notebook_id}/upload-batches/{batch_id}/complete` | 上传后查询批次及解析状态，关闭批次再进入生成；限制以 `/config/capabilities` 及实际处理路线为准 |
| 生成任务 | `POST /notebooks/{notebook_id}/generation-jobs`；`GET /notebooks/{notebook_id}/generation-jobs/{job_id}`；`POST /notebooks/{notebook_id}/generation-jobs/{job_id}/cancel`、`POST /notebooks/{notebook_id}/generation-jobs/{job_id}/retry` | 持久异步任务；取消和重试仍须检查所有权、状态、租约及正文版本 |
| Agent | `POST /conversations/{conversation_id}/agent-messages` | SSE 仅在证据核验后输出 Notebook 答疑最终结果，阶段事件不含未经核验的草稿 |
| 培养方案 | `POST /forest/curriculum-imports`；`GET /forest/curriculum-imports/{import_id}`；`POST /forest/curriculum-imports/{import_id}/confirm`；`GET /forest/curriculum-imports/{import_id}/revert-preview`；`POST /forest/curriculum-imports/{import_id}/revert` | 先预览再确认；撤销按版本及使用冲突整批检查 |
| 测验与复习 | `GET /courses/{course_id}/quizzes`；`POST /quizzes/{quiz_id}/attempts`；`GET /courses/{course_id}/quiz-mistakes`；`GET /courses/{course_id}/review-artifacts` | `quiz.py` 已注册；其他条目及字段以 Router/Schema 为准 |
| 术语和反馈 | `POST /courses/{course_id}/terms/explain`；`GET/POST /courses/{course_id}/feedback`；`PATCH /courses/{course_id}/feedback/{feedback_id}` | `terms.py`、`feedback.py` 已注册，均受课程归属检查 |

Gateway 的 `/api/auth/*` 由 Better Auth 处理；账户认领使用 `/api/v1/account/claims/*` 的授权、可用性、预览、确认、事件查询顺序，`confirm` 的 202 仅表示入队。`/api/v1/identity/deletion` 发起注销。Backend `/api/v1/admin/user-system/*` 受功能开关和管理员角色共同约束；内部认领/主体路由只供签名服务请求。Web API Client 在账户切换时报告 `ACCOUNT_CHANGED`，旧身份下的写请求不得自动重放。兼容 Router 虽仍注册，也不应据此为新功能选择旧正文路径。

路由模块清单另包括 `feedback.py`、`terms.py`、`quiz.py`；精确字段、状态码和全部端点以 Router、Schema 与当前运行实例 OpenAPI 为准。
