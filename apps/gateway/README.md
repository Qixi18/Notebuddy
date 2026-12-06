# NoteBuddy Gateway

唯一公网入口：Better Auth 判定主体 → 注入内部凭据 → 流式转发到 FastAPI（ADR-0020）。

状态：**Proposed 实现**。认证已接入（Better Auth 1.7.29），认证库在开发期用 SQLite；
正式 PostgreSQL 迁移线尚未落地（ADR-0019 决定 7）。

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `GATEWAY_INTERNAL_SECRET` | **是**（≥16 字符） | — | 与 Backend 共享的内部签名密钥；缺失时拒绝启动 |
| `GATEWAY_AUTH_SECRET` | **是**（≥32 字符） | — | Better Auth 会话签名密钥；缺失时拒绝启动 |
| `NOTEBOOK_BACKEND_URL` | 否 | `http://127.0.0.1:8000` | FastAPI 地址 |
| `GATEWAY_PORT` | 否 | `8080` | 监听端口（绑定 `127.0.0.1`） |
| `GATEWAY_ALLOWED_ORIGINS` | 否 | `localhost:5173,127.0.0.1:5173,app://notebuddy` | Origin 白名单，同时作为 Better Auth `trustedOrigins` |
| `GATEWAY_AUTH_DB` | 否 | `.runtime/gateway-auth.sqlite3` | 认证库路径（开发 SQLite） |
| `GATEWAY_AUTH_BASE_URL` | 否 | `http://127.0.0.1:<port>` | Better Auth baseURL |
| `GATEWAY_ALLOW_MISSING_ORIGIN` | 否 | `false` | 是否允许缺失 `Origin` 的写请求（默认拒绝） |
| `GATEWAY_SINGLE_USER` | 否 | `false` | **仅开发**：跳过认证，固定单一本地主体 |

## 运行

```powershell
cd apps\gateway
npm install
npm run build
$env:GATEWAY_INTERNAL_SECRET = '<至少16字符>'
$env:GATEWAY_AUTH_SECRET = '<至少32字符>'
npm start
```

## 行为契约

- **认证**：`/api/auth/*` 由 Better Auth 处理（匿名、邮箱密码、会话、登出）。
- **默认拒绝**：无有效会话访问 `/api/*` → `401`；认证不可用 → `503`；后端不可达 → `503`。
- **Origin 强制**：不在白名单的 `Origin` → `403`；**缺失 `Origin` 的写请求 → `403`**
  （Better Auth 本身会放行缺失 Origin，这里补上，见 ADR-0020 决定 9）。
- **头部策略**：丢弃 `Authorization`、`Cookie`、客户端 `X-NB-*`；注入
  `X-NB-Internal-Principal/-Kind/-Timestamp/-Signature`（HMAC-SHA256，60s 窗口）。
  匿名会话的主体 `kind=anonymous`，正式账户为 `user`。
- **流式**：SSE 逐块直通；`Accept-Encoding: identity`。

## 已知限制

- 认证库是 **SQLite（开发用）**；生产必须切换到 PostgreSQL 并纳入迁移线。
- 匿名源身份在被关联后**保留**（`disableDeleteAnonymousUser: true`），
  真正的“认领迁移”状态机尚未实现。
- 未做限流、邮件验证码、密码找回。
