# DEV-011：主体落库（user_principals）与 GET /api/v1/identity

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §4.1「Gateway 在首次业务请求前通过可信接口幂等初始化 `user_principals`」、
  §4.2「当前主体安全 DTO」；[ADR-0020](../../../architecture-decisions/ADR-0020-gateway-auth-boundary.md)。
- 验收目标：经 Gateway 校验的主体在 Backend 幂等落库；只读接口返回安全 DTO；
  匿名与正式主体可区分；无主体 401；升级/回滚可走真实迁移。
- 修改等级：L3（新增表与迁移）。已按 `feat/auth-database` 分支实施；ADR-0020 为 Proposed。
- 分支与起始 SHA：`feat/auth-database` @ `8a8382a`
- ADR：ADR-0020（Proposed）；迁移线遵循 ADR-0019（**仅新增 revision，不改写已发布迁移**）

## 方案与实现

- `app/db/identity_models.py`（新增）：`UserPrincipal`（`id` 不透明字符串、`kind`、
  `status`、`display_name`、`created_at`、`last_seen_at`）；
  CHECK 约束 `kind IN ('user','anonymous')`、`status IN ('active','frozen','retired')`；
  索引 `ix_user_principals_status`。
- `migrations/versions/c9e21f4a7b30_user_principals.py`（新增）：
  `down_revision = "a0f9e62cc183"`（原 head），新增表与索引；**未改写任何既有 revision**。
- `app/services/principal_registry.py`（新增）：`ensure_principal()` 幂等登记；
  并发首次登记依赖主键冲突回退（`IntegrityError` → 重新读取），不产生重复行。
- `app/api/v1/identity.py`（新增）：`GET /api/v1/identity` 返回
  `{id, kind, status, display_name}`，不暴露认证库字段或内部签名细节。
- `app/api/v1/routes.py`：注册第 17 个路由组（`identity`）。
- `app/db/models.py`：导入 `identity_models` 以注册表到 metadata。
- `apps/gateway/src/main.ts`：代理失败增加服务端日志（不回显细节给客户端）。
- `tests/test_alembic_migration_drill.py`：`HEAD_REVISION` 更新为新 head（测试常量，
  非迁移改写）。
- `tests/test_identity_api.py`（新增）：6 条用例。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（全部改动文件） | All checks passed（修了 1 处 import 排序） | — |
| 迁移演练 + 身份测试 | `pytest tests/test_alembic_migration_drill.py tests/test_identity_api.py -q` | **8 passed**，exit 0 | 仅 SQLite |
| 后端全量回归 | `pytest -q` | **770 passed, 4 skipped**，exit 0，248.92s | 全程 SQLite；无 PG |
| 基线重算 | `phase1_baseline.py` / `--check` | 171 操作、61 表、59 ORM 类；无漂移 | 静态判定 |
| **匿名主体** | Gateway(8097) → Backend(8020)，匿名会话 `GET /api/v1/identity` | `200 {"id":"An1o…","kind":"anonymous","status":"active"}`；重复调用返回同一 id（幂等） | 认证库为 SQLite |
| **注册后主体** | 匿名态 `/sign-up/email` 后同接口 | `200 {"id":"vwE6…","kind":"user","status":"active"}` | — |
| **落库结果** | 直接查 `notebook.sqlite3` | `user_principals` 两行：anonymous + user，均 `active`；`alembic_version = c9e21f4a7b30` | — |
| 无会话 | `GET /api/v1/identity`（无 Cookie） | `401` | — |

过程记录：首次端到端曾返回 `503 backend unavailable`，原因是**后端尚未完成启动**
（uvicorn lifespan 内执行迁移）而网关已就绪的启动竞态，不是代理逻辑缺陷；
随后顺序验证通过。代理错误此前被静默吞掉，本轮补充了服务端日志。

## 结果与交接

- 已完成：主体表与迁移、幂等登记、只读身份接口、路由注册、真迁移演练、
  端到端匿名/正式主体落库证据、全量回归。
- 遗留问题/风险：
  1. **主体尚未与业务数据关联**：`courses` 等表仍无 owner 列；下一步才是 owner 归属。
  2. **认领未实现**：注册后匿名主体仍是 `active`，数据未迁移（按计划后续状态机处理）。
  3. **迁移线仍是 SQLite**：PG baseline 未落地（缺 `psycopg` 与 `notebuddy_test` 凭据）。
  4. `GET /api/v1/identity` 在未开启强制模式且直连时返回 401，属预期。
- 下一步：课程/未绑定 Notebook 的 owner 列与查询隔离（第二阶段最小纵切），
  或先补 `docs/backend-data-contract.md` 的主体契约说明。
- PR：无
- 提交状态：已提交（本地）
