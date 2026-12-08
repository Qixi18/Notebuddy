# API 路由现状（2026-11-03 源码核对）

DeepSeek 审读任务的 `prompt_version` 为 `reviewed-markdown-v2`。`error_code` 和 `error_message` 沿用原字段。`generation_quality_failed` 表示修订后仍存在影响写入的结构、公式或有来源证据的内容错误，消息会列出失败类型和简短原因。`math_renderer_unavailable` 表示本地公式验收依赖未就绪。审读服务不可用或仅剩优化建议时，对通过本地验收的正文标记待核对。失败任务可按现有流程重试并复用已成功的批次。见 [ADR-0013](architecture-decisions/ADR-0013-reviewed-notebook-generation.md)。

2026-11-10 简化 AI 流程：页面读取和正文生成采用文本/Markdown，接口仍返回既有 DocumentIR 和编辑器文档结构。模型正文来源关联由本地按实际输入批次建立，`generator_version=markdown-batch-v1`，来源置信度为 null，不声称逐句精确核验。价格/FX 缺失或过期、usage 不完整只影响计价记录，不使有效回答失败；实际 Token、可用的部分 usage 和未知费用状态保留。重试复用有效检查点，同时重新核对已完成来源，避免重复追加。见 [ADR-0009](architecture-decisions/ADR-0009-simplify-document-ai-flow.md)。

2026-11-10 消费上限移除：`GET /settings` 的 `budget.limit_cny=null`、`limit_enforced=false`；费用估算开启时，`GET /assets/{asset_id}/processing-budget` 的 `limit_fen`、`remaining_fen` 为 null，新增 `limit_enforced=false`。`NOTEBOOK_ENABLE_COST_ESTIMATES` 默认关闭；关闭时不创建新费用预留/结算记录，费用查询返回 404，但模型调用和独立的 Token 用量审计继续运行。历史费用与状态记录保留，前端不展示费用配置。详见 [ADR-0008](architecture-decisions/ADR-0008-remove-file-spending-ceiling.md)。

局部识别不确定以 quality issue `content_needs_review`（warning，包含页码）返回，保留有效内容并允许继续生成；不再仅因 `uncertain=true` 返回整份解析失败。完全不可读或没有有效内容仍失败，无请求/响应结构和数据库迁移变化。

## Gateway 账户认证（2026-12-07）

Gateway 认证路由位于 `/api/auth`，由 Better Auth 提供；不属于下方 FastAPI `/api/v1` 路由清单。注册仍使用邮箱、昵称和密码，创建账户后通过 `POST /email-otp/verify-email` 提交邮箱与 6 位验证码。验证码发送使用 `POST /email-otp/send-verification-otp`，请求体为 `{email, type}`；`type` 支持 `email-verification` 与 `sign-in`。OTP 免密登录使用 `POST /sign-in/email-otp`，请求体 `{email, otp}`；密码重置使用 `POST /email-otp/request-password-reset` 和 `POST /email-otp/reset-password`（后者请求 `{email, otp, password}`）。发送和校验由 Gateway 限流，未知邮箱的登录/重置发送响应不泄露账户是否存在。标准邮件验证链接与密码重置链接入口已关闭；邮箱变更仍按 [ADR-0026](architecture-decisions/ADR-0026-email-otp-and-directmail.md) 保留链接确认流程。

2026-11-10 图片输入调整：上传及读取不再以图片能力预检为前置条件。`GET /settings` 的 `vision` 字段保留兼容，其连接身份复用 `deepseek` 主模型；旧 `NOTEBOOK_VISION_BASE_URL/MODEL/API_KEY/TIMEOUT_SECONDS` 写入字段仍接收，但不控制请求路由。`POST /config/test-vision-capability` 仅保留为显式诊断接口，不由设置页或上传自动调用。读图计价复用主模型价格，`NOTEBOOK_VISION_MAX_IMAGE_TOKENS` 继续用于图片预算上界，留空默认 100000；预算失败仍通过既有 `budget_*` 错误报告。无数据库迁移，详见 [ADR-0007](architecture-decisions/ADR-0007-primary-model-image-input.md)。

