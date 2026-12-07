# 用户系统三阶段实施计划

基线：`feat/auth-database`，起始于 2026-12-06 的 `5fe669994e51d0fc3089a61ad937151f793ed95f`。

本文把《Notebuddy 用户系统最终建设计划》映射到当前源码。规划附件是产品目标资料；仓库 `AGENTS.md`、协作规则和经维护者接受的 ADR 才决定代码边界。实现代码不等于已验收，阶段门须保留独立证据。

**范围更新（2026-12-07）**：本计划早于 PostgreSQL-only 运行时提案 [ADR-0027](../architecture-decisions/ADR-0027-postgresql-only-runtime.md)。当前分支代码已配置为仅使用 PostgreSQL：旧 SQLite Alembic 入口失败关闭，历史 revisions 仅作档案，项目不导入旧 SQLite 数据。ADR-0027 仍标记为 **Proposed**，因此上述内容描述的是当前分支实现状态，不表示架构提案已获技术把关者接受，也不构成生产验收结论。以下阶段与验收门仍用于追踪用户系统功能。

## 2026-12-07 后续删减状态

- Backend 默认 Alembic 入口现指向 `migrations_pg`；旧 `migrations/env.py` 明确失败关闭。历史 SQLite revisions 保留，但不再由常规命令执行。
- 从常规 pytest 收集移除了 7 个只验证已退役 SQLite schema 升降级的数据迁移用例；当前 PostgreSQL 迁移契约由 `tests/test_pg_migrations.py` 保留。没有删除历史 migration 文件或应用层 legacy Note 数据整理服务。
- `scripts/postgres-local.ps1 -Check` 已改为只读：校验脚本管理的 DSN 与本地目标一致，并分别连接业务、认证及两个测试库；检查前后本地 `.env` 内容未变。
- CI 已拆分 PostgreSQL 依赖：Windows job 继续运行 lint、Web 和 Electron 构建；Ubuntu PostgreSQL 16 jobs 分别配置专用 `notebuddy_business_test` 与 `notebuddy_auth_test`，运行 Backend 关键测试/迁移契约、Gateway build/认证集成和 Web 认证页面测试。目前只做了 workflow YAML 解析，尚未等待 GitHub Actions 执行结果。
- 本轮静态证据：Gateway TypeScript build、Web production build、改动 Python 的语法/Ruff、PowerShell parser、默认 Alembic head、`git diff --check` 均通过；本地 `postgres-local.ps1 -Check` 通过。
- **尚未完成的验证**：未运行 pytest、Gateway/Web 行为测试、实际 PostgreSQL migration upgrade/schema diff、真实阿里云邮件、浏览器旅程或 Electron 安装包。用户系统整体验收门仍未通过。

## 2026-12-06 原计划阶段实现记录（历史快照）

以下记录来自原三阶段开发期间，不代表 2026-12-07 的当前实现或验收状态；如与上方“后续删减状态”冲突，以当前分支代码和明确标注的验收状态为准。此快照只用于保留当时的实现记录，不能作为当前完成证明。

- 阶段一：增加任务 owner/version 快照、PostgreSQL 队列跳锁、lease token、心跳超时回收、任务 checkpoint 主体版本检查；新增跨队列并发 admission，以策略单例行锁和活动任务计数限制全局 Worker 并发及每主体并发，跳过已达主体额度的候选任务；PostgreSQL Worker 可多进程运行，SQLite 保持单 Worker 锁。严格跨队列 FIFO/优先级调度仍未实现。账号生命周期资源清单按直接 owner、FK 闭包和显式 legacy sidecar 分类。shared Backend API 与 Worker 启动均要求身份强制、内部密钥与 PostgreSQL。新租约/调度迁移需要在空库/升级库和真实多 Worker 环境核对。
- 阶段二：新增匿名策略/额度、每日 AI 用量、存储配额、管理员角色与策略 API 及 Web 管理页（含全局/主体 Worker 并发配置）、认领预览/确认/outbox/inbox、认领 Worker lease/心跳/过期接管、本人进度轮询、Asset owner 文件转移/旧文件账本清理、认领完成后的 Gateway 会话/身份退役回执，注销冻结/资源与文件清理/认证侧会话与身份清理回执。Gateway 给注册、登录、匿名、验证、密码与邮箱更改路径加速率规则。真实认证库、邮件、并发生命周期行为仍未验收。
- 阶段三：SQLite→PostgreSQL 工具支持显式 owner-map（整表或逐行）、继承 Course/Notebook/Material 的子资源 owner、逐表与主键摘要、逐文件 SHA-256、source snapshot 指纹、执行前只读比对已审 dry-run manifest、幂等续跑和按 owner 隔离的文件输出；见 [迁移手册](sqlite-to-postgresql-runbook.md)。Electron 已接入深链认证回调及受限主进程 IPC 清 Gateway Cookie/HTTP 缓存，登录切换、退出及会话过期会调用；仍使用 defaultSession，尚未实现按账户独立 session partition。仍未证明覆盖所有历史 schema/全部派生数据，应用文件存储也尚未切换到该新目录结构。
- 原阶段记录还包含 SQLite/PG 双迁移设计；当前分支实现已改为 PostgreSQL-only，但对应 ADR-0027 仍待审。其余开发与验收描述均需以当前源代码及上方最新核验状态复查。

