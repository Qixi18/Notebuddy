# ADR-0019：PostgreSQL 迁移基线与方言改写

状态：**Proposed**。本 ADR **修订** [ADR-0012](ADR-0012-postgresql-cloud-database.md) 的两条决定，
其余结论继续有效。技术审查前不实施、不标 Accepted。

## 问题

ADR-0012 决定：“在 PostgreSQL 上由当前 `Base.metadata` 建出 baseline schema，`alembic stamp head`，
此后新迁移只面向 PG 编写。” 这条与用户系统开发规划 §7 的硬性要求直接冲突：

> 不改写已发布 SQLite revisions，不用 `create_all()+stamp` 冒充正式 PG migration；
> PG baseline 必须是可复审 SQL/Alembic revision，并有 schema diff 与真实约束测试。

此外 ADR-0012 写作时的统计已经过期，直接引用会低估工作量。

## 现状证据（`feat/auth-database` @ `b562980`）

由 [第一阶段审计脚本](../../scripts/qa/phase1_baseline.py) 生成，
明细见 [tables-matrix](../../docs/development/phase1/tables-matrix.md) 与
[migration-dag](../../docs/development/phase1/migration-dag.md)：

- **60 张表**（58 个 ORM 映射类 + 2 个 Core `Table`：`note_source_refs`、`knowledge_node_source_refs`）。
- **113 个 FK 列引用**（按 `ForeignKey` 对象计，复合外键贡献多个）：
  `CASCADE=83`、`SET NULL=25`、`RESTRICT=4`、`NO ACTION=1`。
- **36 个 Alembic revision**、**1 个 head**（`a0f9e62cc183`）、**1 个根**、**4 个 merge**。
- **4 个 revision** 含 SQLite 专有构造（`sqlite_where`/`PRAGMA`/`sqlite_master`）；
  **11 个**使用 `batch_alter_table`。`models.py` 6 处 `sqlite_where`，迁移文件中 7 处。
- **5 个文件 6 处** SQLite 方言 UPSERT（`from sqlalchemy.dialects.sqlite import insert`）。
- **2 个模块**直接 `import sqlite3`：`app/db/checkpoint.py`、`app/services/backup.py`。
- `migrations/env.py` 不使用 `sqlalchemy.url`，而是导入应用 engine（即硬编码 SQLite），
  执行未受控的 `PRAGMA foreign_keys`/`foreign_key_check`，并显式拒绝 offline 模式。
- `pyproject.toml` 无 PostgreSQL 驱动（无 `psycopg`/`asyncpg`）。
- 服务启动即迁移：`app/main.py:16` 的 lifespan 调用 `migrate_database()`。

**与 ADR-0012 的偏差**（说明其数字不可直接沿用）：表 54 → 实际 60；revision 35 → 实际 36；
它引用的唯一索引名 `uq_notebook_relation_owner` 全库 **0** 命中；
“4 个模块直连 sqlite3” 实际为 **2** 个。

## 决定

1. **撤销 ADR-0012 §决定3**。PG baseline 改为**手写、可复审的 Alembic revision**（生成的 SQL
   必须可读、可审查），禁止 `create_all()` + `stamp head`。schema diff 与约束断言是验收的一部分。
2. **迁移线分叉**。已发布的 36 个 SQLite revision **冻结不改写**；PG 使用独立版本线
   （`version_locations` 指向 `migrations_pg/`，或在同一目录用 branch label 隔离），
   PG 线从 baseline 起算，不重放历史。
3. **方言改写范围**：
   - `sqlite_where` → `postgresql_where`；布尔谓词 `= 1` → `is true`；
   - 6 处 SQLite UPSERT → `postgresql.insert`；
   - `migrations/env.py` 去 PRAGMA、支持 offline、从 `sqlalchemy.url` 解析目标库；
   - `app/db/database.py` 的 SQLite `connect_args`/PRAGMA 收敛到“仅 URL 为 sqlite 时生效”。
4. **服务启动只校验版本**：`app/db/migrate.py` 改为 compare-only（缺表/落后则拒绝启动），
   迁移由独立命令执行，不在 API/Worker 启动时自动 upgrade。
5. **时间语义沿用 ADR-0012**：`timestamp without time zone` + naive UTC 写入，
   不混用 `timestamptz`，避免 8 小时偏移。
6. **双驱动边界收紧**：SQLite 仅用于**旧库离线导入**与只读恢复材料；开发期可双跑，
   但 CI 必须有真 PG 作业，且以 PG 为准。
7. **认证表与业务表分线管理**：Better Auth 表由 Gateway 迁移线管理，业务表由 backend 迁移线管理；
   同库分 schema 还是独立库，由第一阶段 Spike 实测后定（若 Better Auth adapter 无法可靠定位 schema，
   则用独立库并记录）。

## 修订关系

- **修订** ADR-0012 §决定3（`create_all()+stamp`）与“CI 必须双跑、保留本地 SQLite”表述；
- **保留** ADR-0012 的：`DATABASE_URL` 配置、psycopg 同步驱动、JSON 列不转 JSONB、
  独立 `notebuddy_test` 库、禁止复用 ShenZhi 角色/库、备份与检查点抽象方向；
- 本 ADR 不改变 ADR-0012 的 `Proposed` 状态，但实施时以本 ADR 为准。

## 验证与回滚

- 空库 `alembic upgrade head` 成功；再次 upgrade 幂等；`downgrade base` 可回退。
- **schema diff**：迁移结果与 ORM metadata 无差异（逐表、逐约束、逐索引）。
- 断言 partial unique index 在 PG 上**确实生成** `WHERE` 谓词（这是 `sqlite_where` 迁移最容易
  静默失败的点：谓词丢失会让“只允许一条”变成全表唯一）。
- 断言 FK `ondelete` 行为：CASCADE 83 / SET NULL 25 / RESTRICT 4 / NO ACTION 1 逐类抽测。
- 回滚：保留 SQLite 快照与 `.notebuddy.zip`；应用侧切换 `DATABASE_URL` 即回本地库；
  PG 侧回滚依赖 `pg_dump` 备份，**不承诺**降级回 SQLite 不丢新数据。

## 风险

- 60 张表的手写 baseline 容易与 ORM 漂移 → schema diff 测试是必需项，不是可选项。
- 4 个 merge revision 使“从合并点分叉”复杂；从根重建 baseline 更可控，但必须逐表核对。
- 方言差异：大小写/排序规则、时间精度、`ON CONFLICT` 语义、`VARCHAR(n)` 在 PG 上被强制。
- “边写业务边换库”最危险；本 ADR 要求换库先行，owner 改造在后，分两次提交与验收。

## 待裁决参数

PostgreSQL 主版本与托管方式；schema 分离 vs 独立库；迁移是否需要 SQL 审阅记录；
CI 的 PG 服务如何提供（本机服务 / 容器）。