2026-11-05 标准资料处理升级保持既有路由、请求/响应字段、归属校验与错误语义；默认文档大小/页数改为 **200 MiB / 2,000 页**，已有配置仍优先。客户端应读取 `GET /api/v1/config/capabilities` 的有效限制。重新解析后的 IR 可能有更多实际来源块和矢量图证据，未解读图形继续通过既有 quality/issues 字段报告；正文、引用、revision/CAS 契约不变。详见 [标准处理说明](parsing.md) 与 [ADR-0005](architecture-decisions/ADR-0005-standard-document-completeness.md)。

前缀为 `/api/v1`，路由模块以 `apps/backend/app/api/v1/routes.py` 实际注册为准。此处的主路径/兼容分类不意味着兼容 API 已废弃，也不代表每个响应字段均已完成文档化。2026-11-03 核对的已注册模块中没有旧 `notes` API Router；当前 Notebook 正文以 Notebook 路由为准。

| 类别 | 方法/路径 | 用途与边界 |
|---|---|---|
| 当前主路径 | `GET/PUT /courses/{course_id}/notebooks/{notebook_id}/document`；无绑定 Notebook 对应 `/notebooks/unbound/{notebook_id}/document` | 读写 Notebook JSON 正文；PUT 校验预期 revision，冲突不覆盖 |
| 当前主路径 | `POST /notebooks/{notebook_id}/assets`、`/upload-batches/{batch_id}`、`/complete` | 登记资源、查询/完成持久上传批次 |
| 当前主路径 | `GET /notebooks/{notebook_id}/revisions`、`/revisions/{revision}`；`POST .../restore` | 正文版本查询与受 revision 保护的恢复 |
| 当前主路径 | `POST /courses/{course_id}/notebooks/{notebook_id}/attachments`、`POST /notebooks/{notebook_id}/attachments` | Notebook 正文附件上传；注意它与来源资料 Asset 上传不同 |
| 当前主路径 | `GET /assets/{asset_id}/document`、`/document/runs/{run_id}` | 读取当前或指定 DocumentIR/解析版本 |
| 当前主路径 | `/notebooks/{notebook_id}/generation-jobs` 及 job 查询、重试、取消 | 持久生成任务；基准 revision 和输入快照用于安全合并 |
| 当前/兼容能力 | `GET /courses/{course_id}/knowledge-graph`、`GET /courses/{course_id}/knowledge-structure`、`GET /courses/{course_id}/knowledge-proposals`、`GET /courses/{course_id}/knowledge-changes`、`POST /knowledge-proposals/{proposal_id}/review` | `knowledge.py` 仍注册；图和结构从 NotebookSection 派生，提案 API 保留课程知识提案工作流 |
| 当前主路径 | `/agent`、`/conversations`、`/forest`、`/quiz` 等模块 | 会话/Agent、森林、测验等接口；服务端校验课程或 Notebook 范围 |
| 保留兼容 | `/courses/{course_id}/materials`、`/materials/{material_id}/...` | 传统资料接口仍由已注册的 `materials` 模块提供；不构成新正文源 |
| 历史/未注册 | 历史文档中列出的旧 `/notes/...` API | 当前 `routes.py` 未注册 Note Router。Web `api/notes.ts` 标记为 retired 且无运行时导入方；`useNoteEditor` 也无运行时导入方。旧模型、迁移和类型不能据此视为已删除 |
| 历史/撤销 | 本轮未发现并逐项证明的撤销路由 | 不作废弃清单推断；需有代码与调用方证据后再列 |

## Gateway 账户认领授权（MVP）

以下路径由 Gateway 处理，不属于 FastAPI `routes.py` 的直接路由，也不经普通 Backend 代理：

| 方法/路径 | 权限 | 当前行为 |
|---|---|---|
| `POST /api/v1/account/claims/authorize` | 当前有效匿名 Better Auth Session | Gateway 从 Session 解析源用户和 Session ID，忽略客户端提交的 source ID；创建或复用一次性授权，并用最长 24 小时且不超过源 Session 有效期的 HttpOnly Cookie 承接引用。JSON 仅返回 `{expiresAt}`。正式用户为 403，无有效会话为 401 |
| `POST /api/v1/account/claims/preview` | 当前有效、邮箱已验证的正式 Better Auth Session | 不接收授权 ID 请求体；Gateway 从 HttpOnly Cookie 读取引用，检查目标 Session、持久授权与源 Session 后，从授权记录读取源身份并签名调用 Backend 预览；响应为不含资源 ID/内容的清单统计。缺少引用为 404，无效/过期/已消费授权拒绝 |
| `POST /api/v1/account/claims/confirm` | 当前有效、邮箱已验证的正式 Better Auth Session | 不接收授权 ID 请求体；Gateway 重新检查 Backend Manifest，只有 `ready=true` 才在认证库事务中消费授权并写入 Outbox，返回 `202 {eventId, status}`，并清除授权 Cookie。事件由 Gateway Outbox Worker 重试投递，Backend Inbox 幂等接收 |

