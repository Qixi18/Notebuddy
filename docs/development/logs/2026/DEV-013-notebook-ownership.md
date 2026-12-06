# DEV-013：Notebook 归属隔离（未绑定 + 课程内 + 回收站 + 批量）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §4.2「Notebook 改绑/解绑不改变 owner；关联两端同 owner」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 1–4。
- 验收目标：未绑定 Notebook 与课程内 Notebook 都按主体隔离；跨主体读/改/删/批量操作 404 或无效果；
  未启用身份时行为不变。
- 修改等级：L3（延续 ADR-0021；本轮无新 schema，`notebooks.owner_id` 已在上一轮加入）。
- 分支与起始 SHA：`feat/auth-database` @ `bf71e5b`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/core/ownership.py`（新增）：统一归属判定
  - `current_owner_id()`：从 contextvar 取主体；
  - `owned_course()` / `owned_notebook()`：不存在与越权**同样返回 404**；
  - `notebook_owner_id()`：Notebook 自身 `owner_id` 优先，缺失时继承课程 owner。
- `app/services/notebook_ownership.py`（新增）：列表过滤与批量 id 收窄的查询实现
  （架构边界测试禁止路由直接访问数据库）。
- `app/api/v1/notebook_routes/lifecycle.py`：22 条路由全部接入
  - 列表（未绑定 / 回收站 / 课程内）按主体过滤；
  - 单个资源（读/改名/删除/恢复/彻底删除/绑定/解绑/移动）先校验归属；
  - 绑定与移动同时校验**目标课程**归属；
  - `bulk-manage` 先把目标 id 收窄为本人可见，再交给服务层（不报错、不越权）。
- `app/services/notebook_lifecycle.py`：`create_unbound_notebook`、
  `create_course_notebook` 增加 `owner_id` 参数并写入。
- `app/api/v1/courses.py`：改为复用 `app.core.ownership`，删除本地重复实现。
- `tests/test_notebook_ownership.py`（新增 6 条）。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed（修了 1 处 import 排序） | — |
| 架构边界 | `pytest tests/test_backend_architecture_boundaries.py` | 通过（**第一次失败**，见下） | — |
| 定向测试 | `pytest test_notebook_ownership.py test_course_ownership.py` | 23 passed | — |
| 后端全量回归 | `pytest -q` | **781 passed, 4 skipped**，exit 0，242.15s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表 / 38 revision，无漂移 | 静态 |
| **A 建未绑定 Notebook** | Gateway(8099)+Backend(8021)，会话 A | `201` | 认证库 SQLite |
| **A/B 列表** | 同上 | A 有、**B 为 `[]`** | — |
| **B 越权** | `GET` / `PATCH` / `DELETE` | 全部 **404** | — |
| **A 本人** | `GET` | `200` | — |
| 重构后复验 | 重启后端再测 | `A_get=200 / B_get=404 / B_list=[]` | — |

**过程记录**：第一次全量回归失败于架构边界测试
`test_business_route_queries_are_delegated_to_services` —— 我在路由里直接调用了
`db.get()` 过滤批量目标。已把过滤逻辑下沉到 `app/services/notebook_ownership.py`，
路由只调用服务。这条规则值得记住：**路由文件不得出现 `db.<query/get/commit>`**。

## 结果与交接

- 已完成：Notebook 全生命周期（22 条路由）归属校验、创建写 owner、批量操作收窄、
  统一归属模块、真实栈 A/B 证据、全量回归。
- 遗留问题/风险：
  1. **正文读写路由未校验**：`notebook_routes/documents.py`、`revisions.py`、
     `suggestions.py`、`relations.py`、`reading_position.py` 仍可直接按 id 访问他人 Notebook。
     这是下一步最高优先级（正文是核心资产）。
  2. **Material / Asset / 附件下载**未校验；`GET /notebook-attachments/{id}` 仍无范围检查。
  3. **唯一约束仍全局**（如 `uq_notebooks_course_slot`），跨用户同课程 id 不冲突但语义待定。
  4. 后台任务与文件存储仍无 owner。
- 下一步：`notebook_routes/documents.py` 与 `revisions.py` 的 owner 校验 + 正文 CAS 回归，
  以及 `resources.py` 的文件字节端点。
- PR：无
- 提交状态：已提交（本地）
