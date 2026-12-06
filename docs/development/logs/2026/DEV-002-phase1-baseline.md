# DEV-002：用户系统第一阶段实证基线（三张矩阵与两份清单）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：《用户系统四阶段完整开发规划 v1.0》第一阶段 3.1 第 1 条；
  《强调和纠正》第 1、4 条：**先交付实证产物，不要先大面积加 `user_id` 列**，
  数量统计须附生成命令与清单。
- 验收目标：用可复现脚本产出路由/表/文件三张矩阵，单列可选范围参数与裸媒体 URL，
  并给出迁移 DAG 与桌面可运行性的可复现证据；全部数字可由命令重算。
- 修改等级：**L1**（新增只读审计脚本与文档；不改数据库结构、迁移、API、正文/CAS、
  DocumentIR、Worker）。由本记录驱动的后续改造为 L3，须另立 Proposed ADR。
- 分支与起始 SHA：`feat/auth-database` @ `fb577b8d0abaec2d29dd70e22328c47bfb823445`；
  开始前 `git status --short` 为空。
- 任务协调人：待填写
- 共同开发者：待填写
- 交叉审查者：待填写（本任务未安排独立评审）
- 技术把关者（L2/L3）：项目维护者（用户）
- ADR：无（本任务不改架构）。PG 迁移、认证边界、桌面 transport 三项仍须 Proposed ADR。

## 方案与实现

- 新增 `scripts/qa/phase1_baseline.py`（只读审计工具，单文件，`--check` 支持漂移检查）。
  按协作指南放在 `scripts/qa/`；docstring 说明用途、输入、输出、副作用、调用方、验证方式。
- 新增 `docs/development/phase1/`：`routes-matrix.md`、`tables-matrix.md`、
  `files-matrix.md`、`unscoped-and-media.md`、`migration-dag.md`、
  `desktop-runnability.md`、`manifest.json`、`README.md`。
- 更新 `docs/development/README.md` 文件职责，纳入本基线。
- 前端文件/模块：无
- 后端路由/Service/领域模块：无（仅导入用于枚举）
- 数据库/迁移：**无**
- API/schema/前端类型变化：**无**
- 正文、来源、派生索引及兼容影响：**无**
- 生成命令：

  ```powershell
  apps\backend\.venv-document\Scripts\python.exe scripts\qa\phase1_baseline.py
  apps\backend\.venv-document\Scripts\python.exe scripts\qa\phase1_baseline.py --check
  ```

## 关键发现（均由脚本重算，非人工目测）

1. **FastAPI 0.142 不再摊平子路由。** `include_router` 包成 `_IncludedRouter`，
   直接遍历 `app.routes` 只能看到 **1 / 170** 个业务操作。脚本递归
   `include_context.included_router` 重建前缀链，并以 `app.openapi()` 交叉校验（差额 0）。
   任何沿用旧枚举方式的盘点都会严重低估接口面。
2. **接口面**：170 个操作 / 144 条路径 / 16 个顶层路由组 + 根 `/`。
   其中路径内无 `course_id`/`notebook_id` 的 **74** 个（含根；除根为 73），
   无任何资源键的 **31** 个，含可选范围参数的 **11** 个；
   SSE **1**、文件字节 **6**、multipart **9**。
3. **数据面**：**60** 张表（58 个 ORM 类 + 2 个 Core `Table`），**113** 个 FK 列引用。
   **4** 张表无 FK 路径可达 `courses`（`asset_migration_issues`、`file_processing_budgets`、
   `processing_steps`、`provider_usage_reservations`），**14** 张表存在多条等长归属路径。
   `sqlite_where` + 布尔 `server_default` 风险项 **14** 个。
4. **迁移面**：**36** 个 revision、**1** 个 head（`a0f9e62cc183`）、**4** 个 merge、
   **4** 个含 SQLite 专有构造、**11** 个使用 `batch_alter_table`。
   另有 **1** 个孤儿字节码 `c6f0b4a2e913_cloud_ownership.cpython-314.pyc`（无 `.py` 源码），
   证明「加 owner 列」曾以未完成形态存在过，不可误当现有能力。
5. **ADR-0012 已过期**（该 ADR 仍为 Proposed）：表数 54 → 实际 60；revision 35 → 实际 36；
   引用的 `uq_notebook_relation_owner` 全库 **0** 命中；「4 个模块直连 sqlite3」实际为
   **2** 个（`db/checkpoint.py`、`services/backup.py`）。实施前必须修订或替代该 ADR。