授权 Cookie 限定在 `/api/v1/account/claims` 路径且设置 `HttpOnly`；本地同源 Web 使用 `SameSite=Lax`，shared 部署和 `app://notebuddy` 使用 `Secure; SameSite=None`。Gateway 对写请求执行 Origin 白名单校验。账户页面在已验证目标 Session 下尝试预览 Cookie 对应授权，不把授权引用存入 `localStorage`、URL 或请求体。Backend 身份接口提供认领状态；当前没有独立的认领状态/取消 API。确认接口只表示事件已接收/排队，不能单独证明资源转移已完成。授权记录和 Gateway `auth_outbox` 均使用 PostgreSQL；outbox 投递器支持签名投递、租约、重试与拒绝状态。内部 Backend 路径 `/api/v1/internal/account-claims/events` 与 `/api/v1/internal/account-claims/preview` 仅接受 Gateway 短时请求体签名，不是公网客户端接口。shared PostgreSQL、多实例故障恢复、真实浏览器和打包 Electron Cookie 行为仍需分别验收。

Backend 已增加 Gateway 专用 `POST /api/v1/internal/account-claims/preview`：请求体需使用 `account-claim-preview-v1` 短时 HMAC 签名，并绑定 Gateway 注入的正式目标主体。响应包括源/目标生命周期版本、manifest 版本/hash、资源计数、总文件字节数、活动任务数及冲突代码，不返回资源 ID、文件名或正文。Manifest hash 覆盖被纳入清单的完整数据库行快照。资源清单按课程/Notebook 所有权根遍历外键后代，并显式处理无外键预算、供应商预留和资产处理 checkpoint；跨主体关系、悬空旁路记录、未分类表/复合键资源、活动任务以及仍存在的无归属 `CurriculumImport` 会使 `ready=false`。Backend 端点只提供预览，不冻结源账号、不转移数据。

以下历史分阶段内容含仍注册的当前/兼容 API，也含已演进的旧设计描述，不能整段视为当前 API 清单。特别是其中 `/notes/...`、`/sources/...` 和 NoteSuggestion 路径属于旧 Note API 记录，当前 backend 未注册这些接口；前端 `api/notes.ts` 与 `useNoteEditor` 没有运行时调用方。App 中旧前端地址 `/courses/:courseId/notes/:noteId` 仅重定向到 `/courses`，不是后端 API，也不代表旧笔记已恢复。Knowledge 模块仍提供课程 KnowledgeProposal 查询与审核。上述历史路径不改变 Notebook 正文以 `document_json` 为唯一权威源的契约。当前注册路由为 `config, courses, materials, jobs, knowledge, notebook, generation, assistant, conversations, agent, feedback, backup, terms, forest, forest_imports, quiz`。详细参数请对照路由 schema；此页分组尚未逐端点补全权限、响应字段和自动测试覆盖。

下列按阶段保存的 API 表格是历史契约快照，其中涉及旧 Note API 的行不代表当前路由注册或验收；实际请求能力须以当前 Router 注册和 schema 为准。

# API 契约

## Notebook 原文件处理（2026-11-24）

以下端点均使用 `/api/v1` 前缀。原文件读取与历史版本兼容见 [ADR-0011](architecture-decisions/ADR-0011-deepseek-original-file-reading.md)。

