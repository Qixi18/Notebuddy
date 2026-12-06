# DEV-004：迁移方言边界与 Web 相对基址

## 任务与基线

- 日期：2026-12-06
- 需求/背景：[ADR-0019](../../../architecture-decisions/ADR-0019-postgresql-migration-baseline.md) 决定 3/4
  （`env.py` 方言泛化、启动只校验版本）；[ADR-0018](../../../architecture-decisions/ADR-0018-desktop-origin-packaging.md)
  决定 2（Web 构建相对基址）。
- 验收目标：迁移环境按方言分支且 SQLite 行为不变；启动可切换为“只校验不迁移”；
  Web 产物资源为相对路径。
- 修改等级：L3（迁移相关），但保持 **SQLite 默认行为完全不变**，新增能力由环境变量显式开启。
- 分支与起始 SHA：`feat/auth-database` @ `401ef7c`
- ADR：ADR-0018 / ADR-0019（均为 Proposed，未审查）

## 方案与实现

- `apps/backend/migrations/env.py`：
  - 在线迁移按 `engine.dialect.name` 分支：SQLite 保留“关外键 → 迁移 → `foreign_key_check`
    → 开外键”；PostgreSQL 不执行任何 PRAGMA。
  - 离线模式改为支持的方言才放行；SQLite 显式拒绝并说明原因（batch 重建表需要真连接）。
- `apps/backend/app/db/migrate.py`：
  - 新增 `auto_migrate_enabled()`（`NOTEBOOK_AUTO_MIGRATE`，默认 `true` 保持既有开发行为）；
  - 新增 `check_database_version()`：只比对 head，不迁移；
  - 非 SQLite DSN 时**失败关闭**，避免在 PG baseline 落地前对服务端库执行 SQLite 语义操作。
- `apps/web/vite.config.ts`：新增 `base: './'`，使产物资源为相对路径。
- `.env.example`：新增 `NOTEBOOK_AUTO_MIGRATE` 说明。
- 数据库/迁移：无 schema 变更、无新 revision。
- API/schema/前端类型：无。
- 正文、来源、派生索引：无影响。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码、计数 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check migrations/env.py app/db/migrate.py app/db/database.py app/core/config.py` | All checks passed，exit 0 | — |
| 离线 SQLite 失败关闭 | `command.upgrade(Config('alembic.ini'),'head',sql=True)` | 抛 `RuntimeError: Offline migrations are not supported ...` | 属预期拒绝，不是通过 |
| 迁移演练 | `pytest tests/test_alembic_migration_drill.py -q` | `2 passed`，exit 0 | 仅 SQLite |
| 自动迁移关闭（空库） | `NOTEBOOK_AUTO_MIGRATE=0` + 空 `NOTEBOOK_DATA_DIR` | 拒绝启动：`current=None, head='a0f9e62cc183'` | — |
| 自动迁移开启（引导） | 同目录 `NOTEBOOK_AUTO_MIGRATE=1` | 返回 pre-migration checkpoint 路径 | — |
| 自动迁移关闭（已对齐） | 同一库改 `NOTEBOOK_AUTO_MIGRATE=0` | `check_database_version()` → `a0f9e62cc183`；`migrate()` → `None` | — |
| 后端全量回归 | `pytest -q`（apps/backend） | **750 passed, 4 skipped**，exit 0，223.10s | 全程 SQLite |
| Web 构建 | `npm run build`（apps/web） | 成功，exit 0，9.82s；`dist/index.html` 资源为 `./assets/...` | — |
| Web 测试 | `npm test`（apps/web） | **91 文件 / 526 测试通过**，exit 0，23.10s | 未做浏览器人工验收 |
| 基线重算 | `phase1_baseline.py` + `--check` | `desktop_failures: 6/7`（原 7/7），无漂移 | 静态判定 |

未运行：真实 PostgreSQL 迁移（无驱动与测试库凭据）、Electron 打包（无 electron-builder）。

## 结果与交接

- 已完成：迁移方言分支、启动版本校验开关、Web 相对基址；两项均通过全量回归。
- 遗留问题/风险：
  1. **PG 迁移线仍不存在**：`migrate.py` 对非 SQLite DSN 抛错是**临时的失败关闭**，
     PG baseline 落地后必须替换为真实迁移路径，否则服务端无法启动。
  2. SQLite 离线迁移被拒绝是有意的；PG 离线模式尚未实测（缺驱动/迁移线）。
  3. `base: './'` 改变了产物内资源引用，部署到子路径时更安全，但**尚未在浏览器中人工验收**。
- 下一步：桌面协议层与打包配置（ADR-0018），或取得凭据后建 PG baseline。
- 最终分支与 SHA：`feat/auth-database` @ 本提交
- PR：无
- 提交状态：已提交（本地）
