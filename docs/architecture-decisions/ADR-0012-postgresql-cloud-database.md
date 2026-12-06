# ADR-0012：从本地 SQLite 迁移到 PostgreSQL，支撑云端多用户部署

状态：Proposed。产品目标已明确为部署到云端服务器、服务多用户，因此数据库选型从"本地单机"转为"服务端多实例"。本 ADR 只裁决**数据库引擎与迁移路径**；用户/租户隔离、文件存储、部署拓扑另立 ADR。技术审查前保持 Proposed。

## 问题

当前 NoteBuddy 是本地优先桌面形态：Electron 外壳 + 仅绑定 `127.0.0.1` 的 FastAPI，数据在用户本机的 `data/notebook.sqlite3`。这个形态下 SQLite 是正确选择，但目标形态是云端多用户服务，SQLite 在三处硬性失效：

1. **写并发**：SQLite 同一时刻只有一个写者。现在是 1 个 API 进程 + 1 个 worker 进程（`scripts/dev.ps1` 启动 `app.workers.runner`），已靠 WAL + `busy_timeout=30s` 压住，`app/db/database.py` 的注释明确记录了多次 `database is locked`。云端必然横向扩到多 uvicorn worker / 多 API 实例 / 多 worker 实例，跨进程写锁排队会变成吞吐天花板。
2. **多实例共享存储**：SQLite 文件不能安全地放在多个实例共享的路径上，也无法做行级隔离、在线备份与 PITR。
3. **运维能力**：没有在线备份、连接池、主从/PITR、按用户审计与限额所需的数据库能力。

决定：**云端部署使用 PostgreSQL 作为唯一权威库；SQLite 保留为本地开发与离线场景，两者不混用、不互相同步。**

## 现状证据

以下为本次实测的耦合点，构成迁移工作量的边界：

- 数据库地址硬编码，无 `DATABASE_URL`：`app/core/config.py:64` 由 `data_dir` 拼出 `sqlite:///.../notebook.sqlite3`。
- 引擎参数与 PRAGMA 绑定 SQLite：`app/db/database.py:20-46`（`check_same_thread`、`timeout`；`foreign_keys`、`busy_timeout`、`journal_mode=WAL`、`synchronous=NORMAL`）。
- 迁移环境不可用于 PG：`migrations/env.py` 全程 `PRAGMA foreign_keys` / `foreign_key_check`，并显式拒绝 offline 模式。
- 部分索引使用 `sqlite_where`：`app/db/models.py` 6 处，历史迁移 3 处（`a06cd2d44ded`、`b3f1c7d92a10`、`c8f4a2d91b70`、`e61a9b3c4d82`），条件写成 `= 1`。
- 方言专用 upsert 5 处：`forest/service.py`、`forest/suppressions.py`、`forest/notebook_relations.py`、`document_processing/checkpoints.py`、`services/processing_budget.py`，均 `from sqlalchemy.dialects.sqlite import insert`。
- **直接用 `sqlite3` 模块的模块 4 个**：`services/backup.py`、`db/checkpoint.py`、`services/restore.py`、`db/migrate.py`，依赖 `sqlite_master`、`PRAGMA integrity_check`、在线快照 API；`.notebuddy.zip` 包内固定存放 `notebook.sqlite3`。
- 表结构 54 张表，`user_id`/`owner_id`/`tenant_id` 全部缺失；现有唯一索引（如 `uq_notebooks_default`、`uq_notebook_relation_owner`）均按单用户全局语义设计。
- 迁移版本 35 个，全部按 SQLite 方言编写；37 个测试文件依赖 `sqlite:///`、`:memory:`、`sqlite3.connect` 或 `sqlite_master` 断言。
- 依赖 `uv.lock` 仅含 `aiosqlite`，无 PostgreSQL 驱动。
- 可移植的部分（利好）：worker 抢占是乐观锁 `UPDATE ... WHERE status='pending'` + `rowcount == 1` 校验（`workers/runner.py:111`、`workers/notebook_generation_worker.py:61`），不依赖 SQLite 特性；时间已统一 `datetime.now(UTC)`；JSON 字段按 TEXT 存储。

## 决定

1. **驱动与部署**：使用 `psycopg`（同步，匹配现有同步 SQLAlchemy Session 模型），PostgreSQL 16+。起步单实例 + 应用侧连接池；连接池规模、是否引入 PgBouncer 在部署 ADR 中定。
2. **配置**：`Settings` 增加 `database_url`，优先读 `DATABASE_URL` 环境变量；缺省时才回退到本地 SQLite 路径。所有 SQLite 专属 `connect_args`/PRAGMA 收敛到"仅 URL 为 sqlite 时生效"的分支。
3. **迁移策略：不重放历史**。在 PostgreSQL 上由当前 `Base.metadata` 建出 baseline schema，`alembic stamp head`，此后新迁移只面向 PG 编写。SQLite 侧的现有 35 个版本冻结，不再改动。理由：历史迁移大量使用 batch 重建与 `sqlite_where`，逐个在 PG 上重放既不必要也不可靠。
4. **方言改写范围**：`sqlite_where` → `postgresql_where`，布尔条件 `= 1` → `is true`；5 处 sqlite `insert` 换成 `postgresql.insert`；`migrations/env.py` 改为通用实现（PG 下默认启用外键，不执行 PRAGMA）。
5. **备份/检查点抽象**：把 `backup`/`checkpoint`/`restore`/`migrate` 中的 sqlite3 直连逻辑抽成 storage backend 接口：`sqlite_snapshot`（现有行为）与 `pg_dump`/`pg_restore`（云端）。`.notebuddy.zip` 增加 `db_format` 版本字段，旧包仍可被 SQLite 后端读取。
6. **JSON 列**：本次**不**改用 JSONB，保持 TEXT 存储与现有读写路径一致；JSONB 与查询下推另议，避免把类型迁移和引擎迁移混在一次变更里。
7. **明确不在本 ADR 范围**：用户/租户归属列与查询隔离（另立 ADR）、文件存储从本地盘迁到对象存储（另立 ADR）、多实例部署拓扑与反向代理（部署 ADR）、配额与计费。