规划中仍未由本轮实现替代的工作：ADR-0019–0022、0025 维护者审阅/接受；全 API/文件/检索/导出范围逐项审计；数据库级复合 FK/RLS 方案；所有任务写回点 attempt+lease+owner/version 的完整 fencing 审计；跨队列严格 FIFO/优先级与 starvation-free 公平调度；PG schema diff/并发故障注入；匿名治理真实邮件、密码失败策略；注销备份保留与搜索/向量派生索引清除策略；Electron 按账户隔离 session partition、账户切换/深链/清缓存的打包行为验收；生产回滚、备份恢复和容量基准。迁移手册仅定义受控操作过程，不能替代真实历史 schema 覆盖核对。

## 阶段一：并发底座、PostgreSQL 与隔离

### A. 先完成基础契约和部署闸门

1. 审查/接受 ADR-0019、0020、0021、0022；明确认证 PG 与业务 PG 的库/Schema 部署、shared Backend DSN 强制、仅 Gateway 公网、失败关闭及迁移运行策略。
2. `apps/backend/app/core/config.py` 与启动校验：本地和 shared 模式都必须配置 PostgreSQL `DATABASE_URL`；Gateway、Backend 数据库的迁移状态独立检查；SQLite 不作为应用运行时，数据库行为验收使用隔离 PostgreSQL 测试库。
3. 建立隔离的 PostgreSQL CI 服务，验证空库安装、重复升级、降级、ORM/迁移 schema diff、partial index 谓词与 FK 删除行为；不使用用户数据或 ShenZhi 数据库。

### B. 资源归属闭包

1. 以 `docs/development/phase1/{routes,tables,files,unscoped-and-media}-matrix.md` 和源码调用图逐项审计，更新审计脚本与矩阵；标注根资源、通过父资源继承的子表、系统运维表、旁路/复合键和无法归属项。
2. 完成课程、未绑定 Notebook、Material/Asset、会话及消息/证据、知识/测验/森林、上传批次/版本/生成输入/任务、预算/供应商预留/处理 checkpoint 的 owner 解析和查询过滤；客户端提交的资源 ID 必须在进入检索/模型上下文前验证。
3. 统一覆盖原件、图片、附件、封面、派生页/图、缓存、向量检索、SSE、下载、备份/导出；每个文件字节响应均从已验证 owner 资源解析路径，不信任任意 storage key。
4. 按 owner 域重设唯一约束；为关键根/关联设计数据库复合 FK 或 RLS（需 ADR 定案）。legacy NULL owner 在 shared 模式不可见并可诊断，迁移/认领不得猜归属。

### C. 任务身份与多进程执行

1. 对 `UserPrincipal`、`ProcessingJob`、`AssetProcessingJob`、`NotebookGenerationJob`、`ForestJob`、`CurriculumImport` 增加生命周期版本与 owner 快照，历史字段先 nullable。
2. 由已验证主体/根资源创建任务，构造不可变 `TaskExecutionContext`；覆盖所有创建、重试、恢复入口。任务无 owner 的 legacy 行在 shared Worker 中隔离。
3. 在统一任务协调层实现 PG `FOR UPDATE SKIP LOCKED` claim、每类/每用户配额、公平调度、lease、heartbeat、超时接管、单调 fencing token 与幂等结果提交；所有运行 Worker 均使用 PostgreSQL。
4. claim、每次外部调用/检查点及最终提交校验任务 attempt、lease token、主体 active/version、资源 owner。主体冻结或版本变化时中止后续调用并拒绝迟到写入；保留 Notebook revision/CAS 和既有重试检查点。

