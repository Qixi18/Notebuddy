# NoteBuddy Gateway

唯一公网入口：判定主体 → 注入内部凭据 → 流式转发到 FastAPI（ADR-0020）。

当前状态：**Proposed 实现的骨架**。Better Auth 尚未接入，因此未开启
`GATEWAY_SINGLE_USER` 时所有业务请求一律 **401**（默认拒绝）。

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `GATEWAY_INTERNAL_SECRET` | **是**（≥16 字符） | — | 与 Backend 共享的内部签名密钥；缺失时**拒绝启动** |
| `NOTEBOOK_BACKEND_URL` | 否 | `http://127.0.0.1:8000` | FastAPI 地址 |
| `GATEWAY_PORT` | 否 | `8080` | 监听端口（绑定 `127.0.0.1`） |
| `GATEWAY_ALLOWED_ORIGINS` | 否 | `localhost:5173,127.0.0.1:5173,app://notebuddy` | 逗号分隔；不在列表的 `Origin` 返回 403 |
| `GATEWAY_SINGLE_USER` | 否 | `false` | **仅开发**：认证接入前把请求视为单一本地主体 |

## 运行

```powershell
cd apps\gateway
npm install
npm run build
$env:GATEWAY_INTERNAL_SECRET = '<至少16字符>'
npm start
```

## 行为契约

- **默认拒绝**：无主体 → `401`，不转发、不降级为游客。
- **失败关闭**：缺少内部密钥 → 进程退出码 1；后端不可达 → `503`。
- **头部策略**：丢弃 `Authorization`、`Cookie`、以及客户端自带的全部 `X-NB-*`；
  由 Gateway 注入 `X-NB-Internal-Principal`、`-Kind`、`-Timestamp`、`-Signature`
  （HMAC-SHA256，覆盖 `principal.kind.timestamp`，时间窗 60s）。
- **流式**：SSE 逐块直通不缓冲；`Accept-Encoding: identity` 交给后端，避免压缩破坏流。
- **Origin**：白名单外 403；预检 `OPTIONS` 返回 204。

> 待办（下一阶段）：接入 Better Auth、把 `GATEWAY_SINGLE_USER` 从代码路径中移除、
> Backend 侧校验内部签名并对直连失败关闭。
