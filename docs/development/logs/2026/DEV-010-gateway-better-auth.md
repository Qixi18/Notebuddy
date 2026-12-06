# DEV-010：Gateway 接入 Better Auth（匿名/正式会话 + 默认拒绝 + Origin 强制）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划第二阶段 4.1；[ADR-0020](../../../architecture-decisions/ADR-0020-gateway-auth-boundary.md)
  决定 2/4/5/9 与 DEV-009 的实测结论（决定 8）。
- 验收目标：Gateway 能用真实会话判定主体：匿名会话得到 `kind=anonymous`，正式账户得到 `kind=user`；
  无会话 401；缺失 Origin 的写请求 403；认证库不可用 503；关联后匿名源保留。
- 修改等级：L2（Gateway 内部；不改 Backend/schema/迁移）。
- 分支与起始 SHA：`feat/auth-database` @ `7d0d532`
- ADR：ADR-0020（Proposed）

## 方案与实现

- `apps/gateway/src/auth/schema.ts`（新增）：开发用 SQLite 认证表 DDL
  （user/session/account/verification）。**明确标注仅开发**，生产由 PG 迁移线接管。
- `apps/gateway/src/auth/server.ts`（新增）：`createAuth()` 创建 Better Auth 实例；
  `trustedOrigins` 取 Origin 白名单（含 `app://notebuddy`）；
  `anonymous({ disableDeleteAnonymousUser: true })`（ADR-0020 决定 8）；
  返回类型由工厂推断，避免 `Auth<BetterAuthOptions>` 泛型不兼容。
- `apps/gateway/src/main.ts`：
  - `app.all('/api/auth/*', toNodeHandler(auth))` 挂载认证端点；
  - `/api/*` 改为「解析会话 → 注入主体 → 流式转发」；认证异常 503，无主体 401；
  - Origin 中间件：白名单外 403；**缺失 Origin 的 POST/PUT/PATCH/DELETE 默认 403**
    （`GATEWAY_ALLOW_MISSING_ORIGIN=true` 可放行，仅供测试）。
- `apps/gateway/src/config.ts`：新增 `GATEWAY_AUTH_SECRET`（必填 ≥32 字符）、
  `GATEWAY_AUTH_DB`、`GATEWAY_AUTH_BASE_URL`、`GATEWAY_ALLOW_MISSING_ORIGIN`。
- `apps/gateway/README.md`：环境变量与行为契约更新。
- 未改动：Backend、Web、Desktop、数据库迁移、正文契约。

## 验证（真 FastAPI + 真 Gateway + Better Auth）

后端：8020，`NOTEBOOK_REQUIRE_IDENTITY=true`。Gateway：8096，认证库为独立 SQLite 文件。

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| 编译 | `npm run build` | exit 0 | 修了两处类型问题：缺 `@types/better-sqlite3`、泛型注解 |
| 匿名登录 | `curl -X POST /api/auth/sign-in/anonymous`（Origin `app://notebuddy`） | `200`，`isAnonymous=true`，下发会话 Cookie | — |
| **缺失 Origin 写请求** | 同上但不带 Origin | **`403`**（`origin required`） | Better Auth 本身会放行，本项由 Gateway 补 |
| 无会话访问业务接口 | `GET /api/v1/courses` | **`401`** | — |
| **匿名会话访问业务接口** | 带匿名 Cookie | **`200 []`** | 主体 `kind=anonymous` 由 Backend 接受 |
| **匿名态注册正式账户** | 匿名 Cookie + `/sign-up/email` | **`200`**，返回正式 user | — |
| 正式会话访问业务接口 | 带正式 Cookie | **`200 []`** | — |
| **关联后匿名源是否保留** | 查认证库 `user` 表 | 匿名用户**仍在**（4 个匿名 + 1 个正式）；对比 DEV-009 默认行为会删除 | 认领迁移尚未实现 |
| 登出 | `/sign-out` 后 `get-session` | `200`，随后 `null` | — |

过程中曾出现“匿名 Cookie 访问返回 401”，定位为 **PowerShell `Invoke-WebRequest` 改写了
Cookie 头**（百分号编码被还原），改用 `curl.exe` 后正常；不是服务端缺陷。

## 结果与交接

- 已完成：Better Auth 接入、会话→主体映射（user/anonymous）、默认拒绝、Origin 强制、
  匿名源保留、失败关闭、README 更新。
- 遗留问题/风险：
  1. **认证库是 SQLite**（开发）；生产必须 PG，并由 Gateway 迁移线管理（ADR-0019 决定 7）。
  2. **认领迁移未实现**：现在只保证源不被删除；数据尚未迁移到正式账户。
  3. 未做限流、邮件验证码、密码找回、会话过期策略配置。
  4. `GATEWAY_SINGLE_USER` 仍在代码里，生产必须 `false`，接入完成后应删除该路径。
- 下一步：`user_principals` 主体表 + `GET /api/v1/identity`（Backend），
  使 principal 落库并与业务 owner 关联；再做认领状态机。
- PR：无
- 提交状态：已提交（本地）
