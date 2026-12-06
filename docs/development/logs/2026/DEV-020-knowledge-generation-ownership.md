# DEV-020：知识提案与生成任务的归属校验

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §5.1「知识提案、Generation/Processing Job 纳入归属矩阵」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 3。
  本轮补齐 DEV-019 列出的最后两组业务路由。
- 验收目标：跨主体访问知识图谱/结构/提案/变更、生成任务（创建/列表/单任务/重试/取消）一律 404；
  本人正常。
- 修改等级：L2（路由守卫 + 归属解析；不改生成/知识业务逻辑与 schema）。
- 分支与起始 SHA：`feat/auth-database` @ `996f368`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/core/ownership.py` 新增 `owned_knowledge_proposal()`（按课程归属）。
- `knowledge.py`（5 条）：
  - 课程维度：知识图、结构、提案列表、变更列表 → `owned_course`；
  - 提案维度：`POST /knowledge-proposals/{id}/review` → `owned_knowledge_proposal`。
- `generation.py`（5 条）：创建/列表/单任务/重试/取消全部先 `owned_notebook`。
  列表端点原先只判断“Notebook 存在且未删除”，现在同时校验归属。
- 未改动：生成任务状态机、Worker、知识图谱构建、数据库结构与迁移。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed（修了 1 处 F401） | — |
| 架构边界 | `pytest tests/test_backend_architecture_boundaries.py` | 12 passed | — |
| 定向测试 | `pytest tests/test_knowledge_generation_ownership.py -q` | **4 passed** | — |
| 后端全量回归 | `pytest -q` | **817 passed, 4 skipped**，exit 0，200.38s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **B 的知识图/提案** | Gateway(8106)+Backend(8028) | **`404` / `404`** | 认证库 SQLite |
| **B 的提案审核** | 同上 | **`404`** | — |
| **B 的生成任务列表** | 同上 | **`404`** | — |
| **B 的生成任务创建** | 合法 payload（非空 `asset_ids`） | **`404` `resource not found`** | — |
| A 自己的知识图 / 生成任务 | 同上 | `200` / `200` | — |

**过程记录**：首次用 `{"asset_ids": []}` 测试创建任务得到 `422`——请求体校验先于守卫执行。
换成非空 `asset_ids` 后才真正走到归属校验并返回 `404`。这类“校验顺序”陷阱会成为
后续测试的固定检查点：**构造合法请求体，才能证明拒绝来自授权而不是参数校验**。

## 结果与交接

- 已完成：知识提案与生成任务的归属校验；真实栈证据；全量回归。
- 遗留问题/风险：
  1. **后台 Worker 仍无 owner**：任务由谁创建不影响执行隔离；
     解析/生成/森林 Worker 会跨主体处理数据（第三阶段“异步边界”未做）。
  2. 检索内部候选仍未按 owner 过滤。
  3. 全局森林视图与培养方案导入仍是 403（功能缺口）。
  4. 生成任务的资源级隔离（`asset_ids` 是否属于本人）尚未校验——
     目前只校验 Notebook，未校验请求体里的资产列表。
- 下一步：生成任务的 `asset_ids` 归属校验（与 DEV-017 的 `require_owned_resource_ids` 同类），
  或转向第三阶段的异步边界（Worker 归属）。
- PR：无
- 提交状态：已提交（本地）
