# NoteBuddy Gateway

Gateway 是 Better Auth 认证入口和 Backend 的唯一代理。所有运行模式都必须使用独立 PostgreSQL 认证库；SQLite 认证存储已退役。认证邮件使用阿里云 DirectMail；本地与共享模式均默认强制邮件配置和实际投递。PostgreSQL 16 本地实例由仓库根目录 `scripts/postgres-local.ps1` 管理。

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `GATEWAY_INTERNAL_SECRET` | 是（至少 16 字符） | — | 与 Backend 共享的内部签名密钥；缺少时拒绝启动 |
| `GATEWAY_AUTH_SECRET` | 是（至少 32 字符） | — | Better Auth 会话签名密钥 |
| `GATEWAY_DEPLOYMENT_MODE` | 否 | `local` | `local` 使用开发配置；`shared` 强制 PostgreSQL、邮件和共享限流 |
| `NOTEBOOK_BACKEND_URL` | 否 | `http://127.0.0.1:8000` | FastAPI 地址 |
| `GATEWAY_HOST` | 否 | local: `127.0.0.1`；shared: `0.0.0.0` | Gateway 监听地址；共享部署还须由部署网络限制 Backend 暴露面 |
| `GATEWAY_PORT` | 否 | `8080` | Gateway 监听端口 |
| `GATEWAY_ALLOWED_ORIGINS` | shared 必填 | local: `http://localhost:5173,http://127.0.0.1:5173,app://notebuddy` | 浏览器/Electron Origin 白名单；共享模式仅允许 HTTPS、`app:` 或 `notebuddy:`；固定加入 `notebuddy://auth` 回调来源 |
| `GATEWAY_AUTH_DATABASE_URL` | 是 | — | PostgreSQL 认证库 DSN；不得与 Backend 业务库共用 |
| `GATEWAY_AUTH_DATABASE_URL` | shared 必填 | — | Better Auth PostgreSQL 连接串；与业务数据库分离 |
| `GATEWAY_AUTH_BASE_URL` | shared 必填 | local: `http://127.0.0.1:<port>` | Better Auth 回调与 Origin 校验所用基址；共享模式必须为 HTTPS |
| `EMAIL_PROVIDER` | 是 | `aliyun-directmail` | 当前仅支持阿里云 DirectMail |
| `ALIBABA_CLOUD_ACCESS_KEY_ID` | `EMAIL_REQUIRED=true` 时必填 | — | 建议使用仅有 `dm:SingleSendMail` 权限的 RAM 用户 |
| `ALIBABA_CLOUD_ACCESS_KEY_SECRET` | `EMAIL_REQUIRED=true` 时必填 | — | AccessKey Secret；不得写入仓库或日志 |
| `ALIYUN_DIRECTMAIL_REGION_ID` | 否 | `cn-hangzhou` | DirectMail 地域 |
| `ALIYUN_DIRECTMAIL_ENDPOINT` | 否 | `dm.aliyuncs.com` | DirectMail API endpoint |
| `AUTH_EMAIL_FROM` | `EMAIL_REQUIRED=true` 时必填 | — | 已在 DirectMail 控制台验证的发信地址 |
| `AUTH_EMAIL_FROM_ALIAS` | 否 | `NoteBuddy` | 发件人显示名称（阿里云限制小于 15 字符） |
| `EMAIL_REQUIRED` | 否 | `true` | 本地也强制真实投递；缺配置拒绝启动，投递失败返回错误，不回退到日志验证码 |
| `GATEWAY_ALLOW_MISSING_ORIGIN` | 否 | `false` | 是否允许缺少 `Origin` 的写请求；默认拒绝，共享模式禁止设为 `true` |

`GATEWAY_SINGLE_USER=true` 已被拒绝，不再作为认证旁路。不要在文档、终端记录或仓库文件中粘贴真实密码、连接串或邮件密钥。

## 本地运行

```powershell
cd apps\gateway
npm ci
$env:GATEWAY_INTERNAL_SECRET = '<至少16字符的随机值>'
$env:GATEWAY_AUTH_SECRET = '<至少32字符的随机值>'
npm run build
npm start
```

