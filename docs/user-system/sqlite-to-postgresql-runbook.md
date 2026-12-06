# SQLite 到 PostgreSQL 用户数据迁移手册

本工具只用于离线迁移和演练。它不会负责创建 Gateway Better Auth 用户，也不会推断历史资料归属。迁移目标必须是已应用 PostgreSQL Alembic head 的隔离业务库，目标文件根目录必须独立于旧 SQLite 文件。

## 输入文件

`owner-map.json` 将旧数据的可信归属映射到已存在且 active 的 Backend Principal。值可以是整表显式归属，也可以按资源主键逐行指定。推荐逐行映射；`courses`、`notebooks` 和 `materials` 的子资源可从父资源继承。

```json
{
  "__principal_ids__": {
    "old-principal-a": "principal-user-a",
    "old-principal-b": "principal-user-b"
  },
  "courses": {
    "old-course-001": "principal-user-a",
    "old-course-002": "principal-user-b"
  },
  "notebooks": {
    "legacy-unbound-notebook": "principal-user-a"
  },
  "assets": {
    "legacy-asset-without-notebook-link": "principal-user-b"
  }
}
```

`__principal_ids__` 用于转换源表里已有的旧主体 ID。映射来源应是维护者审核过的资料登记或用户确认记录，不可根据文件名、最近登录用户或随机策略推断。遇到无法沿关系解析的记录，工具停止并指出表和主键；补全映射后重新预演。

## 预演与执行

1. 暂停旧系统写入，对 SQLite 使用一致性备份；保留原始文件目录只读副本。
2. 在隔离 PostgreSQL 创建 Backend schema 并建立身份主体；认证用户与 Backend Principal 的 ID 对应需先由受控流程核实。
3. 确认 owner-map、PostgreSQL DSN 和空的目标数据目录均指向演练环境。
4. 运行预演。脚本输出每表源行数、主键摘要、行摘要、文件 SHA-256 和缺失文件清单，并保存 manifest。
5. 处理所有未归属行、主键冲突、关系冲突和缺失文件；预演结果通过人工复核后，冻结源库与 owner-map。
6. 同一源数据库快照和 owner-map 上执行导入；执行需要显式 `NOTEBOOK_SQLITE_IMPORT_CONFIRM`。执行前会重做只读表/文件盘点，与 dry-run manifest 中的表摘要和文件哈希比对，通过后才写入；写入只追加且重跑会按主键和值比对实现幂等。
7. 核对 `*.execution.json`、Backend 关系/owner 约束、文件哈希和 API 可见范围。执行清单不能替代独立的数据库级关系对账。
8. 仅在隔离环境完成备份恢复和应用走查后，才制定生产切换与回滚窗口。

```powershell
$env:DATABASE_URL = 'postgresql+psycopg://<user>:<password>@<host>/<isolated_db>'
$env:NOTEBOOK_SQLITE_IMPORT_CONFIRM = 'I_HAVE_A_BACKUP_AND_REVIEWED_DRY_RUN'
python .\apps\backend\scripts\migrate_sqlite_to_postgresql.py `
  --source .\migration\source.sqlite3 `
  --source-data-dir .\migration\source-files `
  --target-data-dir .\migration\target-files `
  --owner-map .\migration\owner-map.json `
  --manifest .\migration\reviewed-dry-run.json
```

先移除确认变量并附加 `--dry-run` 生成审核清单；检查完成后再设置确认变量执行。新源快照或 owner-map 需要新的预演清单。恢复执行时使用完全相同的 SQLite 快照、map、PostgreSQL 目标和隔离文件根；数据库行以幂等主键对账，已存在相同文件会校验哈希。

## 当前支持边界与切换门槛

- 目标身份主体必须事先存在且为 active；Better Auth 认证表需通过独立 Gateway 迁移，不在此脚本复制。
- 工具检查 SQLAlchemy 元数据中可匹配的业务表；旧版表结构差异、复合主键、无法解析的关系和无法映射的 owner 会失败关闭。此版本没有声称覆盖所有历史 schema。
- Asset 文件复制到 `owners/<principal-id>/<旧 storage key>`，数据库中的 `Asset.storage_key` 同步改写到该相对路径，现有 `storage_path` 可按标准数据根解析。legacy NotebookAttachment 仍按 Notebook 路径迁移；部署前需用隔离实例验证历史附件路径规则并对账。
- 工具写入的资源 owner 是主要数据归属字段；仍需用关系数据库对账脚本核查父子 owner 一致、所有 FK 完整、历史 NULL owner 为零、所有源文件均哈希一致。
- PostgreSQL 数据库与文件复制不是分布式事务。切换前需暂停写入、保留源备份和迁移清单；失败时隔离目标并修正后幂等续跑，正式回滚通过恢复原服务配置和源库完成，不在目标库内做自动反向迁移。
- 迁移清单包含绝对源数据库路径、文件相对路径、主体 ID 和 SHA-256，属于敏感运维材料；按生产审计期限保护，勿把真实迁移 map、凭据或清单提交到 Git。

## 验收证据

部署负责人需另附每表源/目标行数与主键集合、owner 覆盖率、复合关系差异、文件数量/字节/SHA-256、任务状态/检查点抽样、隔离恢复结果、PostgreSQL 多用户隔离与并发测试、切换和回滚时间。此仓库当前没有真实数据迁移或恢复演练证据。
