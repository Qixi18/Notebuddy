# ADR-0024：SQLite 历史数据按显式主体映射导入 PostgreSQL

- **状态：Proposed**（2026-12-06；待数据库/运维审查）
- **背景：** 旧 SQLite 业务行可能没有 `owner_id`，文件路径为全局 `storage_key`；按当前登录用户回填或将所有附件放入共享目录会造成数据错归属或文件空间不一致。
- **决策提案：** 离线迁移必须使用审核过的 owner-map，可把源主体 ID 映射到目标 Backend Principal，也可按表/主键明确历史资源归属。Notebook、Material、Asset 及普通 FK 子资源仅沿可信父 FK 继承；多个父主体冲突、不可归属、缺失父行或不支持的主键结构均失败关闭。Asset 的目标 `storage_key` 与文件字节同时放入 `owners/<principal-id>/<旧key>`。只有同一 SQLite 快照、owner-map 和已审 dry-run manifest 才能执行/续跑。
- **一致性与恢复：** 数据库与文件不构成分布式事务。主键相同且行值相同、文件 hash 相同允许幂等续跑；冲突不覆盖。失败后隔离目标并基于原快照续跑，或恢复原应用指向与备份；不自动反向迁移。
- **替代方案：** 单一 owner 参数无法支持多用户历史库；猜测 NULL owner 或按当前用户分配不安全；先导入再补归属会在切换窗口暴露跨用户数据。
- **影响：** 更新 `apps/backend/scripts/migrate_sqlite_to_postgresql.py` 和 `docs/user-system/sqlite-to-postgresql-runbook.md`。PostgreSQL 复合外键/RLS、全量历史 schema 对账、真实恢复演练及生产 cutover 仍是独立门槛。
- **验证要求：** 维护者审查后，在隔离 PG/文件根用两名用户和合成 SQLite 完成逐行归属、FK 冲突、未映射 owner、缺文件、重跑、hash 冲突和恢复演练；核对源/目标逐表行数、主键集合、owner 覆盖率和文件 hash。
- **回滚：** 未通过验证时不切换流量；恢复旧服务与 SQLite/原文件备份。不得修改已发布迁移历史或以 `stamp` 掩盖 schema 差异。
