# 当前架构说明

本页描述当前仓库源码中的实现；分支职责见 [协作指南](../CONTRIBUTING.md)，Agent 简明规则见根目录 [AGENTS.md](../AGENTS.md)，模块职责见 [module-map.md](module-map.md)，详细数据契约见 [backend-data-contract.md](backend-data-contract.md)。历史设计只作为历史证据，不可覆盖当前代码事实。Notebook 与 Material 的复杂读取和写入、会话持久化与答疑编排、Forest 导入/读取、Knowledge 投影/审核、复杂课程聚合与生命周期均由应用服务承接；课程等简单列表允许路由直接查询。Service 使用 SQLAlchemy Session，不引入 Repository。Notebook/Material 的初始分层记录在 [ADR-0003](architecture-decisions/ADR-0003-service-layer-final-extraction.md)，其余复杂用例及验收范围记录在 [ADR-0004](architecture-decisions/ADR-0004-remaining-business-use-cases.md)；两份 ADR 仍为 Proposed，等待技术审查。

## 正文与来源

学习笔记从 DocumentIR 本地分批。DeepSeek 任务结合章节提纲写 Markdown 讲解，转换为编辑器区块后实际检查 KaTeX，再发起独立请求对照原资料审读。每批最多修正一次。结构、公式渲染和有可定位证据的严重内容错误仍须通过验收。审读不可用或仅剩一般优化建议时，将通过本地验收的正文标记待核对并继续保存。来源由本地按输入批次关联，最终沿用正文 revision/CAS 合并保存。重试可复用成功批次，模型使用量由既有链路计量。见 [ADR-0013](architecture-decisions/ADR-0013-reviewed-notebook-generation.md)。

编辑器局部修订由选区建议服务读取 Notebook 正文及该本笔记的资料。服务生成待审操作，确认后的正文与历史写入沿用现有建议审核和 CAS。[ADR-0012](architecture-decisions/ADR-0012-notebook-selection-revision.md)

图片读取和正文生成共用主模型连接身份；上传、纯模型和混合读页不依赖独立视觉配置或预检缓存。图片请求沿用主模型价格并记录每文件用量，不设置消费上限，旧预检接口仅作兼容诊断。该调整不改变正文/DocumentIR 边界、应用分层与数据库结构，见 [ADR-0007](architecture-decisions/ADR-0007-primary-model-image-input.md)（Proposed）。

```text
Notebook / Asset
  → 持久上传与处理任务
  → Document Processing / DocumentParseRun / DocumentIR
  → 生成快照与质量门禁
  → Notebook.document_json（唯一正式正文，document_revision）
  → 编辑器、章节投影、检索派生索引、森林导航、范围化 Agent 读取
```

Notebook 正文由 `apps/backend/app/notes/store.py` 的统一写入逻辑保存，并维护 revision、历史快照与章节索引。面向 API 的正文保存、历史恢复、图片资源归属检查和事务边界集中在 `apps/backend/app/services/notebook_document.py`；路由负责 Notebook 身份解析及响应适配，正文修改仍必须经 `write_document`。`apps/backend/app/notes/index.py` 中的 `NotebookSection` 是可重建目录/文本投影，不是第二正文源。`DocumentIR` 与 ParseRun 是源文件解析的版本化结构和质量信息；检索块、森林目录为派生数据。旧 `Note.content_markdown`、NoteRevision 与 `NotebookGenerationCandidate` 仍有迁移、兼容或历史含义，不应据此恢复旧正文链或删除历史资料。

## 请求与后台任务

Notebook 资料和源图片经 DeepSeek Files API 与 Flash 读取，回执和解析文本分别保存检查点。已完成的旧来源仍由 DocumentIR 读取，旧任务可用原件重试。培养方案的新 PDF 和 DOCX 任务共用原文件读取入口，并沿用独立的课程表提取、预览和确认流程。[ADR-0011](architecture-decisions/ADR-0011-deepseek-original-file-reading.md)