- `POST /courses/{course_id}/materials`、`/notebooks/{notebook_id}/files`、`/notebooks/{notebook_id}/assets` 统一登记 DeepSeek 直读。旧客户端提交的 `processing_route` 表单项被忽略。
- `GET /config/capabilities` 的 `direct_file_max_upload_bytes` 返回实际文档上传上限。仍返回历史 `default_processing_route` 与 `processing_routes` 以兼容旧客户端。新界面上传培养方案原文件也采用同一上传上限。
- `POST /materials/{material_id}/retry`、`/reparse` 和 `POST /assets/{asset_id}/parse-retries` 读取原件。移除切换路线和手动 OCR 的端点。旧未完成任务返回 `processing_route_retired`，由重试入口发起直读。
- 上传批次保留处理阶段与任务状态。输入带 `material_id` 时可使用资料重新读取 API，图片使用资源重试 API。正文生成与藤蔓分析状态分别返回。
- `POST /assets/{asset_id}/cancel-processing` 取消活动读取。既有原件和成功版本继续可用。生成阶段使用 generation-jobs 取消接口。
- 解析版本的 `file_level_source=true` 表示解析结果按整份资料存储。PDF 证据块在本地文字层唯一匹配时，`GET /assets/{asset_id}/document/pages/{page_number}/evidence` 的该块会带可选的 `original_pdf_page`。正文来源 API 对应返回核实的物理页码，`original_url` 带 `#page=N`。其余直读引用返回 `page_number=null` 和整份资料链接。旧页级引用继续按已核实的页码定位。

## Notebook 选区修订（2026-11-30）

- `POST /api/v1/notebooks/{notebook_id}/edit-suggestions/selection` 请求包含 `expected_revision`、`block_id`、`intent`、`instruction` 和 UUID `request_id`。局部文字包含 UTF-16 相对偏移 `start`、`end`，整块省略两者。列表项与表格单元格中的文本段用可选 `path` 指定从稳定块出发的节点位置。意图可选 `clarify`、`correct`、`example` 和 `custom`。同请求 ID 与参数重试返回已有建议。
- 返回 201 和现有待审建议模型。`operations` 中 `replace_selection` 提供原文、替换 Markdown 和实际引用的资料摘录。正文或资料发生变化返回 409，选区或要求无效返回 422，模型错误返回 502，未配置返回 503。生成建议未写入正文。
- 沿用 `GET /api/v1/notebooks/{notebook_id}/edit-suggestions` 重开待审项。确认与丢弃仍通过 `POST /api/v1/notebooks/{notebook_id}/edit-suggestions/{suggestion_id}/review`。
- 选区修订的 Markdown 可用 `==文字==` 表示高亮。前端「高亮重点」复用 `custom` 修订意图，确认后将高亮写入正文文本标记。

## 多笔记本与续读（2026-10-15）

每门课程最多容纳 3 本有效笔记。创建课程笔记、归入、移动、批量移动及恢复到课程时，超额返回 HTTP 409 和 `detail.code=course_notebook_limit`。批量移动已在目标课程的笔记不重复占名额。回收站笔记可恢复到未分类。[ADR-0015](architecture-decisions/ADR-0015-course-notebook-capacity.md)

以下地址均使用 `/api/v1` 前缀。每个本、章节、笔记读写同时校验课程与笔记本归属，越界返回 404。

| 接口 | 契约 |
| --- | --- |
| `GET/POST /courses/{course_id}/notebooks` | 列出/创建笔记本；创建体 `{title}`，201 返回 `NotebookSummary`：`id,course_id,title,tree_slot,display_order,order_revision,is_default,created_at,updated_at`。空课程返回空列表，不在读取时创建默认本 |
| `GET/PATCH /courses/{course_id}/notebooks/{notebook_id}` | 返回 `NotebookRead`：`id,course_id,title,tree_slot,order_revision,chapters,historical_sections,removed_chapters`；PATCH 体 `{title}`。目录不含正文 |
| `GET .../notebooks/{notebook_id}/chapters/{material_id}` | 返回 `material_id,sections: NoteRead[]`；跨本、跨课或已移除章节返回 404 |
| `PATCH .../notebooks/{notebook_id}/order` | `{material_ids,expected_order_revision}`，必须完整列出本内活动章节；过期409、无效列表422。上传、移除、恢复只递增所属本目录版本 |
| `GET/PUT .../notebooks/{notebook_id}/reading-position` | GET 无记录返回 null。PUT 体 `{chapter_id,note_id,mode,section_offset,expected_revision}`，mode 为 chapter/book，offset 为 0..1；首次 expected_revision=0，成功返回 notebook_id、上述位置、新 revision 与 updated_at；冲突409 |
| `POST /courses/{course_id}/visit` | 服务端记录实际访问时间并返回 `{last_opened_at}`；课程查询包含该字段，后台生成与森林悬停不登记访问 |
| `GET /forest/courses/{course_id}/tree` | `{course_id,notebooks: NotebookRead[]}`；首页/森林共用轻量目录，不读取正文 |
| `GET /courses/{course_id}/notebooks/{notebook_id}/sections` | 小节的 `excerpt` 供叶子预览使用。标题没有直接正文时，可取该标题下第一个有正文的小节的摘要。前 300 字内开始的完整公式保留至闭合定界符，独立公式以 Markdown 数学块返回 |

