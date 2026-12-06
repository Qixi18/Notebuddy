# 用户系统 · 第一阶段实证基线

本目录是《用户系统四阶段完整开发规划》第一阶段 3.1 第 1 条的**机读产物**：
三张矩阵 + 两份清单 + 迁移 DAG + 桌面可运行性证据。

**全部文件由脚本生成，请勿手工编辑。** 手工修改会在 `--check` 时被判为漂移。

## 生成与校验

```powershell
# 生成（在仓库根目录）
apps\backend\.venv-document\Scripts\python.exe scripts\qa\phase1_baseline.py

# 漂移检查（CI 用；不写文件，仅比对）
apps\backend\.venv-document\Scripts\python.exe scripts\qa\phase1_baseline.py --check
```

基线：`feat/auth-database` @ `fb577b8d0abaec2d29dd70e22328c47bfb823445`（见 `manifest.json`）。

## 产物

| 文件 | 回答什么问题 |
| --- | --- |
| `routes-matrix.md` | 每个端点在哪、属于哪个模块、用到哪些资源键、建议分类 |
| `tables-matrix.md` | 每张表能否到达 `courses`、最短归属路径、删除策略、方言风险 |
| `files-matrix.md` | 磁盘命名空间由谁生产、当前靠什么清理、有无 owner 分区 |
| `unscoped-and-media.md` | 哪些范围参数可选（省略即失去校验）、哪些 URL 绕开统一请求层 |
| `migration-dag.md` | revision 图、head/merge 结构、SQLite 专有构造、孤儿字节码 |
| `desktop-runnability.md` | 打包版当前能否发出请求（静态判定，逐项证据） |
| `manifest.json` | 数字口径与生成命令 |

## 数字口径（不要混用）

- **170 个 HTTP 操作 / 144 条路径**：操作数按 `method × path` 计，含根 `GET /`。
  与 `app.openapi()` 交叉核对，差额 0；差额不为 0 时脚本直接失败。
- **60 张表 / 58 个 ORM 类**：58 个带 `__tablename__` 的映射类，另加 2 个 Core `Table`
  （`note_source_refs`、`knowledge_node_source_refs`）。
- **113 个 FK 列引用**：按 `ForeignKey` 对象计，复合外键会贡献多个。
- **36 个 revision / 1 head / 4 merge**：head 为 `a0f9e62cc183`。
- **44 个文件路径构造点 / 10 个命名空间**：只统计真正的路径构造（字符串字面量或
  `data_dir / "dir"` 拼接），已排除路由装饰器、同名变量、`state='staging'` 这类 DB 状态
  与 manifest 字典键。`originals_dir`/`derived_dir`/`backups_dir` 是 property，
  大量调用经由属性完成，因此字面量计数会低于实际使用频度。

## 本目录**不**代表什么

1. **不是验收结论。** 「建议分类」「候选归属路径」「归属对象」都是待裁决值。
   170 个操作里 152 个私人、16 个运维、2 个公开是**提议**，需技术把关者裁决后才作实施依据。
2. **不覆盖运行时。** 未连数据库、未启动服务、未跑浏览器、未跑打包版。
   `desktop-runnability.md` 是静态判定，不能替代在打包产物上的真实运行证据。
3. **不覆盖尚未完成的外部实测。** Better Auth 匿名删除语义、Gateway 流式代理、
   真实 PostgreSQL 迁移均未做，需先具备独立测试库与依赖安装，属于下一批任务。
4. **不改任何代码。** 本批次不新增 `owner_id`/`user_id` 列，不改正文写入路径、
   CAS、DocumentIR、迁移或 Worker。

## 已知口径局限

- 「候选归属路径」取 FK 图上的最短路径之一。**14 张表存在多条等长路径**，
  矩阵只展示其中一条（按 `courses > notebooks > notebook_assets > 其他` 择优），
  必须结合「候选路径数」逐表裁决。
- 「删除策略」由 FK `ondelete` 与 `deleted_at`/`state` 列推导，不追代码里的级联调用。
- `files-matrix.md` 的「归属对象 / 现有清理机制」是人工判定列，依据为同节证据行，
  不是自动推导结果。