```text
React 页面 / Feature → Web API Client → FastAPI Router
                                      → Application Services → Domain Modules
                                                             → Infrastructure（数据库、文件存储、模型客户端）
持久任务 → Worker → Application Services / Domain Modules → 同一基础设施与正文写入路径
```

这是当前代码的逻辑依赖方向，不要求每个 Router 一对一建立 Service，也不暗示存在独立 BFF。数据库保存 Notebook 正文与 revision、Asset/ParseRun/任务状态和关联关系；文件存储保存上传原件及可重建的派生文件。AI 答疑由会话/答疑应用服务协调范围化证据、Notebook 专属核验、模型调用和响应；Document Processing 从 Asset 原件生成带位置与质量状态的 DocumentIR，生成任务再从有效来源构造正文候选。

`apps/backend/app/api/v1/routes.py` 注册 config、courses、materials、jobs、knowledge、notebook、generation、assistant、conversations、agent、feedback、backup、terms、forest、forest_imports、quiz 路由。Notebook 正文/历史、生命周期、阅读位置、资源、关系和建议用例位于相应 `app/services/notebook_*.py`；正文写入继续经 `notes/store.py`。Materials 子路由保留既有 HTTP 兼容入口，兼容文件聚合位于 `app/services/material_reads.py`，DocumentIR 查询、兼容页面/证据投影、页面渲染与图片路径解析位于 `app/services/document_reads.py`。上传批次查询由 `app/services/notebook_generation_inputs.py` 提供；解析重试、重新读取、图片重试、任务/预算读取和取消由 `app/services/asset_processing.py` 与 `app/services/processing_budget.py` 提供。会话查询、CRUD、幂等消息保存和失败记录位于 `app/services/conversations.py`，答疑用例编排位于 `app/services/assistant_execution.py`；Forest 的复杂读取及导入任务分别位于 `app/services/forest_reads.py`、`app/services/forest_imports.py`；Knowledge 图/结构/提案查询与审核位于 `app/services/knowledge_reads.py`；课程概览及创建、改名、访问、删除/恢复事务位于 `app/services/course_management.py`。课程简单列表读取仍允许路由直接查询。共享数据范围检查位于 `app/services/resource_scopes.py`。预期业务错误使用框架无关的 `ApplicationError`（Forest 领域层使用框架无关领域错误），由应用边界映射 HTTP 响应；路由保留 HTTP 参数校验、文件传输适配和响应模型。底层仍直接使用 SQLAlchemy Session，未引入 Repository。持久任务由 `apps/backend/app/workers/runner.py` 运行。缺少 Worker 时，异步解析/生成可滞留队列。

Notebook 上传登记 Asset/资源归属和持久任务；批次完成后由后台协调解析与生成输入。解析结果通过 Asset 关联当前/历史 ParseRun。生成 Worker 对解析结果执行质量检查与来源校验，使用任务基准 revision 与当前正文合并；revision 冲突应保留用户修改。上传后初始/增量生成允许在门禁后写正文；Agent 对已有正文的主动改动通过 `NotebookEditSuggestion` 或受控操作，并核对基准 revision。

课程资料接口接收 PDF、PPTX、DOCX；Notebook 图片资源使用独立上传接口接收 PNG、JPEG、WebP、GIF。这些资料经原文件直读生成 DocumentIR。笔记生成使用其质量报告和来源映射。

## 身份、资源归属与用户生命周期

Backend 仅接受共享密钥签名并带有效时间戳的 Gateway 主体。local 模式只有在未强制身份且未配置 `GATEWAY_INTERNAL_SECRET` 时，才把直连请求绑定到已登记的 `notebuddy-local-single-user`；配置密钥后缺失或错误签名、强制身份模式及 shared 模式都失败关闭。此本地主体不是 Better Auth 用户，也不继承 Gateway 用户的数据。