上传 multipart 增加 `notebook_id`；多本课程必须明确目标，省略时仅单本兼容（空课程需先创建本）。重复文件检查和上传幂等键均包含本 ID：同本重复须显式确认，异本可分别导入。`MaterialRead`、`NoteRead`、`SectionRead` 和森林笔记搜索结果均包含 `notebook_id`；小节还包含持久 `tree_slot`，不因重排改变。书签保存采用乐观并发，可信本地 CORS 已允许 PUT；正文保存版本与书签版本独立。

Web 路由为 `/courses/:courseId/notebooks/:notebookId?chapter=<materialId>&section=<noteId>`，整本模式加 `mode=book`，历史整理用 `chapter=history`。叶子和搜索深链优先于旧书签；枝干恢复该本书签，失败保留待重试位置并提示。目标已移除时回到原本目录，不转到别本。旧单数 API 指向默认本；真正空课返回404，不自动写库。旧单数阅读路由和 `/courses/:courseId/notes/:noteId` 按真实Note归属解析。

前端画布快照 `KnowledgeTreeView` 可选 `knownNotebookIds: Record<courseId,string[]>`，用于跨上传页返回时识别新增主枝，属于本地session视图数据，不是后端API字段。无该字段的旧缓存首次不播放全树生长；新增枝600ms反馈遵守reduced-motion。

## 课程笔记本历史契约（2026-10-08）

本段记录旧单本契约；单数接口通过默认本兼容。多本作用域、空课与显式新路由以上方2026-10-15契约为准。

以下地址使用 `/api/v1` 前缀。

| 接口 | 契约 |
| --- | --- |
| `GET /courses/{course_id}/notebook` | 目录：`course_id`、`title`、`order_revision`、活动 `chapters`、`historical_sections`、`removed_chapters`。章节按 `chapter_order`，小节按 `section_order` 排序；目录不包含正文 |
| `GET /courses/{course_id}/notebook/chapters/{material_id}` | 本课程活动章节的 `material_id` 与 `sections: NoteRead[]`；不存在、跨课程或移除章节返回 404 |
| `PATCH /courses/{course_id}/notebook/order` | `material_ids` 必须完整列出本课程活动章节且无重复；`expected_order_revision` 是当前目录版本。成功返回新目录；过期返回 409，无效列表返回 422 |

上传、移除及恢复资料均递增目录版本。NoteRead 增加 `material_id`（历史笔记可空）、`section_key`、`section_order`；原笔记 ID、保存版本号、历史与来源接口保持兼容。知识图增加 `occurrences`，每项 `id=note_id`，同时包含概念 ID、资料 ID、稳定小节键、顺序和标题；同概念可以对应多个讲次小节。本讲笔记的网络来源限制在其 material_id。

历史整理的网络来源按笔记实际课件来源中的资料集合筛选；无法确定资料范围时返回空列表，不能返回概念在所有讲次中的来源。

Web 定位：`/courses/:courseId/notebook?chapter=<materialId>&section=<noteId>`；历史小节用 `chapter=history`，整本模式加 `mode=book`（包含所有历史整理正文）。旧 `/courses/:courseId/notes/:noteId` 按原 ID 转入对应位置。正文保存仍使用乐观版本号，AI 重解析变化只创建建议。

现有 `/api/v1` 地址保持不变。路由模块由 `routes.py` 汇总，包括 `courses.py`、`materials.py`、`jobs.py`、`knowledge.py`、`notebook.py`、`generation.py`、`assistant.py`、`conversations.py`、`agent.py`、`feedback.py`、`backup.py`、`terms.py`、`forest.py` 和 `forest_imports.py`。笔记相关路由位于 `notebook.py`，不是独立的 `notes.py`。输入和输出模型在 `app/schemas/` 按域声明，`app/schemas/api.py` 保留兼容导出。

