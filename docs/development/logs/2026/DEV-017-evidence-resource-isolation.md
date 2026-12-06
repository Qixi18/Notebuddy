# DEV-017：请求体资源 id 的归属校验（证据不跨主体）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §5.1「检索在候选生成前过滤 owner，外部模型收到的 prompt 和文件仅能来自该 owner」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 2。
  关闭 DEV-016 记录的“只守入口、未守请求体资源”缺口。
- 验收目标：即使会话/课程归属本人，请求体携带的 `material_id`、
  `notebook_context.notebook_id` 若属于他人，仍拒绝（404）；自有资源不受影响。
- 修改等级：L2（路由级资源校验 + 归属解析；不改检索算法与数据契约）。
- 分支与起始 SHA：`feat/auth-database` @ `475ce88`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/core/ownership.py`：
  - `material_owner_id()`：资料归属优先取所属 Notebook，其次旧版课程；
  - `owned_material()`：不存在与越权同样 404；
  - `require_owned_resource_ids()`：一次校验请求体里的 `material_id` 与 `notebook_id`，
    单机模式（owner 为 None）直接放行。
- 接入点：
  - `conversations.py::send_message`：会话守卫之后，校验 `payload.material_id`
    与 `notebook_context.notebook_id`；
  - `agent.py::send_agent_message`：**建流之前**同样校验（SSE 一旦开始就无法改状态码）；
  - `assistant.py::_scope`：课程归属 + `material_id` 归属（原有“资料属于该课程”检查保留）。
- 未改动：检索候选构建、提示词组装、会话/证据模型、`send_conversation_message` 用例。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 定向测试 | `pytest tests/test_evidence_isolation.py -q` | **4 passed** | — |
| 后端全量回归 | `pytest -q` | **801 passed, 4 skipped**，exit 0，251.57s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **A 携带 B 的资料 id** | Gateway(8103)+Backend(8025)，A 的会话 | **`404`** | 认证库 SQLite |
| **A 携带 B 资料走 SSE** | 同上 | **`404`**（建流前） | — |
| **A 携带 B 的 notebook_context** | 同上 | **`404`** | — |
| **A 不携带外部资源** | 同上 | `201`（正常落库） | 使用离线抽取器，未调真实模型 |

端到端准备方式：通过 ORM 在同一 `NOTEBOOK_DATA_DIR` 中直接写入 B 的课程/Notebook/资产/资料，
再用 A 的会话引用该资料 id；数据库为 WAL，写入在服务运行期间完成。

## 结果与交接

- 已完成：请求体资源 id 的归属校验（普通消息、SSE、课程答疑三条入口）；真实栈证据。
- 遗留问题/风险：
  1. **检索内部候选仍未按 owner 过滤**：本轮只保证“入口传入的资源属于本人”。
     若检索会跨课程/跨 Notebook 自行扩展候选（例如全库检索、森林关系、知识提案），
     仍需在候选生成处加 owner 谓词。
  2. `reading_context` 中的 material/page 未单独校验（与 `material_id` 同源时可覆盖）。
  3. Material 上传/下载、解析结果端点（`notebook_id` 可选）仍未接入 owner。
  4. `scope=global` 会话仍无归属模型。
- 下一步：检索层的 owner 谓词（`retrieval/`、`assistant_execution` 的候选构建），
  或 Material 上传/下载端点。
- PR：无
- 提交状态：已提交（本地）
