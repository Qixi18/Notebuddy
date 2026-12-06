# DEV-014：正文与历史的归属校验（核心资产）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §4.2「正文保存继续调用 `notes/store.py` 并保持 CAS」、
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 3；
  关闭 DEV-013 记录的“正文路由未校验”缺口。
- 验收目标：跨主体读、写、看历史、恢复正文一律 404；本人操作与 CAS/409 语义不受影响。
- 修改等级：L2（仅路由守卫；不改正文契约、不改 schema、不改迁移）。
- 分支与起始 SHA：`feat/auth-database` @ `0dc3088`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `app/api/v1/notebook_routes/documents.py`（6 条路由）：新增 `_guard()`
  - 未绑定正文：只校验 Notebook 归属；
  - 课程内正文、章节投影：先校验课程归属，再校验 Notebook 归属；
  - 覆盖：读正文、写正文（三种形态）、块来源、章节。
- `app/api/v1/notebook_routes/revisions.py`（6 条路由）：同样的 `_guard()`，
  覆盖历史列表、单版本读取、恢复（未绑定与课程内各一组）。
- 归属判定复用 `app.core.ownership`（DEV-013 建立），路由内不出现 `db.*` 调用，
  符合架构边界测试。
- 未改动：`notes/store.py` 写入路径、revision/CAS、快照保留策略、DocumentIR。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 定向测试 | `pytest tests/test_document_ownership.py -q` | **5 passed** | — |
| 后端全量回归 | `pytest -q` | **786 passed, 4 skipped**，exit 0，254.34s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **A 读正文** | Gateway(8100)+Backend(8022)，会话 A | `200`，返回 `revision=0` | 认证库 SQLite |
| **B 读 A 的正文** | 会话 B | **`404`** | — |
| **B 写 A 的正文** | 会话 B，合法 payload | **`404`** | — |
| **A 写自己的正文** | 会话 A | **`200`** | — |
| CAS 语义 | 单测：正确 revision → 200；过期 revision → **409** | 通过 | — |

**过程记录**：首次单测失败是我把 URL 写成了 `/notebooks/unbound/{id}/revisions`，
而真实路由是 `/notebooks/{id}/revisions`——返回的是 Starlette 的 `{"detail":"Not Found"}`，
不是权限拒绝。已修正测试并保留“本人 200 / 他人 404”双向断言，避免把路由不存在误判为隔离生效。

## 结果与交接

- 已完成：正文读、写、块来源、章节、历史列表/单版本/恢复的归属校验；
  真实栈 A/B 证据；全量回归。
- 遗留问题/风险：
  1. **Material / Asset / 附件下载仍未校验**：`GET /notebook-attachments/{attachment_id}`
     没有范围检查；6 个文件字节端点中多数仍未接入 owner。
  2. **AI/SSE 与会话**（`conversations`、`agent`）仍按 id 直取；
     证据与提示词可能跨主体泄露，属第三阶段重点。
  3. 森林、Quiz、生成任务、后台 Worker 仍无 owner。
  4. 唯一约束与文件存储仍是单租户语义。
- 下一步：把 owner 校验扩展到 `resources.py`（封面/附件/资产字节）与
  `material_routes` 的上传/下载；随后处理会话与 SSE。
- PR：无
- 提交状态：已提交（本地）