| 能力 | 接口 | 阶段一行为 |
|---|---|---|
| 上传 | `POST /courses/{course_id}/materials` | 只保存文件并创建 `pending` 任务，返回资料和任务；执行器异步处理。支持可选 `Idempotency-Key` 请求头和 `allow_duplicate` 表单字段 |
| 查询任务 | `GET /jobs/{job_id}`、`GET /materials/{material_id}/latest-job` | 返回状态、阶段、进度、错误码、错误消息、尝试次数 |
| 重试 | `POST /materials/{material_id}/retry` | 仅失败任务可重试；新建待处理任务，原文件保留 |
| 配置状态 | `GET /config/status`、`GET /config/diagnostics`、`GET /config/provider-calls` | 区分未配置、已配置未验证及本进程最近一次连接结果；诊断返回本地路径、限制和脱敏的调用审计，不返回密钥 |
| 主动测试 | `POST /config/check/{deepseek\|embedding\|tavily}` | 用户主动触发单次最小调用；每服务至少间隔 1 分钟；可能产生费用，并记录状态/耗时/用量 |
| 课程移除 | `GET /courses/{course_id}/deletion-preview` → `DELETE /courses/{course_id}` → `POST /courses/{course_id}/restore` | 预览影响、删除前检查点、逻辑删除及恢复；有活动任务时拒绝 |
| 资料移除 | `GET /materials/{material_id}/deletion-preview` → `DELETE /materials/{material_id}` → `POST /materials/{material_id}/restore` | 同上；原文件、知识节点、用户笔记仍保留 |
| 恢复列表 | `GET /courses/deleted`、`GET /courses/{course_id}/deleted-materials` | 供本地 UI 显示可恢复对象 |

资料、笔记、任务等独立 ID 接口会校验所属课程仍有效；跨课程资料筛选不能用于另一课程答疑。答疑未传 `material_id` 时表示整门课程。

## 阶段三会话与知识整合接口

| 能力 | 接口 | 行为 |
|---|---|---|
| 持久会话 | `POST/GET /courses/{course_id}/conversations` | 会话只属于一个课程，切换课程不会带入旧历史 |
| 会话消息 | `GET /conversations/{id}/messages`、`POST /conversations/{id}/messages` | 保存有限历史窗口、学习目标、失败状态和证据映射；`idempotency_key` 防止重复消息 |
| Agent 流式会话 | `POST /conversations/{id}/agent-messages` | SSE 返回思考链（`thinking` 增量）、工具步骤、正文增量与最终回答；门禁前增量属未核验草稿，最终落库内容与核验徽标仍由证据门禁决定（ADR-0007）。用户提问、最终回答或失败状态写入同一会话历史，中间流事件不作为消息保存 |
| Notebook 编辑建议 | `GET /notebooks/{id}/edit-suggestions`、`GET /courses/{id}/notebook-edit-suggestions`、`POST /notebooks/{id}/edit-suggestions/{sid}/review`、`POST /courses/{id}/notebook-edit-suggestions/apply-all` | Agent 经 `propose_notebook_edits` 工具创建待审建议；接受/部分接受/拒绝与批量应用走 CAS（`expected_revision`），stale/冲突返回 409（ADR-0007） |
| 知识提案 | `GET /courses/{course_id}/knowledge-proposals`、`POST /knowledge-proposals/{id}/review` | 相似但名称不同的跨讲候选进入待确认状态，确认后写入变更记录 |
| 知识变更 | `GET /courses/{course_id}/knowledge-changes` | 查看新增、深化、来源补充和审核理由 |
| 笔记建议 | `GET/POST /notes/{id}/suggestions`、`POST /notes/{id}/suggestions/{suggestion_id}/review` | AI 只写建议；用户确认后才生成用户版本 |
| 反馈 | `POST/GET/PATCH /courses/{course_id}/feedback` | 答案、笔记、提案和来源反馈按目标去重并验证课程归属；PATCH 只更新人工处理状态和脱敏处理说明 |
| 术语说明 | `POST /courses/{course_id}/terms/explain` | 返回原文、常见译法、学科语境和出处不确定性；未配置可核验服务时保守返回，不伪造词源 |

三个提问入口（单次答疑、普通会话消息、Agent 流式消息）的 `teacher_persona` 均默认使用 `vodyanitsa`（沃雅妮莎）。历史客户端传入的 `elf`、`doubao`、`feiyu` 会归一为当前角色；其他未知值仍返回参数校验错误。前端统一发送 `vodyanitsa`。

