# NoteBuddy 模块职责地图

本文描述当前仓库源码中的主要模块职责，帮助协作者定位新代码的归属。它是导航和边界说明，不替代源码、API 契约或数据模型。若与实现不符，以当前源码为准，并在同一修改中修正文档。

## 仓库顶层

| 路径 | 职责 | 边界 |
| --- | --- | --- |
| `apps/gateway` | Better Auth 认证、邮件、账户生命周期和签名代理 | 通过独立认证库管理会话，向 Backend 签发可信主体；不能让浏览器伪造内部身份 |
| `deploy` | 共享部署配置与隔离验证 | 入口、数据库、网络边界及恢复以部署脚本和说明为准 |
| `apps/backend` | FastAPI 后端、数据模型、任务执行器和后端测试 | HTTP 接入、应用编排、领域能力与基础设施按职责协作；不因目录相邻而跨层堆放业务逻辑 |
| `apps/web` | React/TypeScript 浏览器客户端 | 页面通过 `api/` 经 Gateway 访问 Backend；页面组合业务 Feature，不直接承担后端持久化或绕过 API 模块请求 |
| `apps/desktop` | Electron 桌面包装 | 复用 Web 与本地服务运行契约；桌面主进程只负责桌面宿主能力 |
| `docs` | 架构、契约、操作、决策和验收资料 | 当前实现说明、提案与历史记录应标明状态及基线 |
| `scripts` | 本地环境、开发、检查、测试等自动化入口 | 命令副作用和数据目录以脚本实现及 README 为准 |
| `.githooks` | 可选的本地 Git 辅助检查 | 不能替代 CI、PR 审查或服务端分支保护 |
| `data` | 本机运行数据目录 | 数据库、上传资料和备份不纳入版本控制 |

## Gateway：`apps/gateway`

| 路径 | 职责 |
| --- | --- |
| `src/main.ts`、`src/config.ts` | HTTP 入口、路由/代理组合与部署配置 |
| `src/auth/server.ts`、`mail.ts` | Better Auth 会话、邮箱认证、邮件发送与限流 |
| `src/auth/account-deletion.ts`、`claim-authorization.ts`、`claim-outbox.ts` | 账户注销、认领授权与持久 Outbox 投递 |
| `src/auth/migrate.ts`、`src/auth/migrate-cli.ts`、`migrations/` | 独立认证库迁移与版本检查 |
| `src/identity/resolve.ts` | 解析会话和签发 Backend 请求身份 |
| `src/proxy/backend.ts` | Backend 代理及客户端内部头过滤 |
| `tests/` | 认证、代理、邮件、认领与认证库集成检查 |

## Deploy 与 Scripts