课程、Notebook、五类持久任务和 Forest/培养方案任务都必须记录 `owner_id`；任务还固定 `principal_version`。ORM 非空约束与外键对应 PostgreSQL 迁移线，Worker 在任务执行与提交时校验主体仍 active 且版本一致。认领及注销分别使用带 token 的租约、CAS 和可恢复台账；失去租约的旧 Worker 不得接管新 token 或继续破坏性工作。认领事件由 Gateway outbox 与 Backend inbox 对账，Web 将 eventId 按目标用户保存在 sessionStorage，超时后保留事件并允许手动查询。详见 [ADR-0020](architecture-decisions/ADR-0020-gateway-auth-boundary.md)、[ADR-0021](architecture-decisions/ADR-0021-ownership-isolation.md)、[ADR-0022](architecture-decisions/ADR-0022-worker-task-identity-and-fencing.md)、[ADR-0023](architecture-decisions/ADR-0023-anonymous-account-claim.md)、[ADR-0027](architecture-decisions/ADR-0027-postgresql-only-runtime.md) 与本轮 [ADR-0028](architecture-decisions/ADR-0028-local-single-user-principal.md)（Proposed）。

## Web 与知识森林

生成 Worker 保存正文与来源时登记独立藤蔓任务。首页和知识森林按课程对统计有效知识联系，同一对小节只绘一片藤叶。每对课程树关联 1–4 对知识点时绘一根，5 对起平均分配到两根。关联记录完整列在藤茎面板，详情使用稳定块 ID 导航到两端小节。显式定位连接关系对应的笔记本枝干，普通选择只更新强调样式。风摆在叶片图层执行。小节预览复用 KaTeX。[ADR-0016](architecture-decisions/ADR-0016-notebook-vines.md)

每门课程最多接收 3 本有效 Notebook。所有新增归属操作共用生命周期服务的事务容量检查，首页树冠仍按现有目录渲染。[ADR-0015](architecture-decisions/ADR-0015-course-notebook-capacity.md)

前端页面路由在 `apps/web/src/App.tsx` 声明为 `appRoutes` 嵌套路由对象，由 `apps/web/src/main.tsx` 直接创建 `createBrowserRouter`。`AppRoot` 提供 Workspace 状态，`AppLayout` 负责组合页面 shell，`AppSidebar` 承担侧栏界面，`NotebookNavigationGuard` 处理脏正文离开拦截，`useAssistantDockController` 管理助手坞状态。页面路由和旧路径重定向位于 shell 子路由；全局、Notebook、森林及答疑路由有 `errorElement`。当前未使用 loader/action。Notebook、助手坞和森林页面按需加载。资料页中的旧路径有 `LegacyMaterialsRedirect`，旧 `MaterialsPage.tsx` 仍在仓库，不能仅据文件存在推断它是当前主路由。知识森林从课程、Notebook/Section 和关系数据构建展示及定位，不复制正文。Agent 通过服务端工具读取 Notebook 与证据，并按课程/Notebook 范围校验。

具体请求、兼容接口和验证级别见 [API 契约](api.md)；DocumentIR 版本关系见 [解析说明](parsing.md)。

## 本地数据与运行

默认数据根目录是仓库 `data/`，可由 `NOTEBOOK_DATA_DIR` 覆盖；数据库和上传原件不进入 Git。启动入口、迁移副作用、端口和测试隔离以 [README](../README.md)、[operations](operations.md) 和脚本源码为准。`dev.ps1` 启动前会执行数据库迁移，因此只允许在用户已选择的本地开发数据目录使用；本轮不操作真实库。

## 架构决策

当前正文边界记录在 [ADR-0001](architecture-decisions/ADR-0001-notebook-document-source-of-truth.md)，状态 Proposed，未获审核。后端路由分层进度记录在 [ADR-0003](architecture-decisions/ADR-0003-service-layer-final-extraction.md) 和 [ADR-0004](architecture-decisions/ADR-0004-remaining-business-use-cases.md)，两者仍待技术审查。未来全局变化需先记录提案、同步 README 公告、数据契约、API、测试及 Agent 影响；不得把历史计划当作实施依据。