答疑先检索课程内部资料；只有没有直接命中且策略允许时才调用联网搜索。回答来源按课件、网络补充、直接支持/相关支持分别标记。

独立的 `POST /courses/{course_id}/assistant` 是单次答疑，不写入会话历史。连续追问与刷新后恢复使用上述会话端点；数据库位置、失败记录和两种传输的共享规则见 [后端调用与业务数据存储契约](backend-data-contract.md)。

## 阶段四备份接口

| 能力 | 接口 | 行为 |
|---|---|---|
| 导出完整包 | `POST /backups/export`（可选 `course_id`） | 不传课程时导出工作区；传 `course_id` 时只保留该课程及其关联资料、原文件和哈希清单；两者均不含 `.env` 和派生索引 |
| 导入预览 | `POST /backups/preview` | 校验 PostgreSQL custom dump、版本、路径、数量和文件哈希，并返回当前同名文件冲突；不修改当前库 |
| 隔离恢复 | `POST /backups/restore`（multipart `file` + `confirmed=true`） | 仅在完成预览确认后恢复到本地隔离目录并记录状态，不替换当前数据 |
| 备份状态 | `GET /backups/{id}`、`GET /courses/{course_id}/backups` | 返回处理状态、清单摘要和脱敏错误 |

`GET /web-search/status` 继续兼容旧前端字段，但 Key 存在时状态是 `configured_untested`，不代表认证或搜索已成功。调用模型、联网和 Embedding 的实际结果需单独记录，不以配置状态替代联调验收。

## 阶段二解析与证据接口

| 能力 | 接口 | 行为 |
|---|---|---|
| 多格式上传 | `POST /courses/{course_id}/materials` | 接受 `.pptx`、`.pdf`、`.docx`；扩展名和容器结构都会校验，解析仍由本地持久化任务异步执行 |
| 能力与 OCR 状态 | `GET /config/capabilities`、`GET /ocr/status` | 返回后端真实支持的扩展名、上传/位置上限和 OCR 是否启用；前端据此显示限制 |
| 资料页面位置 | `GET /materials/{material_id}/pages` | 返回 `location_type`、`location_label`、`stable_location_key`、`extraction_method`、`confidence` 和告警；旧 `page_number` 字段继续保留 |
| 页面块级证据 | `GET /materials/{material_id}/pages/{page_number}/evidence` | 返回页面块、对象位置、提取方式、告警及当前有效关联笔记 |
| 资料来源覆盖 | `GET /materials/{material_id}/coverage` | 返回资料位置总数、已被有效来源引用的位置数、待检查位置数、位置明细和关联笔记 |
| 笔记来源定位 | `GET /notes/{note_id}/sources`、`GET /sources/{source_ref_id}` | 返回课件位置、来源状态和目标标签；来源状态不是 `active` 时，前端显示待核对提示 |
| 重新读取 | `POST /materials/{material_id}/reparse` | 通过持久任务重新读取原件；成功后才将新结果设为当前版本。已有页级来源仍可打开对应的历史版本 |

课程资料接收 PDF、PPTX、DOCX，Notebook 源图片接收 PNG、JPEG。文件进入 DeepSeek 直读，生成须通过 DocumentIR 质量检查。正文内联图片附件使用独立接口。

## 知识森林接口

以下地址均加 `/api/v1` 前缀。固定类型和请求字段以当前路由及 schema 为准；历史设计材料已从当前工作树清理，可从 Git 历史追溯。