`deploy/` 管理共享模式容器、网络及部署烟测；`scripts/` 管理本地准备、启停、备份、恢复和测试。`scripts/dev.ps1` 启动 Worker、Backend、Gateway 和 Web；`scripts/test.ps1` 按选项运行静态检查、自动测试和构建。跨人修改这些公共入口的分工与集成顺序见 [协作指南](../CONTRIBUTING.md#公共文件与多人协作约束)。

## 后端：`apps/backend/app`

| 路径 | 职责 | 放置规则与依赖方向 |
| --- | --- | --- |
| `api/v1/` | HTTP 路由、请求/响应适配及文件传输 | 新接口按业务路由模块归属。`notebook.py`、`materials.py` 是兼容聚合入口；实际端点在相应 `*_routes/` 子目录。复杂用例、跨表聚合和事务由 Service 承接；课程简单列表等读取可以保留少量 ORM 查询。路由不负责资源范围规则或应用异常映射 |
| `services/` | 应用用例和跨模块编排，包括事务边界、资源范围检查和服务端业务规则 | 组合数据库与领域能力。Notebook 文档/历史/生命周期/资源、Material 聚合、DocumentIR 兼容读取、Asset 处理任务/预算、上传批次、会话/答疑编排、Forest 导入/读取、Knowledge 读取/审核、复杂课程聚合/生命周期及资源范围查询均有应用服务入口；预期业务错误使用框架无关错误并在应用边界映射。课程简单列表读取仍可在 Router。部分读取（例如按需渲染 PDF 页面）会写派生缓存并提交该副作用；其余读取保持只读。服务直接使用 SQLAlchemy，不要求 Repository 层 |
| `schemas/` | API 与应用边界的数据结构、校验和序列化契约 | 修改公共字段时同步 API 文档及 Web 类型/调用方 |
| `db/` | SQLAlchemy 模型、数据库连接、会话及数据库配置 | 数据库 schema 变化通过新增迁移；不能修改已发布迁移或另造正文存储 |
| `notes/` | Notebook 正文存储、revision/CAS、版本与派生目录能力 | `store.py` 是正式正文写入的统一底层路径；`index.py` 生成派生章节/文本投影 |
| `document_processing/` | 资料解析流水线、解析配置、DocumentIR 和解析质量处理 | 处理原始 Asset/Material；DocumentIR 是来源解析数据，不是 Notebook 正文 |
| `generation/` | 生成上下文、结构与质量校验等生成领域能力 | Worker/应用用例在质量门禁和 revision/CAS 保护下调用；不绕过正文写入路径 |
| `retrieval/` | 对 Notebook、解析资料等来源的范围化检索 | 受服务端课程/Notebook 范围约束；检索结果为派生读取，不成为新的权威内容库 |
| `ai/`、`web_search/` | 模型执行、Notebook 答疑、Agent 读取工具及外部搜索/来源核验能力 | 复用服务端证据和范围契约；外部 Provider 费用与凭据遵循配置、审计和预算边界 |
| `forest/`、`knowledge/` | 知识森林及知识关联的领域逻辑 | 基于课程、Notebook、目录和关系呈现/检索；不复制 Notebook 正文 |
| `workers/` | 持久任务队列的后台执行入口及 Worker 实现 | 任务创建由 API/服务契约发起，异步执行不依赖浏览器进程存活 |
| `parsers/` | 文件格式解析器及兼容适配 | 培养方案导入和离线评估使用本地解析器。Notebook 的资料 Worker 统一使用 DeepSeek 原文件直读 |

个人账户设置由 `api/v1/user_account.py`、`services/user_account_settings.py` 与 `db/user_account_models.py` 协作：Provider 密钥版本化加密保存，头像经规范化后存入私有数据目录。Web 界面在 `features/auth/UserAIProvidersPanel.tsx` 与 `avatarStore.ts` 中实现；Gateway 已认证 principal 是用户隔离边界。
| `core/` | 后端共享配置、通用错误和跨模块基础能力 | 仅放多个模块确实共享的基础设施，不作为业务杂物目录 |
| `apps/backend/migrations_pg/`、`apps/backend/alembic_pg.ini` | 当前 PostgreSQL Alembic 迁移环境及版本 | 新迁移保持单向、可审查；在隔离数据库验证 |
| `tests/` | 后端单元、集成、契约和边界测试 | 使用隔离临时数据；测试结果须对应明确代码基线和实际执行命令 |

### 后端请求依赖方向

```text
HTTP Client → api/v1 路由 → services 应用用例 → 领域模块 / db 与外部适配
                                  ↓
                           notes/store 正文写入
```

这是逻辑边界，不要求立即新增 Python 顶层目录或 Repository 抽象。复杂业务编排、数据聚合、资源范围规则和多步骤事务属于 Service；简单列表读取可保留路由内 SQLAlchemy 查询。路由拆文件本身不表示业务和事务已下沉；新增长业务用例仍应放入对应垂直 Service。

## Web：`apps/web/src`

| 路径 | 职责 | 放置规则 |
| --- | --- | --- |
| `main.tsx`、`App.tsx` | 应用启动、路由对象及顶层 Workspace/页面 shell 组合 | 路由身份、兼容重定向与错误边界属于应用导航；具体业务留给 Feature |
| `pages/` | URL 对应的页面入口和页面级组合 | 不把整项业务状态机、所有 API 请求和持久化规则塞入单一页面 |
| `features/` | 按业务组织的功能、状态、Hooks 和专属组件 | Notebook 编辑、上传/生成、森林、答疑等能力应归入明确 Feature；跨 Feature 复用需审慎抽公共接口 |
| `api/` | 按领域组织的 HTTP 请求、请求/响应映射及 API 类型 | 页面和 Feature 经此层调用后端，不直接散布 fetch/HTTP 细节 |
| `components/` | 跨业务复用的通用 UI 组件 | 保持业务无关；只在确有复用时提升，避免单页组件提前通用化 |
| `utils/` | 无明确业务归属的纯工具 | 领域规则应留在对应 Feature 或领域模块 |
| `styles.css`、`redesign.css` 及样式文件 | 全局主题、布局基础和组件样式 | 业务局部样式尽量贴近所属组件，遵循现有主题与响应式约定 |
| `types.ts` | 暂存公共/共享类型 | 新增领域类型优先放在所属 Feature/API 域，避免持续扩大全局类型入口 |
| `tests/`、`**/*.test.*` | 页面导航、组件、Feature 和 API 行为测试 | 覆盖用户可见交互与契约；单测不能替代真实浏览器验收 |

### Web 请求依赖方向

```text
Router → Page → Feature / Hook → api/ → Gateway → Backend API
             ↘ components/（共享展示组件）
```

当前 Notebook 页面已将文档、资源和生成等职责拆到对应 Hooks/Feature；继续拆分应由业务职责和状态边界驱动，不以文件行数作为验收标准。

## 正文、资料与派生数据边界

- 唯一正式可编辑正文：`Notebook.document_json`；写入须使用现有 `document_revision` / CAS、历史版本和统一存储逻辑。
- 来源解析：Asset/Material 关联的 ParseRun 与 DocumentIR，保留原始资料的解析版本、结构、位置及质量状态。
- 派生数据：`NotebookSection` 目录/文本投影、检索块、知识森林导航索引；可按权威来源重建，不是正文。
- 兼容/历史：旧 Note、NoteRevision、旧 API 和历史建议数据仅保留已明确的兼容、迁移、审计或历史用途。增加新业务前先确认当前路由与调用方。

详细数据读写和兼容接口以 [后端数据契约](backend-data-contract.md)、[API 文档](api.md) 及源码为准。现存提案见 [ADR-0023](architecture-decisions/ADR-0023-shared-auth-request-boundaries.md)，其状态仍为 Proposed。

## 新业务落点速查

1. 确认业务数据的权威来源和课程/Notebook 范围，不新增第二套存储路径。
2. 后端用例放在相应领域模块与 `services/`，路由只承担 HTTP 接入和映射；共享契约同时更新 schemas、前端 `api/` 与文档。
3. Web 页面负责组合，对应业务状态和交互归属 Feature；通用 `components/` 仅承载跨业务 UI。
4. 涉及数据库、正文、DocumentIR 或跨模块公共契约时，先按 [协作指南](../CONTRIBUTING.md) 的 ADR 流程记录方案并审查。
5. 按改动范围运行检查并记录结果；涉及真实材料、模型费用、浏览器或迁移的验收须明确区分自动化与人工证据。
