# 用户系统三阶段实施计划

基线：`feat/auth-database`，起始于 2026-12-06 的 `5fe669994e51d0fc3089a61ad937151f793ed95f`。

本文把《Notebuddy 用户系统最终建设计划》映射到当前源码。规划附件是产品目标资料；仓库 `AGENTS.md`、协作规则和经维护者接受的 ADR 才决定代码边界。实现代码不等于已验收，阶段门须保留独立证据。

## 本轮实现状态

本轮按三阶段目标补写了身份、任务栅栏、生命周期、迁移和 Web/Electron 代码，并补了管理界面与运维/迁移手册。以下是代码交付范围，不代表验收通过；只做了 Python AST 语法解析和 Git 差异空白检查，没有运行测试/构建、真实 PostgreSQL、真实浏览器或 Electron 安装包验证。用户列出的阶段验收门仍全部待复核。

- 阶段一：增加任务 owner/version 快照、PostgreSQL 队列跳锁、lease token、心跳超时回收、任务 checkpoint 主体版本检查；新增跨队列并发 admission，以策略单例行锁和活动任务计数限制全局 Worker 并发及每主体并发，跳过已达主体额度的候选任务；PostgreSQL Worker 可多进程运行，SQLite 保持单 Worker 锁。严格跨队列 FIFO/优先级调度仍未实现。账号生命周期资源清单按直接 owner、FK 闭包和显式 legacy sidecar 分类。shared Backend 启动现在要求身份强制、内部密钥与 PostgreSQL。新租约/调度迁移需要在空库/升级库和真实多 Worker 环境核对。
- 阶段二：新增匿名策略/额度、每日 AI 用量、存储配额、管理员角色与策略 API 及 Web 管理页（含全局/主体 Worker 并发配置）、认领预览/确认/outbox/inbox、认领 Worker lease/心跳/过期接管、本人进度轮询、Asset owner 文件转移/旧文件账本清理、认领完成后的 Gateway 会话/身份退役回执，注销冻结/资源与文件清理/认证侧会话与身份清理回执。Gateway 给注册、登录、匿名、验证、密码与邮箱更改路径加速率规则。真实认证库、邮件、并发生命周期行为仍未验收。
- 阶段三：SQLite→PostgreSQL 工具支持显式 owner-map（整表或逐行）、继承 Course/Notebook/Material 的子资源 owner、逐表与主键摘要、逐文件 SHA-256、source snapshot 指纹、执行前只读比对已审 dry-run manifest、幂等续跑和按 owner 隔离的文件输出；见 [迁移手册](sqlite-to-postgresql-runbook.md)。Electron 已接入深链认证回调及受限主进程 IPC 清 Gateway Cookie/HTTP 缓存，登录切换、退出及会话过期会调用；仍使用 defaultSession，尚未实现按账户独立 session partition。仍未证明覆盖所有历史 schema/全部派生数据，应用文件存储也尚未切换到该新目录结构。
- 本轮补齐用户系统迁移及运维交付文档。随后修复了认领租约丢失/主体版本变化时转人工审核，SQLite 导入在写入前重做只读盘点并比对已审表摘要与文件哈希，以及 Electron 登出/切换时清除 Gateway Cookie 与 HTTP 缓存。本轮新增跨队列 Worker 并发策略、管理员配置、SQLite/PG 双迁移和 Proposed ADR-0025。当前检查覆盖的 Backend Python 文件 AST 解析通过；`git diff --check` 无空白错误（Git 输出 LF/CRLF 转换提示）。没有运行功能测试或 Gateway/Web/Electron 构建，也没有真实 PostgreSQL、历史数据导入、备份恢复、浏览器或打包验收。阶段门及最终 DoD 继续保持未通过状态。

规划中仍未由本轮实现替代的工作：ADR-0019–0022、0025 维护者审阅/接受；全 API/文件/检索/导出范围逐项审计；数据库级复合 FK/RLS 方案；所有任务写回点 attempt+lease+owner/version 的完整 fencing 审计；跨队列严格 FIFO/优先级与 starvation-free 公平调度；PG schema diff/并发故障注入；匿名治理真实邮件、密码失败策略；注销备份保留与搜索/向量派生索引清除策略；Electron 按账户隔离 session partition、账户切换/深链/清缓存的打包行为验收；生产回滚、备份恢复和容量基准。迁移手册仅定义受控操作过程，不能替代真实历史 schema 覆盖核对。

## 阶段一：并发底座、PostgreSQL 与隔离

### A. 先完成基础契约和部署闸门