| 能力 | 接口 | 行为 |
| --- | --- | --- |
| 森林课程概览 | `GET /forest` | 返回轻量课程信息、学期/层级/状态/顺序/独立版本与笔记数量，不包含笔记正文 |
| 全局标题搜索 | `GET /forest/search?q=...` | 最多40条有效课程/笔记标题命中与稳定定位ID，过滤软删除资料，不返回正文 |
| 修改课程树信息 | `PATCH /forest/courses/{course_id}` | 提交 `expected_revision`，旧版本返回 409；不复用笔记本排序版本 |
| 藤蔓与候选 | `GET/POST /forest/relations` | 读取或手动连接两门课程。可选 `source_section_title`、`target_section_title` 返回当前小节名称，`source_title`、`target_title` 仍为笔记本名 |
| 核对/移除关系 | `POST /forest/relations/{id}/refresh`、`DELETE /forest/relations/{id}` | 核对当前小节端点。移除后保留用户隐藏决定，模型分析时继续遵守 |
| 培养方案导入 | `POST /forest/curriculum-imports` | multipart `file`（PDF/DOCX）或 `text`。新界面提交文件时使用 DeepSeek 原文件直读，粘贴文本另行提取。历史客户端可显式传入 `processing_route`；历史任务沿用登记时的路线和非敏感模型身份 |
| 导入列表/预览 | `GET /forest/curriculum-imports`、`GET /forest/curriculum-imports/{id}` | 最近20条；返回路线、phase、progress、解析模式、告警、课程元数据、不可改来源及 can_revert |
| 导入确认/重试 | `POST /forest/curriculum-imports/{id}/confirm`、`POST /forest/curriculum-imports/{id}/retry` | 确认 `{rows:[...]}` 才关联或建课；失败可重试，已有课程和笔记不删除 |
| 撤销影响/执行 | `GET /forest/curriculum-imports/{id}/revert-preview`、`POST /forest/curriculum-imports/{id}/revert` | 展示恢复属性与回收空课程清单；创建检查点后重新检查版本/使用痕迹；冲突整批409，备份失败503；成功为 reverted |
| 关系分析任务 | `POST /forest/courses/{course_id}/suggest-relations` | 手动重跑分析；资料生成笔记后也自动登记任务 |
| 最近课程关联任务 | `GET /forest/courses/{course_id}/latest-job` | 返回最近持久任务或 null；聚焦课程时显示自动任务错误和原任务重试入口 |
| 森林任务查询/重试 | `GET /forest/jobs/{id}`、`POST /forest/jobs/{id}/retry` | 持久任务状态和可读错误，失败重试由独立执行器领取 |

详细课程树现使用 `/forest/courses/{course_id}/tree` 多本目录；叶子携带真实 notebook_id、chapter 与 section 定位原笔记。关系两端需真实笔记 ID，不能拿概念 ID 代替同一概念在各讲的具体笔记。

当前藤蔓以 Notebook 和稳定块 ID 为端点。正文和来源成功生成后，有外课正文时会登记独立的 `notebook_relations` 任务，通过现有上传批次的 `relation_jobs` 查看状态和重试。每侧最多 24 个候选小节，按笔记本分配名额，以有限长度的一次模型请求评估。提交结果前校验两端仍有效且正文指纹匹配。关系的 `origin` 区分 `ai` 与 `manual`。过期关系可在列表核对，画布只呈现有效端点。无模型时关系任务单独失败，正文仍可阅读。[ADR-0016](architecture-decisions/ADR-0016-notebook-vines.md)

`GET /api/v1/forest/relations` 返回模型给出的教学重要度 `importance`（1–5，未评估为 `null`）。`POST /api/v1/forest/courses/{course_id}/rank-relations` 接收 `{"target_course_id":"…"}`，为两门课之间未评估的有效关系登记补评任务，返回 `ForestJobRead`。找不到课程时返回 404，无待评估关系时返回 409。用现有森林任务接口轮询与重试。[ADR-0017](architecture-decisions/ADR-0017-vine-importance.md)
# 用户系统管理 API（2026-12 当前分支）

`/api/v1/admin/user-system/policy` 的 GET/PUT 仅管理员可用，且须显式设置 `NOTEBOOK_ENABLE_USER_ADMIN=true`；默认关闭时所有公开用户系统管理 API 返回 404，内部账户生命周期接口仍运行。策略响应除匿名开关、保留天数、AI 日配额与存储配额外，还包含 `global_worker_concurrency`（全局用户任务并发，1–1024）和 `per_principal_worker_concurrency`（每主体并发，1–128）。管理员页面会保存完整策略对象。AI 日次数限制默认关闭，须设置 `NOTEBOOK_ENABLE_DAILY_AI_LIMIT=true` 才执行。变更需 Backend PostgreSQL migration 已升级。

四类持久用户任务（材料解析、Asset 解析、Notebook 生成、森林任务）在同一 PostgreSQL 策略行锁下计数和认领，达到全局容量时停止认领；达到主体容量时跳过该主体，尝试同队列的其他主体。认领/注销清理队列不占 AI 任务槽。此策略不承诺跨队列 FIFO 或严格无饥饿。
