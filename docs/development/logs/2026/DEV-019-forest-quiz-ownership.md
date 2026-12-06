# DEV-019：森林与 Quiz 的归属校验

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §5.1「Quiz/Attempt/Feedback、森林导入与跨课程关系纳入归属矩阵」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 3/4。
- 验收目标：Quiz、复习产物、森林课程视图、关系、任务在多用户模式下的跨主体访问被拒；
  无法归属的全局实体（培养方案导入、无课程任务、全局森林视图）默认拒绝。
- 修改等级：L2（路由守卫 + 归属解析；不改森林/Quiz 业务逻辑与 schema）。
- 分支与起始 SHA：`feat/auth-database` @ `1fb1258`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/core/ownership.py` 新增：
  - `owned_quiz()` / `owned_quiz_item()` / `owned_review_artifact()`：按课程归属；
  - `owned_notebook_relation()`：**关系两端 Notebook 都必须属于主体**；
  - `owned_forest_job()`：按挂载课程；无课程的导入类任务 → 403；
  - `deny_unattributable()`：无法归属实体的统一拒绝入口。
- `quiz.py`（8 条）：课程列表/错题/复习产物/单卷/作答/题目状态/产物状态全部接入。
  `GET /review-artifacts?ids=...` 采用**过滤**而非整体拒绝：只保留本人可访问的产物。
- `forest.py`（8 条）：课程树/画像/关系建议按课程校验；关系创建校验两端、
  刷新/删除校验关系两端；**全局森林视图、全局搜索、全局关系列表在多用户模式下 403**
  （尚未实现按 owner 过滤，选择失败关闭而不是泄露全量图）。
- `forest_imports.py`（12 条）：培养方案导入（无归属字段）多用户模式 403；
  课程维度的 suggest/rank/latest-job 按课程校验（rank 的 `target_course_id` 也校验）；
  任务按 `course_id` 归属，无课程任务 403。
- 未改动：森林/Quiz 业务逻辑、Worker、数据库结构与迁移。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 架构边界 | `pytest tests/test_backend_architecture_boundaries.py` | 通过（**首次失败**，见下） | — |
| 定向测试 | `pytest tests/test_forest_quiz_ownership.py -q` | **7 passed** | — |
| 后端全量回归 | `pytest -q` | **813 passed, 4 skipped**，exit 0，225.84s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **B 的 Quiz 列表/单卷** | Gateway(8105)+Backend(8027) | **`404` / `404`** | 认证库 SQLite |
| **全局森林视图** | `/forest`、`/forest/search`、`/forest/relations` | **全部 `403`** | 多用户模式下功能暂不可用 |
| **培养方案导入** | `/forest/curriculum-imports` | **`403`** | 同上 |
| **B 的森林树 / A 自己的树** | 同上 | **`404` / `200`** | — |

**过程记录**：第一次全量回归失败于架构边界测试
`test_forest_and_knowledge_business_routes_delegate_queries_and_transactions`——
我在 `forest_imports.py` 的路由层直接调用了 `db.get(ForestJob, ...)`。
已把任务归属判定下沉到 `app.core.ownership.owned_forest_job()`，路由只调用归属函数。

## 结果与交接

- 已完成：Quiz/复习产物/森林课程视图/关系/任务/导入的归属校验；无法归属实体的失败关闭；
  真实栈跨主体证据；全量回归。
- 遗留问题/风险：
  1. **全局森林视图在多用户模式下不可用（403）**：需要按 owner 过滤的实现，
     否则桌面端森林页面对登录用户不可用。这是产品可见的功能缺口，不是安全问题。
  2. **CurriculumImport 没有归属字段**：培养方案导入目前对登录用户完全不可用；
     需要加 `owner_id`（新迁移）或限定为管理员功能。
  3. 知识提案（`knowledge`）与生成任务（`generation`）仍未接入归属校验。
  4. 后台 Worker（解析/生成/森林任务）仍无 owner 概念：任务由谁创建不影响执行隔离。
- 下一步：`knowledge` 与 `generation` 的归属守卫，或为森林全局视图实现 owner 过滤。
- PR：无
- 提交状态：已提交（本地）
