# DEV-003：DATABASE_URL 与方言引擎参数分离

## 任务与基线

- 日期：2026-12-06
- 需求/背景：用户系统第一阶段 `3.1` 第 4 条（PG engine、环境校验）与
  [ADR-0019](../../../architecture-decisions/ADR-0019-postgresql-migration-baseline.md)（Proposed）决定 3 的方言改写。
- 验收目标：业务库 DSN 可由 `DATABASE_URL` 指定；SQLite 专属连接参数与 PRAGMA 只在 sqlite 方言生效；
  **默认行为与改造前完全一致**。
- 修改等级：L3（数据库核心结构方向），但本次改动**向后兼容且可回滚**：
  未设置 `DATABASE_URL` 时引擎参数、PRAGMA、迁移与测试路径均不变。
- 分支与起始 SHA：`feat/auth-database` @ `e8a6222`
- ADR：[ADR-0019](../../../architecture-decisions/ADR-0019-postgresql-migration-baseline.md)（Proposed，未审查）

## 方案与实现

- `apps/backend/app/core/config.py`：`Settings.database_url` 优先读 `DATABASE_URL`，缺省回退
  本地 `data/notebook.sqlite3`；新增 `Settings.is_sqlite` 作为方言分支判据。
- `apps/backend/app/db/database.py`：新增 `_engine_kwargs()`。sqlite → `connect_args`
  （`check_same_thread`/`timeout`）；PostgreSQL → `pool_pre_ping`/`pool_size`/`max_overflow`/`pool_recycle`。
  PRAGMA 监听器改用 `settings.is_sqlite` 判据（原为字符串前缀判断，行为等价）。
- `.env.example`：新增 `DATABASE_URL` 示例与隔离要求（禁止复用 ShenZhi 角色/库、测试用 `notebuddy_test`）。
- 数据库/迁移：**无 schema 变更，无新迁移**。
- API/schema/前端类型变化：无。
- 正文、来源、派生索引及兼容影响：无。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码、计数 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff（改动文件） | `python -m ruff check app/core/config.py app/db/database.py`（`.venv-document`） | All checks passed，exit 0 | 仅改动文件 |
| 默认 DSN 未变 | `settings.is_sqlite` / `settings.database_url` | `True` / `sqlite:///.../notebook.sqlite3` | — |
| 方言参数分支 | 导入后设 `DATABASE_URL=postgresql+psycopg://...` 再调 `_engine_kwargs()` | sqlite → `['connect_args']`；PG → `['max_overflow','pool_pre_ping','pool_recycle','pool_size']` | **未真正建连**（psycopg 未安装） |
| 应用可导入 | `from app.main import app` | `ok 144` 路径 | — |
| 健康检查 | `python -m pytest tests/test_health.py -q` | `1 passed`，exit 0 | — |
| 后端全量回归 | `python -m pytest -q`（apps/backend） | **750 passed, 4 skipped**，exit 0，241.32s | 全程 SQLite；未覆盖 PG 行为 |

未运行：真实 PostgreSQL 连接与迁移（缺驱动与测试库凭据）、Web/Desktop 构建与测试（未改相关代码）。

## 结果与交接

- 已完成：DSN 入口、方言参数分离、环境变量文档、全量回归。
- 遗留问题/风险：
  1. **psycopg 未安装**，`DATABASE_URL` 指向 PG 时 `create_engine` 会因缺驱动失败；
     安装须改动 `pyproject.toml`/锁文件，待授权。
  2. 本机 PostgreSQL 16 在 5432 运行，但**无 `notebuddy_test` 库与凭据**；
     ADR 要求测试前硬性断言数据库身份，未取得凭据前不做连接尝试。
  3. `app/db/migrate.py` 仍在启动时自动迁移（ADR-0019 决定 4 要求改为只校验版本），
     因 `scripts/dev.ps1` 依赖该行为自助建库，改动需同步脚本，留待下一批。
- 下一步：`migrations/env.py` 方言泛化（去 PRAGMA、支持 offline）；取得凭据后建 PG baseline。
- 最终分支与 SHA：`feat/auth-database` @ `f5f3ffa`（本记录随后提交）
- PR：无
- 提交状态：已提交（本地）