### 阶段一验收门（未执行）

至少两个用户/匿名主体并行建课、笔记、资料；直接 ID、文件、检索、会话、缓存隔离；真实 PG 多进程 claim 互不重复；崩溃租约接管；过期 Worker fencing；冻结主体不能写回；PG migration/schema/并发集成通过。门未通过不进入公开认领流程。

## 阶段二：匿名、正式账户与生命周期

1. Gateway 匿名策略配置：关闭开关、环境默认值、每主体额度、保留期限/闲置清理、注册/登录/验证/重置频率限制、认证事件审计；Session 过期不删除业务数据。
2. 正式账户验收与补齐：邮箱验证、登录失败限制、密码管理、多设备 Session、资料、会话退出；角色与权限策略由服务端授权，角色不替代 owner。
3. 认领完整 Saga：源匿名 Session 一次性授权、目标已验证正式 Session 证明、脱敏 manifest 预览与哈希确认；Gateway 原子消费授权并写 outbox，Backend inbox 幂等建账；冻结源主体并停止旧任务；逐项转移 owner 根/关联/配额/文件引用；断点续传、冲突/人工处理、文件 hash/关系/数量对账；成功后回执 Gateway 撤销源 Session 并退休源身份。
4. 注销 Saga：冻结、版本递增、撤销会话、取消/等待任务安全点、清理或匿名化业务表/源文件/派生索引/向量/用户配置与密钥、备份保留期和删除证明、退役主体；提供可恢复状态与审计。
5. Web 页面与 API 补齐匿名状态/额度/保留策略/升级、预览/确认/进度/取消/恢复、注销确认与状态；明确每个错误和不可逆步骤。管理员 UI/API 使用独立授权模型。

### 阶段二验收门（未执行）

匿名全功能与关闭策略；验证/密码/会话限流；认领双边身份矩阵、并发确认、幂等冲突、网络故障与部分 item 恢复、hash 冲突人工处理；注销后旧 Session/任务无效且资源清理清单完整；管理员不可跨权限操作。

## 阶段三：运行时隔离、Web/Electron 与正式运行

1. 当前 rollout 不导入 SQLite 数据；维护者已确认没有需要保留的旧库行。现存离线导入器和手册不属于常规运行路径，也不是本轮发布门；若未来需要导入，须另行明确授权并按迁移手册在隔离库审查、演练。
2. 完整对账与恢复：验证 PostgreSQL 表/外键、owner、正文/版本/软删除状态、文件字节/hash、解析与检索重建及任务终态；备份恢复演练只在隔离 PostgreSQL 数据库和文件目录进行。SQLite 运行时和旧迁移执行路径已关闭。
3. Web：注册登录、匿名、验证/密码、会话管理、升级认领、注销、多用户并行及账户切换本地缓存清理。
4. Electron：安全 Cookie/Session 容器、OAuth/邮箱验证/重置 deep link、冷启动与已运行实例回调、多个账户切换、退出清 Cookie/cache；Renderer 不接触 auth secret/DB。
5. CI：Backend PostgreSQL schema/并发/故障注入、Gateway PostgreSQL 认证与限流、Web 用户旅程、Electron 打包与 deep-link smoke、安全依赖和迁移检查；按需进行 20 用户/100 任务基准并记录容量边界。
6. 运维：备份和恢复、连接池/Worker/队列监控、失败/认证告警、用量统计、生命周期审计、迁移发布回滚手册、健康检查和灾难恢复演练。

### 阶段三验收门（未执行）

旧 SQLite 数据导入不属于当前 rollout 的验收门。仍需完成 PostgreSQL 业务/认证库 schema 与 owner 对账、文件完整性、备份恢复、真实 Web 用户旅程和 Electron 打包/deep-link 验收；如未来要求导入旧库，须单独授权并先在隔离环境审查覆盖范围、恢复令牌和逐表关系。

### 最终 Definition of Done

阶段一、二、三的验收门均需有当前分支的可复核证据；真实 PG、Web 浏览器、Electron 安装包、PostgreSQL 迁移与备份恢复、压力证据分别记录。功能代码完成、mock、SQLite 测试夹具、历史报告均不能替代相应验收。旧 SQLite 数据导入不在当前 rollout 范围内。合并/推送另需用户明确授权，本开发目标不包含 commit/push。
