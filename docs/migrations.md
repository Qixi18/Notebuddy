# 本地数据库迁移与检查点

运行时数据库仅支持 PostgreSQL。Backend 业务库使用 `apps/backend/migrations_pg/` 迁移线，Gateway 认证库使用 `apps/gateway/migrations/` 迁移线，二者 DSN 和迁移版本独立。启动 API/Worker 前检查业务库迁移 head；Gateway 启动前检查认证库版本。开发环境可由 `scripts/dev.ps1` 在启动前升级两库；共享部署须先显式运行各自迁移命令，再启动服务。

`apps/backend/migrations/versions/` 是已退役 SQLite schema 的历史记录，不再是可执行迁移路径；对应 Alembic 环境会失败关闭。项目不读取或导入旧 SQLite 数据库。不要对真实数据库运行旧 SQLite revisions。

迁移前需在隔离环境备份 PostgreSQL 业务库、认证库及原文件，并按恢复手册验证备份。删除课程或资料前会创建 PostgreSQL 检查点和 SHA-256 文件清单。检查点不含 `.env`、密钥或派生索引。

## 操作

在仓库根目录使用 PowerShell 7 执行：

```powershell
pwsh -NoProfile -File .\scripts\backup.ps1
pwsh -NoProfile -File .\scripts\restore.ps1 -Checkpoint 'D:\path\to\checkpoint' -Destination 'D:\path\to\empty-data-dir'
```

普通恢复脚本只写入空目录，不替换当前 `data/`。完整 `.notebuddy.zip` 包会在导入预览和恢复前校验包版本、路径、PostgreSQL dump 与文件哈希；数据库恢复仍需明确指定隔离 PostgreSQL 目标。

PostgreSQL 迁移验证应覆盖隔离空库升级到 head、重复升级、启动版本检查、关键索引和失败回滚。历史 SQLite schema 不再升级或导入。先按 README 运行 `scripts/setup.ps1` 准备项目环境，再为自动化检查配置独立 `*_test` 数据库；不得将开发库或真实用户库传给测试或迁移命令。迁移或删除发生异常时，不要删除检查点，也不要反复手工执行 `ALTER TABLE`。

## 0015 回退到 0014

`0015_partial_unique_indexes` 允许同一资料保留多次解析、任务和已解除的绑定记录。回退到 0014 会将五个部分唯一索引恢复为全表唯一索引，因此这些历史行可能阻止回退。安排维护窗口并停止 Backend API 与 Worker，在指定业务库的隔离副本完成备份恢复和回退演练后，从 `apps/backend` 执行受保护的命令：

```powershell
& .\.venv-document\Scripts\python.exe -m app.db.pg_migrate downgrade 0014_blocked_account_state
```

命令从 `DATABASE_URL` 读取业务库，确认版本为 0015，并锁定相关表。它核对解析记录的 Asset、Notebook 资源绑定的 Notebook/Asset/角色以及所有者的 Asset、Asset 处理任务的 Asset、资料处理任务的 Material。预检和 Alembic 回退在同一事务中执行。若发现冲突，命令报告索引名称与重复键组数，并保留 0015 及现有数据。遇到冲突时应继续使用 0015，或在隔离目标恢复已验证的 0015 升级前备份，评估恢复点之后的数据差异后再安排切换。启动目标应用版本前，分别核对业务库和 Gateway 认证库的版本，并按该版本的部署说明完成所需的恢复演练。
