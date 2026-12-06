# DEV-009：Better Auth 匿名语义实测（第一阶段 Spike）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：规划 §3.1 第 2 条要求“匿名插件关联/删除语义、Session 撤销”以**锁定版本实测**为准；
  §5.2 要求“取消/稍后认领保留源”。
- 验收目标：在锁定版本上用真实 `auth.handler` 回答：匿名身份形态、Origin/CSRF 策略、
  `onLinkAccount` 触发与参数、关联后匿名身份是否被删除、会话撤销。
- 修改等级：L2（新增 Spike 脚本与依赖；不改业务代码、schema、迁移）。
- 分支与起始 SHA：`feat/auth-database` @ `a96e212`
- ADR：ADR-0020（Proposed，已按实测结论追加决定 8/9）

## 方案与实现

- 依赖锁定：`better-auth@1.7.29`、`better-sqlite3@13.2.0`（`apps/gateway`）。
- `apps/gateway/scripts/better-auth-spike.mjs`（新增）：
  - 内存 SQLite + 由 `getAuthTables()` 推导手写的 4 张表 DDL（**未使用** `create_all+stamp` 类比做法，
    也不写 pg baseline）；
  - 通过 `auth.handler(new Request(...))` 走真实 HTTP 路径（含 Cookie、Origin 头）；
  - 覆盖 Origin 白名单、匿名登录、匿名态注册、关联回调查库、旧会话、登出撤销、显式删除端点。
- **未采用** `@better-auth/cli`：其依赖 `better-sqlite3@12.x` 需要 node-gyp 本地编译，
  在本机失败（npm 退出非 0，无产物）。改用运行时表定义自建 DDL，并已记录原因。
- 数据库/迁移/API：无变更。

## 实测结论（better-auth 1.7.29）

| 问题 | 结果 |
| --- | --- |
| 未信任 Origin | `403 INVALID_ORIGIN` |
| **缺少 Origin** | **`200`（放行）** |
| `app://notebuddy`（加入 trustedOrigins） | `200` |
| 匿名身份 | 邮箱 `<随机>@anonymous.placeholder.invalid`，`isAnonymous=true`，有会话 Cookie |
| `onLinkAccount` | 匿名会话下 `/sign-up/email` **触发**，参数 `{anonymousUser:{user}, newUser:{user}}` |
| 关联后匿名用户 | **自动删除**（`anonymousRowStillPresent = NULL`） |
| 旧匿名会话 | `get-session` → `null`（随用户删除失效） |
| 登出 | `sign-out` 200，随后 `get-session` 为 `null` |
| 插件可配项 | `disableDeleteAnonymousUser`、`emailDomainName`、`generateName`、`generateRandomEmail` |

**结论落地**：规划 §5.2 的“取消认领保留源”与默认行为冲突，认领实现**必须**
`disableDeleteAnonymousUser: true` 并自管生命周期；同时 Origin 校验不能只依赖 Better Auth，
因为缺失 Origin 会被放行（ADR-0020 追加决定 8/9）。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Spike 运行 | `node scripts/better-auth-spike.mjs`（apps/gateway） | exit 0，输出完整 JSON 报告 | 内存 SQLite，未用 PostgreSQL |
| 依赖安装 | `npm install better-auth better-sqlite3` | 23 包，0 漏洞，exit 0 | — |
| CLI 尝试 | `npm install -D @better-auth/cli` | **失败**（node-gyp 编译 better-sqlite3@12.11.1），未采用 | 未重试（已改用运行时建表） |
| 后端/前端回归 | 未运行 | — | 本轮未改动业务代码 |

未覆盖：真实 PostgreSQL 上的同一语义、邮件验证码链路、`delete-anonymous-user` 的正常路径
（本次该 Cookie 已因自动删除失效，返回 401）。

## 结果与交接

- 已完成：匿名插件语义实测、Origin/CSRF 行为确认、关联删除语义确认、ADR-0020 追加决定。
- 遗留问题/风险：
  1. **认领流程尚未实现**；按本次结论需先改 `disableDeleteAnonymousUser: true` 并设计
     “冻结→迁移→对账→retired”状态机。
  2. **缺失 Origin 被放行**是真实风险：Gateway 必须自行强制 Origin，或对无 Origin 的
     浏览器式请求拒绝。
  3. Spike 用内存 SQLite；PG 上的行为（尤其外键级联删除）仍需在获得 `notebuddy_test`
     凭据后复测。
- 下一步：把 Better Auth 接入 Gateway（配置 + `toNodeHandler` 挂载），
  配置 `disableDeleteAnonymousUser` 与 `trustedOrigins`，并让 Gateway 强制 Origin；
  需要 PG 时再迁移认证表。
- PR：无
- 提交状态：已提交（本地）