6. **桌面可运行性 7 项静态检查全部 FAIL**：无 electron-builder/forge 配置与安装包脚本；
   web 构建无 `base`；生产用 `loadFile()` → `file://` 来源；路由为 `createBrowserRouter`；
   API 全为根相对 `/api/v1/...`；CORS 仅 `localhost/127.0.0.1:5173`；无任何 IPC。
   结论：打包版当前**不是「认证未验证」而是基础链路不成立**。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码、计数 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff（新脚本） | `ruff check scripts/qa/phase1_baseline.py`（`.venv-document`） | All checks passed，exit 0 | `scripts/` 不在 `test.ps1` 的 lint 路径内 |
| 路由交叉核对 | 生成脚本内置 `app.openapi()` 比对 | 170 vs 170，差额 0，exit 0 | 仅静态，未启动服务 |
| 产物确定性 | 连续两次生成后 `Get-FileHash` 比对 8 个文件 | 哈希一致（DETERMINISTIC） | 同机同版本；跨 Python/SQLAlchemy 版本未验证 |
| 漂移检查 | `phase1_baseline.py --check` | `PHASE1 BASELINE OK (no drift)`，exit 0 | 尚未接入 CI |
| 后端自动测试 | 未运行 | — | 未修改 `app/` 下任何文件；改动为新增脚本与文档 |
| Web 测试/生产构建 | 未运行 | — | 同上 |
| Desktop 构建 | 未运行 | — | 打包配置本身缺失，见发现 6 |
| 浏览器人工验收 | 未运行 | — | 本批次不涉及 UI |
| 真实资料/模型/费用核对 | 未运行 | — | 未调用任何付费 API，未读真实课件或数据库 |

生成后产物数量（`manifest.json`，同机可重算）：`api_routes=170`、`operations=170`、
`openapi_paths=144`、`table_tables=60`、`table_orm_classes=58`、
`table_multi_path_tables=14`、`migration_revisions=36`、`migration_heads=1`、
`migration_merges=4`、`file_path_sites=44`、`file_namespaces=10`、
`bare_media_urls=5`、`optional_scope_operations=11`、`desktop_failures=7/7`。

## 第一阶段文件树增补（桌面打包）

按《强调和纠正》第 2 条，第一阶段文件树须补入桌面打包与来源能力（原规划文件树缺此项）：

```text
apps/
├── desktop/
│   ├── package.json                    [M] 增加打包脚本、electron-builder 配置、files/asar
│   ├── electron-builder.yml            [A] 安装包/签名/目标平台配置
│   ├── src/main.ts                     [M] 稳定来源（自定义协议或受控本地服务）+ 回调
│   ├── src/preload.ts                  [M] 白名单 IPC（会话/回调/凭证）
│   └── src/auth/                       [A] 主进程会话、safeStorage、单实例与深链
└── web/
    ├── vite.config.ts                  [M] base、资源路径策略
    └── src/main.tsx                    [M] 路由策略（history vs hash，随来源方案定）
```

具体采用自定义协议、受控本地服务还是官方集成，由 Spike + Proposed ADR 裁决，
本任务只登记缺口与候选位置，不预设结论。

## 结果与交接

- 已完成：审计脚本、三张矩阵、两份清单、迁移 DAG、桌面可运行性证据、产物清单与口径说明。
- 遗留问题/风险：
  1. **桌面打包能力不存在**，且 `file://` 基础链路不成立；Gate 4 与第二阶段「双端最小接入」
     在补齐前无法达标。
  2. Next 批外部实测未做：Better Auth 匿名删除语义、Gateway 流式代理、真实 PostgreSQL
     迁移。前置条件为独立 `notebuddy_test` 库与依赖安装，且须避开 ShenZhi 库。
  3. 矩阵中的「建议分类」「候选归属路径」是**待裁决值**，不是验收结论；
     14 张表有多条等长归属路径，需逐表裁决。
  4. `files-matrix.md` 的「归属对象/清理机制」是人工判定列，依据为同节证据行。
  5. 本记录**未提交**，也未推送；无 PR。
- 下一步：① 裁决桌面来源方案并补打包配置 Spike；② 在独立 PG 测试库做 Better Auth
  与 Gateway 代理实测；③ 逐表裁决 14 张多路径表与 16 个运维接口的封闭策略。
- 最终分支与 SHA：`feat/auth-database` @ `fb577b8`（工作区新增文件，未提交）
- PR：无
- 提交状态：未提交
