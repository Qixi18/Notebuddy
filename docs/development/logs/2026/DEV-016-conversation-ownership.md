# DEV-016：AI 会话与 SSE 的归属校验

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §3.1 第 1 条要求会话/证据/SSE 纳入归属矩阵；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 3。
  会话内容包含提问、回答与资料证据，是当前泄露面最敏感的一类。
- 验收目标：跨主体列会话、读消息、发问、SSE、改名、删除一律 404；本人正常。
- 修改等级：L2（仅路由守卫 + 归属解析；不改会话/证据数据契约）。
- 分支与起始 SHA：`feat/auth-database` @ `bfa0ae9`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/core/ownership.py`：新增
  - `conversation_owner_id()`：课程会话继承课程 owner；Notebook 会话继承 Notebook owner；
    `scope=global`/旧 `note` 会话无挂载 → 无法归属；
  - `owned_conversation()`：不存在与越权同样 404。
- `app/api/v1/conversations.py`（9 条路由）：
  - 课程维度：创建、列表、搜索先校验课程归属；
  - Notebook 维度：创建、列表先校验 Notebook 归属；
  - 会话维度：读消息、发问、改名、删除先校验会话归属。
- `app/api/v1/agent.py`（SSE）：**在建流之前**校验会话归属，
  避免先建立 200 流再泄露错误细节。
- 未改动：会话/消息/证据模型、检索与提示词组装、`send_conversation_message` 用例。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 定向测试 | `pytest tests/test_conversation_ownership.py -q` | **5 passed** | — |
| 后端全量回归 | `pytest -q` | **797 passed, 4 skipped**，exit 0，249.79s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **A/B 列会话** | Gateway(8102)+Backend(8024) | A `200` / **B `404`** | 认证库 SQLite |
| **A/B 读消息** | 同上 | A `200` / **B `404`** | — |
| **B 发问** | `POST /messages` | **`404`** | 未调用真实模型 |
| **B SSE** | `POST /agent-messages` | **`404`**（建流前拒绝） | 未验证真实流内容 |
| **B 改名 / 删除** | 同上 | **`404` / `404`** | — |
| A 复读 | 同上 | `200` | — |

## 结果与交接

- 已完成：会话全链路（课程/Notebook/会话三个维度）与 SSE 的归属校验；真实栈 A/B 证据。
- 遗留问题/风险：
  1. **`scope=global` 会话在多用户模式下不可见**（无课程/Notebook 挂载）。
     需要产品决策：禁止创建 global 会话，或为其增加显式 owner 列。
  2. **检索候选未在生成前过滤 owner**：本轮只守住了入口，`retrieval`、
     `assistant_execution` 内部的候选集合仍可能跨主体（规划 §5.1 明确要求生成前过滤）。
  3. Material 上传/下载、解析结果端点（`notebook_id` 可选）仍未接入。
  4. 森林、Quiz、生成任务、后台 Worker 仍无 owner。
- 下一步：`material_routes`（上传、资料列表、解析结果）的 owner 校验，
  或先处理检索候选的 owner 过滤（与 SS E/答疑质量直接相关）。
- PR：无
- 提交状态：已提交（本地）
