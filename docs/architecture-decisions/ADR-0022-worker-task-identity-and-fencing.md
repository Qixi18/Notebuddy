# ADR-0022：异步任务身份上下文与提交栅栏

状态：**Proposed**（待技术把关者审查）。基线：`feat/auth-database`，提交 `6c9cf5166669d733bf0091cf4474f684eb47a663`。
依赖 [ADR-0019](ADR-0019-postgresql-migration-baseline.md) 的 PostgreSQL 迁移线、
[ADR-0020](ADR-0020-gateway-auth-boundary.md) 的可信主体及
[ADR-0021](ADR-0021-ownership-isolation.md) 的资源 owner 规则。

## 背景和当前证据

Backend 已为 `courses`、`notebooks` 增加 owner 检查，并由 Gateway 签名主体进入请求上下文。
但持久任务表尚无创建者/主体版本字段：

| 队列 | 当前记录 | 当前身份锚点 |
| --- | --- | --- |
| 资料处理 | `ProcessingJob` → `Material` | 运行时从资料、课程或 Notebook 反查 |
| 图片/Asset 解析 | `AssetProcessingJob` → `NotebookAsset`、`Notebook` | 行有 `notebook_id`，无可信 owner 快照 |
| 正文生成 | `NotebookGenerationJob` → `Notebook` | 运行时从 Notebook 反查 |
| 森林工作 | `ForestJob` → `Course` 或 `CurriculumImport` | 课程关系任务可反查；培养方案导入常无课程 owner |

`workers/runner.py` 串行调度这些队列并使用本机文件锁；各 worker 仍主要用任务状态和 `attempt_count` 校验进度，
没有统一不可变 `TaskExecutionContext`。这不足以证明冻结/认领/注销期间的旧任务不能继续调用模型或提交结果。
`UserPrincipal` 当前也没有单调递增的生命周期版本。

## 目标与非目标

- 每个新任务在创建时绑定由可信请求主体导出的 owner 和主体生命周期版本；不从请求体接受 owner。
- claim、外部调用前和结果提交前复核任务、主体、资源归属及版本；旧主体版本的结果不得写入。
- 保留现有四类队列、每 Notebook 串行写、来源快照、幂等、正文 revision/CAS、取消和检查点语义。
- 账户认领/注销账本与系统级任务的专用授权由 AUTH-015/016 另行定义；不能用普通用户任务上下文绕过冻结。
- 本 ADR 不宣称多进程/多主机 Worker。多 Worker 的数据库 lease、fencing token 与恢复语义由 AUTH-011 实施并实测；通过前部署限制为单个受控 Worker。

## 方案选择

1. **每次从父资源动态推导 owner。** 不增加任务字段，但对象改绑后无法证明任务由哪个主体创建；孤立导入任务仍无 owner；任务审计和注销屏障缺少稳定身份。拒绝。
2. **任务持久化 owner/version，执行时构造不可变上下文。** 每条任务在入队时冻结可信 owner 与生命周期版本；worker 仍通过现有业务根检查资源。迁移与改动覆盖四个队列，但与现有表和 Worker 匹配。**推荐。**
3. **新建统一 `user_tasks` 信封并迁移所有队列。** 可获得统一 lease/调度面，但会重写队列关系、回滚路径和大量测试，扩大当前功能风险；暂不采用。

## 决定（提案）

### 持久字段与创建

- `user_principals` 新增 `status_version`：正整数、初始为 1；每次冻结、恢复或退役等生命周期状态迁移时在同一事务递增。普通 `ensure_principal` 不得重置或降低版本。
- 在 `processing_jobs`、`asset_processing_jobs`、`notebook_generation_jobs`、`forest_jobs` 保存 `owner_id` 与 `principal_version`。`curriculum_imports` 保存 owner，以便森林导入任务锚定该私有输入。
- 字段对历史行保持 nullable；新身份请求创建任务时必须同时写入二者。无主体的本地单机模式可保留 NULL。多用户模式不可新建无 owner 任务。
- `TaskExecutionContext` 为不可变值，至少包括 `task_type, task_id, owner_id, principal_version, attempt, resource_snapshot`；AUTH-011 加入并负责验证 `lease_token, fencing_token, lease_until`。`resource_snapshot` 只包含受服务端验证的资源标识/版本，不保存认证秘密或正文副本。
- Notebook 子状态（如 generation input、upload batch）沿用已验证任务/根 owner，不建立第二个可冲突 owner 来源。

