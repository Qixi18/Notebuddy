# ADR-0021：业务归属与 owner 隔离

状态：**Proposed**。本 ADR 只裁决「业务数据如何标明归属、查询如何按归属过滤、未归属数据如何处理」；
认证边界见 [ADR-0020](ADR-0020-gateway-auth-boundary.md)，数据库与迁移线见
[ADR-0019](ADR-0019-postgresql-migration-baseline.md)。技术审查前不实施全部范围，逐切片推进。

## 问题

业务数据没有任何归属标识：`courses` 是事实上的租户根，20 张表经外键指向它，
但 `courses` 自身没有 owner 列；`notebooks` 在未绑定课程时是**准根对象**，
同样没有归属。当前“归属”只是对象之间的包含关系，不是“谁的数据”。

## 现状证据（`feat/auth-database` @ `6b0c924`）

- **61 张表、59 个 ORM 映射类**、113 个 FK 列引用，`owner_id`/`user_id`/`tenant_id` 全库 0 命中。
- **4 张表无法经 FK 到达 `courses`**（`asset_migration_issues`、`file_processing_budgets`、
  `processing_steps`、`provider_usage_reservations`），33 个表存在多条等长归属路径。
- **171 个操作中 74 个**路径内没有 `course_id`/`notebook_id`；**11 个**把范围参数做成可选，
  省略即失去范围校验；6 个直接返回文件字节；9 个 multipart 上传。
- 现有唯一约束（24 个 `UniqueConstraint` + 唯一索引）全部按**单租户全局**语义设计，
  例如 `uq_notebooks_default`、`uq_knowledge_nodes_course_name`。

## 决定

1. **私有根对象带 `owner_id`**：`courses`、`notebooks`（含未绑定课程者）各自持有
   `owner_id`（不透明字符串，对应 `user_principals.id`）。
2. **子对象由父级继承**，不重复加列；只有跨父级的关联（如资产与 Notebook 的链接行）
   才在链接表上校验两端同 owner。
3. **查询必须带 owner 谓词**：列表在 SQL 层过滤，读写前解析“资源 → owner”。
   跨主体一律返回 **404**（不泄露资源是否存在）。
4. **未归属数据（`owner_id IS NULL`）视为 legacy**：多用户模式下对普通主体不可见，
   等待部署期导入或认领流程赋值；单机开发模式（无主体）保持旧行为不变。
5. **默认拒绝**：主体存在时，缺少 owner 判断的查询视为缺陷；新增私人路由必须显式声明归属。
6. **唯一约束按 owner 重定范围**（如 `(course_id, owner_id)`、全局名唯一改为域内唯一），
   与 owner 列同批实现，不先加列后补约束。
7. **迁移列先可空**，历史导入完成后另立 revision 收紧为 `NOT NULL`；不在此 ADR 内
   用 `create_all` 建表。

## 依赖与边界

- 依赖 ADR-0020 的可信主体（已实现）与 `user_principals`（已实现）。
- **不改变**正文 `document_json`、revision/CAS、DocumentIR、软删除与 Worker 状态机。
- 任务队列（4 类）必须携带 owner 并在 claim 谓词中复核，属第三阶段范围。

## 兼容与回滚

- 列可空 + 主体缺失时不过滤 ⇒ 单机开发与既有测试行为不变。
- 回滚：删除列与索引的新 revision（`downgrade`），代码侧移除 owner 谓词即可回到单租户。

## 验证

- A/B 两主体各自建课程、未绑定 Notebook、附件：列表、ID 猜测、下载、改绑、删除均不越界。
- 直接 SQL 断言：跨主体查询返回 0 行；越权写入被拒。
- 未归属 legacy 记录在多用户模式下不可见，在单机模式下仍可见。
- 唯一约束在域内仍生效、跨域不冲突。

## 风险

- **171 个操作逐个改造**是本阶段最大工作量，遗漏一个即泄露。
- 后台任务与文件存储目前无 owner 概念，仅加列不能解决。
- 缓存（图表渲染、检索块）与备份包仍是全局资源。
- 未归属数据在多用户模式下“消失”，若导入未完成会造成用户数据不可见——必须与导入流程同批发布。

