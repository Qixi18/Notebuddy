# DEV-012：课程 owner 列与查询隔离（第二阶段最小纵切）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §4.2「Course、Notebook 等私有根对象建立 owner；路由与服务查询、写入都带可信 owner」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md)（本轮新增，Proposed）。
- 验收目标：课程按主体隔离——A/B 两主体列表互不可见；跨主体 ID 猜测返回 404；
  未启用身份时保持单机旧行为。
- 修改等级：L3（新增列与迁移）。已先提交 Proposed ADR。
- 分支与起始 SHA：`feat/auth-database` @ `6b0c924`
- ADR：ADR-0021（Proposed）、ADR-0020（Proposed）

## 方案与实现

- `docs/architecture-decisions/ADR-0021-ownership-isolation.md`（新增）：归属矩阵、
  “根对象带 owner / 子对象继承 / 跨主体 404 / legacy 数据不可见 / 唯一约束按 owner 重定范围”等 7 条决定。
- `migrations/versions/d5b8a1c3f720_owner_columns.py`（新增）：`courses.owner_id`、
  `notebooks.owner_id`（可空）+ 两个索引；`down_revision = c9e21f4a7b30`。**未改写既有 revision**。
- `app/db/models.py`：`Course.owner_id`、`Notebook.owner_id`。
- `app/services/course_management.py`：`create_course(..., owner_id=None)`。
- `app/api/v1/courses.py`：
  - `_owner_id()` 从当前主体取 id；无主体返回 None（单机模式不过滤）；
  - `_owned_course()` 统一校验归属，跨主体与不存在同样返回 **404**；
  - 创建写入 owner；列表与回收站按 owner 过滤；visit/overview/预览/改名/删除/恢复/彻底删除逐项加守卫。
- `app/core/identity.py`：主体改为 **contextvar** 传递（`_CURRENT_PRINCIPAL`），
  路由函数签名维持原样。
- `tests/test_course_ownership.py`（新增 5 条）：创建写 owner、列表隔离、跨主体 404
  （overview/预览/改名/删除/恢复）、本人可操作、未启用身份保持旧行为。
- `tests/test_alembic_migration_drill.py`：`HEAD_REVISION` 更新为 `d5b8a1c3f720`（测试常量）。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 定向测试 | `pytest tests/test_course_home_defaults.py tests/test_course_ownership.py tests/test_identity_api.py -q` | **14 passed** | — |
| 迁移演练 | `pytest tests/test_alembic_migration_drill.py` | 通过（含新 head 升级/逐级回滚） | 仅 SQLite |
| 后端全量回归 | `pytest -q` | **775 passed, 4 skipped**，exit 0，233.98s | 全程 SQLite |
| 基线重算 | `phase1_baseline.py` / `--check` | 171 操作、61 表、38 revision、单 head；无漂移 | 静态判定 |
| **A 建课程** | Gateway(8098) + Backend(8020)，会话 A | `201`，课程 id `574198fc…` | 认证库 SQLite |
| **A/B 列表隔离** | 同一真实栈 | A 看到自己的课程；**B 返回 `[]`** | — |
| **B 越权** | `GET …/overview`、`DELETE`、`PATCH` | 全部 **404**（`course not found`，不泄露存在性） | — |
| **A 本人** | `PATCH`、`GET …/overview` | `200`，改名生效 | — |

**过程记录（重要）**：最初把 `Request` 加进路由函数签名，导致
`tests/test_course_home_defaults.py` 3 条直接调用 `create_course(payload, session)` 的用例失败
（`Session` 没有 `.state`）。改为 contextvar 传递主体后，路由签名恢复原样，全量回归通过。
这说明：**该仓库的测试会直接调用路由函数**，任何签名变更都要先跑全量。

## 结果与交接

- 已完成：ADR-0021、owner 列与迁移、课程创建/列表/读改写删的归属校验、A/B 真实栈隔离证据。
- 遗留问题/风险：
  1. **只接入了课程**。Notebook（含未绑定）、Material、Asset、会话、森林、Quiz 等仍无 owner 校验；
     171 个操作中只有课程相关 8 个受保护。
  2. **`notebooks.owner_id` 已加列但未使用**：未绑定 Notebook 仍全局可见，下一步必须补上。
  3. **legacy 数据（owner IS NULL）在多用户模式下不可见**，导入流程完成前会“消失”。
  4. **唯一约束仍按单租户语义**（如 `uq_notebooks_default`、`uq_knowledge_nodes_course_name`）。
  5. 后台任务、文件存储、检索与森林仍是全局资源。
- 下一步：未绑定 Notebook 与 Notebook 生命周期（列表/删除/回收站）的 owner 校验，
  然后才是 Material/Asset/文件下载。
- PR：无
- 提交状态：已提交（本地）