1. 审查/接受 ADR-0019、0020、0021、0022；明确认证 PG 与业务 PG 的库/Schema 部署、shared Backend DSN 强制、仅 Gateway 公网、失败关闭及迁移运行策略。
2. `apps/backend/app/core/config.py` 与启动校验：shared 模式无 PostgreSQL `DATABASE_URL` 即拒绝启动；Gateway、Backend 数据库的迁移状态独立检查；本地 SQLite 仅维持单机开发/离线导入用途。
3. 建立隔离的 PostgreSQL CI 服务，验证空库安装、重复升级、降级、ORM/迁移 schema diff、partial index 谓词与 FK 删除行为；不使用用户数据或 ShenZhi 数据库。

### B. 资源归属闭包

1. 以 `docs/development/phase1/{routes,tables,files,unscoped-and-media}-matrix.md` 和源码调用图逐项审计，更新审计脚本与矩阵；标注根资源、通过父资源继承的子表、系统运维表、旁路/复合键和无法归属项。
2. 完成课程、未绑定 Notebook、Material/Asset、会话及消息/证据、知识/测验/森林、上传批次/版本/生成输入/任务、预算/供应商预留/处理 checkpoint 的 owner 解析和查询过滤；客户端提交的资源 ID 必须在进入检索/模型上下文前验证。
3. 统一覆盖原件、图片、附件、封面、派生页/图、缓存、向量检索、SSE、下载、备份/导出；每个文件字节响应均从已验证 owner 资源解析路径，不信任任意 storage key。
4. 按 owner 域重设唯一约束；为关键根/关联设计数据库复合 FK 或 RLS（需 ADR 定案）。legacy NULL owner 在 shared 模式不可见并可诊断，迁移/认领不得猜归属。

### C. 任务身份与多进程执行

1. 对 `UserPrincipal`、`ProcessingJob`、`AssetProcessingJob`、`NotebookGenerationJob`、`ForestJob`、`CurriculumImport` 增加生命周期版本与 owner 快照，历史字段先 nullable。
2. 由已验证主体/根资源创建任务，构造不可变 `TaskExecutionContext`；覆盖所有创建、重试、恢复入口。任务无 owner 的 legacy 行在 shared Worker 中隔离。
3. 在统一任务协调层实现 PG `FOR UPDATE SKIP LOCKED` claim、每类/每用户配额、公平调度、lease、heartbeat、超时接管、单调 fencing token 与幂等结果提交；SQLite 留单 Worker 模式。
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

## 阶段三：历史迁移、Web/Electron 与正式运行

1. SQLite 离线迁移工具采用预演/执行/校验模式：要求 owner-map 显式映射逐行历史主体；迁移元数据可识别的业务表与文件；生成行数/主键摘要/文件 hash 清单；同快照幂等续跑。未归属、复合主键、未知 schema、冲突和缺失文件都失败关闭。执行边界和回滚步骤见迁移手册。
2. 完整对账：每表数量、主外键关系、owner 非空率、正文/版本/软删除状态、文件字节/hash、解析与检索可重建状态、任务终态；备份恢复演练只在隔离 PG/文件目录进行。SQLite 运行时路径最终关闭，仅保留导入器。
3. Web：注册登录、匿名、验证/密码、会话管理、升级认领、注销、多用户并行及账户切换本地缓存清理。
4. Electron：安全 Cookie/Session 容器、OAuth/邮箱验证/重置 deep link、冷启动与已运行实例回调、多个账户切换、退出清 Cookie/cache；Renderer 不接触 auth secret/DB。
5. CI：后端 SQLite 单机回归、PG schema/并发/故障注入、Gateway 认证与限流、Web 用户旅程、Electron 打包与 deep-link smoke、安全依赖和迁移检查；按需进行 20 用户/100 任务基准并记录容量边界。
6. 运维：备份和恢复、连接池/Worker/队列监控、失败/认证告警、用量统计、生命周期审计、迁移发布回滚手册、健康检查和灾难恢复演练。

### 阶段三验收门（未执行）

工具支持显式多 owner map、相同源快照续跑和内容清单；但尚未覆盖所有历史 schema、外置文件应用路径改造、迁移批次/恢复令牌、独立签署的全量 FK/owner 对账报告。执行前必须完成隔离 PG、文件目录、恢复演练与逐表关系核对。

### 最终 Definition of Done

阶段一、二、三的验收门均需有当前分支的可复核证据；真实 PG、Web 浏览器、Electron 安装包、迁移恢复与压力证据分别记录。功能代码完成、mock、SQLite、历史报告均不能替代相应验收。合并/推送另需用户明确授权，本开发目标不包含 commit/push。
