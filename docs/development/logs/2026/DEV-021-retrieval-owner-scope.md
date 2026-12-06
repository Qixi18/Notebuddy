# DEV-021：检索候选按 owner 裁剪 + 生成任务资产校验

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §5.1「检索在候选生成前过滤 owner，外部模型收到的 prompt 和文件仅能来自该 owner」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 2。
  关闭 DEV-017/020 记录的“检索内部候选未过滤”“生成任务 asset_ids 未校验”两项。
- 验收目标：`retrieve(course_id=None)` 在主体存在时不跨主体召回；
  生成任务的 `asset_ids` 必须属于本人。
- 修改等级：L2（检索查询补 owner 谓词 + 服务层资源校验；不改索引结构与数据契约）。
- 分支与起始 SHA：`feat/auth-database` @ `7386a66`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/retrieval/service.py`：
  - 新增 `_owner_id()`（读 contextvar 主体，Worker/单机为 None）；
  - `_retrieve_documents()` 与 `_retrieve_notebooks()` 在主体存在时追加
    `outerjoin(Course).where(or_(Course.owner_id == owner, Notebook.owner_id == owner))`；
  - **关键点**：原实现的 `if course_id:` 意味着 `course_id=None`（global 范围）时**不加任何课程条件**，
    即扫全库。本次修复后，主体存在时必然收敛到本人课程或本人未绑定 Notebook。
- `app/services/resource_ownership.py`：新增 `require_visible_assets()`，逐个校验资产归属。
  使用 `ResourceNotFoundError`（框架无关）而不是 `HTTPException`，遵守服务层边界。
- `app/api/v1/generation.py`：创建生成任务前校验 `payload.asset_ids`。
- `tests/test_retrieval_owner_scope.py`（新增 2 条）：global 范围跨主体不召回；无主体时行为不变。
- `tests/test_knowledge_generation_ownership.py`：新增 1 条“生成任务拒绝他人资产”。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 架构边界 | `pytest tests/test_backend_architecture_boundaries.py` | 通过（**首次失败**，见下） | — |
| 定向测试 | `pytest tests/test_retrieval_owner_scope.py tests/test_knowledge_generation_ownership.py -q` | **7 passed** | — |
| 后端全量回归 | `pytest -q` | **820 passed, 4 skipped**，exit 0，140.78s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **检索跨主体** | TestClient + contextvar，`course_id=None` | A 查 A 的 token 命中；A 查 B 的 token **零命中** | 走真实检索服务与真实库 |
| 单机模式 | 无主体 | 仍可跨课程召回（行为不变） | — |
| **生成任务用他人资产** | Gateway(8107)+Backend(8029) | **`404` `resource not found`** | 认证库 SQLite |

**过程记录**：第一次全量回归失败于
`test_services_never_import_fastapi_or_http_exceptions`——我在
`app/services/resource_ownership.py` 里抛了 `HTTPException`。改为
`ResourceNotFoundError`（由 HTTP 边界统一映射）。这说明服务层边界是**被自动化检查强制**的，
不靠自觉。

## 结果与交接

- 已完成：检索候选 owner 裁剪（documents 与 notebooks 两条路径）、生成任务资产校验、
  真实栈证据、全量回归。
- 遗留问题/风险：
  1. **Worker 无主体上下文**：后台生成/解析不经过 HTTP，`_owner_id()` 为 None，
     因此检索在 Worker 内等于“不裁剪”。当前 Worker 的单租户假设仍需在第三阶段改造。
  2. 其他检索入口（森林关系证据、评估脚本）未逐一核对是否走同一查询函数。
  3. 嵌入/重排（`embedding.py`、`rerank.py`）不涉及数据库候选，未改。
  4. 全局森林视图与培养方案导入仍是 403（功能缺口）。
- 下一步：Worker 归属（异步边界），这是第三阶段唯一还没动的大块。
- PR：无
- 提交状态：已提交（本地）