### claim、执行及提交

- claim 仅领取 owner/version 齐全、主体 `active` 且当前版本相等、任务资源仍有效且资源 root owner 相等的任务；PG 以事务行锁/`SKIP LOCKED` 或经过并发测试的条件更新实现。SQLite 保持单 Worker 测试与本机运行支持。
- legacy 未归属的历史任务不进入共享模式 Worker；不自动猜测归属、不自动重写 owner、不删除文件。由后续导入/隔离流程处理。
- worker 从受权任务行创建上下文，不能读取 HTTP `ContextVar` 或任务 payload 中的 owner。每次模型/解析外部调用前、每次 heartbeat/检查点以及最终写入事务前验证主体 active、版本一致、任务 attempt/状态有效及资源 owner 一致。
- 状态变化导致版本不符时停止后续外部调用，拒绝旧结果提交并以稳定错误码记录；费用/供应商已发生的调用照现有审计及对账规则处理。
- AUTH-011 完成前保持现有单 Worker 运行锁；不得把当前 SQLite 原子更新或本机文件锁表述为跨实例 lease/fencing。

## 迁移、兼容和回滚

- 冻结既有 SQLite Alembic revision，新建迁移；保留当前 PostgreSQL `0001_pg_baseline`，以新 revision 增加字段、约束和索引。
- 新增字段先可空，给现有主体版本设置 1；旧任务保持 NULL 并在共享模式不被领取。只允许在隔离测试库做任务迁移、owner 一致性和恢复验证。
- 回滚只撤销新增 revision；必须先停止新任务写入并核对新增字段/状态，不能用回填猜值、`stamp head` 或删除任务来回滚。

## 验收

- 四主体验证任务不能跨 owner 入队、领取、读取文件/检索候选、调用模型、heartbeat 或提交结果。
- owner 或主体版本在 claim 后变化时，旧任务在下一检查点停止且最终写入被拒；包括外部调用返回后、CAS 前的竞争窗口。
- 未归属旧任务在本地单机可按兼容策略继续；共享模式不执行且可被运维识别，原任务/文件不被静默删除。
- 事务回滚、并发 claim、attempt 重试、Notebook 串行写和 revision/CAS 现有回归通过。
- SQLite 自动回归通过；真实 PostgreSQL 空库迁移、PG claim 并发、版本变更与恢复单独验收。PG 未实测时只能标 `IMPLEMENTED`，不能标 `VERIFIED`。

## 实施切片

1. 主体 `status_version`、不可变上下文工厂及单元/数据库测试。
2. 四类任务和培养方案 owner/version 字段、双迁移线及所有任务创建入口。
3. claim 与 worker 检查点/外部调用/最终提交复核；无归属遗留任务隔离与运维诊断。
4. 先保持单 Worker 安全；再按 AUTH-011 实现 PG lease、fencing、恢复和并发证明。
5. 更新 AUTH-010/011、路由/任务/文件矩阵与验收记录，完成全量回归。

## 影响

- Backend 核心表、SQLite 与 PostgreSQL 迁移、身份注册、四类队列创建服务、runner/worker、任务测试和数据/API 契约。
- 不改变 Gateway 身份签名格式，不引入第二个密码系统，不改变 Notebook 正文、DocumentIR、文件 storage key 或对外业务 API。
- 主要风险是历史待处理任务无法安全自动归属，以及某个 Worker 检查点遗漏造成冻结后旧结果仍可提交；必须通过任务/调用点矩阵和失败注入测试控制。