## 本机环境事实（实测）

- 本机已装 PostgreSQL 16.15：`D:\postgresql`，数据目录 `D:\postgresql\data`，Windows 服务 `postgresql-x64-16`，启动类型 Automatic、当前 Running，端口 5432，`max_connections=100`、`shared_buffers=128MB`、`timezone=Asia/Shanghai`、`lc_*` 为中文区域设置。
- `listen_addresses='*'`，但 `pg_hba.conf` 只放行 `127.0.0.1/32` 与 `::1/128`（`scram-sha-256`），且没有 5432 的防火墙入站规则，因此当前外部来源无法连接。
- **该实例不是 NoteBuddy 专属**：`D:\工作台\深知-shenzhi` 使用其中的 `shenzhi_chat`、`shenzhi_agent` 等库，角色为 `shenzhi`；另有 Docker 实例占用 55432 供其试验环境使用。
- 该实例有 3 个业务库（约 38 MB、8 MB、8.5 MB）。2026-12-01 22:16 日志显示以非超级用户执行 `CREATE DATABASE shenzhi_agent` 因"创建数据库权限不足"失败；22:19 有一次 `postgres` 密码认证失败。
- 时区语义：模型中的 `Mapped[datetime]` 目前映射为**无时区** `timestamp`，应用写入 `datetime.now(UTC)` 的 naive 值。迁移后应保持 `timestamp without time zone` + UTC 写入，**不要**混用 `timestamptz`，否则会引入 8 小时偏移风险。
- 结论：NoteBuddy 必须使用**独立的角色与库**（如 `notebuddy` 与 `notebuddy_test`），复用 `shenzhi` 角色或库会导致两个项目互相污染，且测试误连会破坏真实业务数据。建库需超级用户执行或先授予 `CREATEDB`。

## 依赖与边界

依赖方向不变：Router → Service → Infrastructure(DB)。`DocumentIR`、正文 revision/CAS、软删除、任务状态机语义保持不变，本次只换底层引擎。API 契约除 `/config/status` 暴露的数据库信息（`app/api/v1/config.py:183`、`core/settings_store.py:175`）外不变——该字段应改为返回引擎类型而非绝对路径，避免云端泄露部署细节。

## 迁移与兼容

- 数据迁移单向：SQLite → PostgreSQL，用脚本按表顺序导出/导入，写入前做行数与关键外键校验；不做自动同步。
- 回滚：保留迁移前的 SQLite 快照与 `.notebuddy.zip`；回滚应用代码并切换 `DATABASE_URL` 即可恢复本地库。云端 PG 侧回滚依赖 `pg_dump` 备份，不承诺"降级回 SQLite 不丢新数据"。
- 兼容期：双驱动同时存在（云端 PG、本地开发 SQLite），**CI 必须双跑**，否则会积累只在单侧成立的方言差异。

## 验证与回滚

- 新库建库 + 迁移演练：改造 `tests/test_alembic_migration_drill.py`，在 PG 上验证空库建表、stamp、再升级、失败回滚。
- 既有回归：37 个依赖 SQLite 的测试文件分批改为 PG（容器化）或保留双跑；`conftest.py` 的隔离目录约定不变。
- 并发验证：多 runner 同时抢占同一 `ProcessingJob`/`NotebookGenerationJob`，断言只有一方 `rowcount == 1`；并发写同一 Notebook 正文仍受 revision/CAS 保护。
- 备份恢复往返：PG 导出 → 恢复到临时库 → 行数与关键约束一致；SQLite 侧旧包仍可预览与恢复。
- 不得使用真实用户库或真实课件做迁移验证；真实用户数据搬迁另行执行并留检查点。

## 风险

- **语义差异**：大小写/排序规则、时间精度、隐式类型转换、`ON CONFLICT` 行为在两侧不完全一致，需要双跑 CI 兜住。
- **迁移期最危险的动作是"边写业务边换库"**：用户/租户改造会让 54 张表同时变形。因此本 ADR 要求换库先行、租户改造在后，且分两次提交与验收。
- **备份体系是隐藏大头**：四个模块直连 sqlite3，换库后备份、检查点、恢复、导入包全部要重做，容易被低估。
- **云端还有数据库之外的缺口**：本地盘文件存储、单进程 worker、`127.0.0.1` 绑定、无认证——这些不解决，PG 换完也上不了云。