从仓库根目录 `.env.example` 复制配置到 `.env` 并填入 DirectMail RAM 凭证和已验证的发信地址。Gateway 会加载仓库根目录 `.env`；凭证缺失时默认拒绝启动，不会把验证码或重置链接打印到日志。

## 共享模式与迁移

设置 `GATEWAY_DEPLOYMENT_MODE=shared`、PostgreSQL 认证库、邮件配置、HTTPS `GATEWAY_AUTH_BASE_URL` 和显式的 `GATEWAY_ALLOWED_ORIGINS`。共享模式禁止 HTTP Web 来源和缺失 Origin 写请求放行。先显式运行认证迁移，再启动 Gateway：

```powershell
npm run db:migrate
npm start
```

`db:migrate` 使用 `apps/gateway/migrations/` 的有序 SQL 迁移；服务启动只检查 schema 版本，不自动改表。Backend 业务库使用独立的 `apps/backend/migrations_pg` 迁移线，Gateway 与 Backend 数据库不能合并或跨库建外键。当前共享环境和真实 PostgreSQL 尚未验收。

## 行为契约

- Better Auth 提供访客会话、邮箱密码注册/登录、邮箱 OTP 注册验证、邮箱 OTP 免密登录、邮箱 OTP 密码重置和改密。验证码为 6 位，5 分钟过期，最多校验 3 次，数据库中只保存哈希；OTP 请求由 Gateway 限流。新注册账户须验证邮箱才能登录。更改邮箱仍沿用旧邮箱确认后再验证新邮箱的邮件链接流程。
- 已验证用户变更邮箱时，先确认旧邮箱，再验证新邮箱；验证完成前旧邮箱仍有效。账户删除继续关闭，等待 Backend 注销/资源清理账本实现。
- 共享模式使用数据库限流；本地开发使用进程内限流。OTP 请求与验证也受限流保护；两种情况下都不得将客户端声明当作可信主体。
- 没有有效会话访问 `/api/*` 返回 `401`；认证或 Backend 不可用时失败关闭。运维配置类路由和整库备份/恢复路由由 Gateway 拒绝普通账户访问；Backend 也拒绝带用户主体的备份请求。
- 私人 Web 请求携带的 `X-Expected-User-Id` 与当前 Session 不一致时返回 `409`、`detail.code=ACCOUNT_CHANGED`；Web 丢弃旧工作区并重新核验 Session 与 Backend identity，不会在新 Cookie 下自动重放旧写请求。
- 拒绝非白名单 Origin；默认拒绝缺少 Origin 的写请求。Backend 代理使用显式请求头 allowlist，仅传业务需要的内容协商、Range、幂等键和上传批次头；丢弃客户端凭据、Origin、代理头和伪造的 `X-NB-*` 身份头，再注入 HMAC 主体、类型、时间戳和签名。
- SSE 逐块直通并设置 `Accept-Encoding: identity`，避免代理缓冲流式响应；浏览器断开、请求上传中止时会 Abort 上游请求，避免无用任务继续占用资源。

## 当前限制和验证边界

- 匿名用户可从有效匿名 Session 发起短期认领授权；Gateway 已有授权表、outbox schema、原子消费/outbox 服务和签名重试投递器，Backend 已有签名事件 inbox 与认领账本。目标预览/确认 HTTP 流程、完整资源 manifest、认领 Worker/对账与源会话完成处置尚未接通，不能执行完整数据认领。注销/匿名过期清理和任务停止账本也尚未实现；匿名用户不提供邮箱绑定或密码修改入口。
- Gateway 集成测试只使用专用 `GATEWAY_AUTH_TEST_DATABASE_URL` PostgreSQL 数据库和注入的假邮件发送器，不访问阿里云。真实收件箱投递与共享部署故障恢复仍需单独验收。
- 打包 Electron 的 Cookie、深链、会话恢复和完整用户旅程仍需在实际安装包中验证。

```powershell
npm test
```
