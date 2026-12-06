# DEV-018：资料与解析结果的归属校验（含资产正例）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §4.2「Material/Asset 等私有根对象建立 owner；上传、存储键、下载以 owner 隔离」；
  [ADR-0021](../../../architecture-decisions/ADR-0021-ownership-isolation.md) 决定 2/3。
  同时补上 DEV-015 记录的“资产下载缺正例”缺口。
- 验收目标：跨主体访问课程资料、资料页、覆盖度、任务、解析结果、资产字节、上传批次一律 404；
  本人正常；**本人能真正取到自己资产的字节**。
- 修改等级：L2（仅路由守卫；不改上传/解析/存储逻辑，不改 schema）。
- 分支与起始 SHA：`feat/auth-database` @ `56a2528`
- ADR：ADR-0021（Proposed）

## 方案与实现

- `material_routes/materials.py`（13 条）：`_guard_course` / `_guard_notebook` /
  `_guard_material` 分别覆盖列表、删除预览、删除、恢复、页、页证据、覆盖度、
  最新任务、课程/资料 web-sources、Notebook 文件、课程 Notebook 文件。
- `material_routes/uploads.py`（6 条）：Notebook 资产上传、上传批次完成/查询/列表、
  课程资料上传（若带 `notebook_id` 则额外校验该 Notebook）、Notebook 文件上传。
- `material_routes/documents.py`（8 条）：`_guard_asset()` 复用 `asset_visible_to()`
  的链接推导；路径带 `notebook_id` 时先校验 Notebook。覆盖解析结果、解析运行、
  DocumentIR、单次运行、页证据、页渲染、图块、覆盖度。
- 未改动：`asset_uploads.py`、`document_reads.py`、存储键与去重逻辑、
  数据库结构与迁移。资料的 owner **不新增列**，由 `notebook_id`/`course_id` 推导。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check`（改动文件） | All checks passed | — |
| 定向测试 | `pytest tests/test_material_ownership.py -q` | **5 passed** | — |
| 后端全量回归 | `pytest -q` | **806 passed, 4 skipped**，exit 0，248.66s | 全程 SQLite |
| 基线 | `phase1_baseline.py --check` | 171 操作 / 61 表，无漂移 | 静态 |
| **本人资产字节（正例）** | TestClient，真实写入 `originals/` | **`200`**，内容以 `%PDF` 开头 | 该正例补齐 DEV-015 缺口 |
| **跨主体资料列表** | Gateway(8104)+Backend(8026) | **`404`** | 认证库 SQLite |
| **跨主体资料页** | 同上 | **`404`** | — |
| **跨主体资产 DocumentIR** | 同上 | **`404`** | — |
| **跨主体资产字节** | 同上 | **`404`** | — |
| **跨主体 Notebook 文件列表** | 同上 | **`404`** | — |
| 本人课程资料列表 | 同上 | `200` | — |

端到端准备：通过 ORM 在同一 `NOTEBOOK_DATA_DIR` 写入 B 的课程/Notebook/资产/资料，
并把真实字节写入 `originals/`；随后用 A 的会话逐个访问。

## 结果与交接

- 已完成：资料、解析结果、资产字节、上传批次的归属校验；资产正例；
  真实栈跨主体证据；全量回归。
- 遗留问题/风险：
  1. **资产上传后的正例未在端到端验证**：端到端只验证了“拒绝”，
     正例仅在 TestClient 中覆盖（真实文件写入磁盘）。
  2. **页渲染/图块的缓存文件仍全局**：同一资产可由不同主体访问时缓存路径相同，
     隔离依赖归属校验而非存储分区。
  3. 检索内部候选仍未按 owner 过滤（延续 DEV-017 的遗留项）。
  4. `scope=global` 会话、森林、Quiz、生成任务、后台 Worker 仍无 owner。
- 下一步：`forest`（关系/课程图）与 `quiz` 的归属校验，或 Worker 任务归属（异步边界）。
- PR：无
- 提交状态：已提交（本地）
