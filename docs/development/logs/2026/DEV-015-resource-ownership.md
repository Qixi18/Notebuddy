# DEV-015：文件类端点归属（封面、附件、资产字节）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §4.2「文件上传、存储键、下载和去重以 owner 隔离」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 2；
  关闭 DEV-014 记录的“文件字节端点未校验”缺口。
- 验收目标：封面、附件上传/下载、资产字节在跨主体时 404；本人正常；
  无法归属的资产一律拒绝。
- 修改等级：L2（仅路由守卫 + 归属解析服务；不改存储布局、不改 schema）。
- 分支与起始 SHA：`feat/auth-database` @ `f7d05df`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/services/resource_ownership.py`（新增）：文件类资源的归属推导
  - `attachment_notebook_id()`：附件 → Notebook；
  - `asset_owner_ids()`：资产 → `NotebookAsset` 链接 → Notebook（自身或课程 owner），
    或 → `Material` → `Course`；两条路径的 owner 取并集；
  - `asset_visible_to()`：主体为 None（单机）放行；多用户模式下必须命中，**无法归属即拒绝**。
- `app/api/v1/notebook_routes/resources.py`（8 条路由，其中资产内容两条共用一个处理函数）：
  - `_guard_notebook()`：课程（若有）+ Notebook 双重校验；
  - `_guard_asset()`：资产归属校验；路径带 `notebook_id` 时先校验 Notebook；
  - 覆盖：封面上传/读取/删除、课程内附件上传、未绑定附件上传、
    `GET /notebook-attachments/{attachment_id}`、`GET /assets/{asset_id}/content`、
    `GET /notebooks/{notebook_id}/assets/{asset_id}/content`。
- 未改动：`notes/attachments.py` 的存储布局与去重、`notebook_resources` 服务逻辑、
  数据库结构与迁移。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 定向测试 | `pytest tests/test_resource_ownership.py -q` | **6 passed** | — |
| 后端全量回归 | `pytest -q` | **792 passed, 4 skipped**，exit 0，241.50s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **A 上传附件** | Gateway(8101)+Backend(8023)，会话 A | `201`，76 字节 PNG | 认证库 SQLite |
| **A 下载附件** | 会话 A | `200`，`Content-Type: image/png` | — |
| **B 下载 A 的附件** | 会话 B | **`404`** | — |
| **B 上传到 A 的 Notebook** | 会话 B | **`404`** | — |
| **B 读 A 的封面** | 会话 B | **`404`** | — |
| 资产守卫 | 不存在的资产 + 多用户模式 | `404`（不泄露存在性）；单机模式放行 | 未用真实资产做正例 |

## 结果与交接

- 已完成：封面、附件、资产字节的归属校验；资产双路径归属推导；真实栈 A/B 证据；全量回归。
- 遗留问题/风险：
  1. **资产正例未覆盖**：测试与端到端都没有“本人可下载自己上传的资产”这条路径，
     因为资产需要经资料上传/解析产生。下一批应补一条真实资产的正例。
  2. **分页/页渲染图**（`document/pages/{n}/render`、`figures/{token}`）仍未校验。
  3. **Material 上传/下载**、`documents.py` 中的解析结果端点（大量 `notebook_id` 可选）仍未接入。
  4. 会话/SSE、森林、Quiz、后台 Worker 仍无 owner。
- 下一步：`material_routes` 的上传与文件类端点（含可选 `notebook_id` 的降级路径），
  或先处理 AI 会话与 SSE（泄露面更敏感）。
- PR：无
- 提交状态：已提交（本地）
