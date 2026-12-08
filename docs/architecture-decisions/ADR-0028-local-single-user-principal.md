# ADR-0028：本地单机固定业务主体

- 状态：Proposed
- 日期：2026-12-08

## 背景

PostgreSQL 业务根资源和持久任务要求 `owner_id`、任务还要求 `principal_version`。本地开发栈经 Gateway 时已有签名主体；直接启动 Backend 的 local 模式仍允许无签名请求，但此前没有可写入数据库的主体，形成运行时规则与非空外键约束冲突。

## 决定

1. 仅当 `NOTEBOOK_DEPLOYMENT_MODE=local`、`NOTEBOOK_REQUIRE_IDENTITY` 未开启且 `GATEWAY_INTERNAL_SECRET` 未配置时，Backend 身份中间件绑定固定主体 `notebuddy-local-single-user`（kind `user`），并通过主体登记表确认其状态。
2. 业务资源和任务照常使用主体归属与版本栅栏；不保留无主任务队列，也不在测试夹具中全局填充归属。
3. 配置了内部签名密钥却未提供有效签名时必须拒绝请求，不得降级为本地主体。强制身份模式和 `shared` 模式也不得使用本地主体。
4. Gateway 的有效签名主体优先于本地回退身份。本地主体仅用于单机 Backend 直连开发，不代表 Better Auth 用户，也不可跨机器共享。

## 影响、兼容与回滚

- `IdentityMiddleware` 会为本地直连请求登记并绑定同一个业务主体；现有 `owner_id NOT NULL` 和任务主体版本约束得以保持。
- 本地直连数据属于该固定主体；Gateway 认证用户仍使用各自认证主体，不能自动访问本地直连数据。
- 回滚前需先恢复所有部署均经 Gateway 签名主体访问，且不得恢复 `owner_id=NULL` 的运行路径。数据库结构无需迁移。

## 验证

- local 无密钥直连请求获得固定主体，且主体登记为 active。
- local 配置内部密钥后缺失或错误签名均返回 401。
- 强制身份和 shared 模式缺失/错误签名返回 401；有效 Gateway 签名主体仍按其自身身份执行。
- 测试持久任务均带有效 owner 和 `principal_version`；不存在 ownerless 队列回退。

## 状态边界

此 ADR 为 Proposed，记录本轮实现与验证基线，等待维护者技术审查后方可标为 Accepted。
