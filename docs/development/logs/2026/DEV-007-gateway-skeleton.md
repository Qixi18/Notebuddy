# DEV-007：Gateway 骨架（默认拒绝、内部主体注入、流式代理）

## 任务与基线

- 日期：2026-12-06
- 需求/背景：[ADR-0020](../../../architecture-decisions/ADR-0020-gateway-auth-boundary.md) 决定 2/3/4/5/8。
- 验收目标：Gateway 进程可运行；未认证默认拒绝；客户端身份输入一律丢弃并注入服务端签名主体；
  SSE 逐块直通；缺密钥/后端不可用**失败关闭**。
- 修改等级：L2（新增独立进程；不改 Backend、schema、迁移）。
- 分支与起始 SHA：`feat/auth-database` @ `935f6d9`
- ADR：ADR-0020（Proposed）

## 方案与实现

- 新增 `apps/gateway/`（TypeScript + Express 4，`NodeNext`，编译到 `dist/`）：
  - `src/config.ts`：环境校验。`GATEWAY_INTERNAL_SECRET` 缺失或 <16 字符 → **拒绝启动**。
  - `src/identity/resolve.ts`：HMAC-SHA256 主体签名/校验，载荷 `principal.kind.timestamp`，
    时间窗 60s，`timingSafeEqual` 常数时间比较。
  - `src/proxy/backend.ts`：请求头净化（丢弃逐跳头、`Authorization`、`Cookie`、全部 `X-NB-*`）；
    响应头过滤（不透传 `content-encoding`/`content-length`）。
  - `src/main.ts`：Origin 白名单（含 `app://notebuddy`）+ 预检 204；`/healthz` 开放；
    其余请求默认 401；单用户开发模式经 `GATEWAY_SINGLE_USER=true` 显式开启；
    `fetch` + `Readable.fromWeb(...).pipe(res)` 实现不缓冲的流式转发；上游异常 → 503。
- `apps/gateway/README.md`：环境变量、运行方式、行为契约与待办。
- 未改动：Backend、Web、Desktop、数据库、迁移、API schema。

## 验证（真实进程，非静态）

桩后端监听 8091；Gateway 分别以单用户模式（8092）、默认模式（8093）、指向死后端（8094）启动。

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| 依赖安装 | `npm install`（apps/gateway） | 82 包，0 漏洞，exit 0 | — |
| 编译 | `npm run build`（tsc） | exit 0 | — |
| **头部剥离** | `GET /api/v1/echo` 带 `Authorization`/`Cookie`/伪造 `X-NB-Internal-Principal` | 客户端 `authorization=False`、`cookie=False`；伪造主体被替换为 `local-single-user` | 桩后端回声，非真 FastAPI |
| **主体注入** | 同上 | `x-nb-internal-kind=user`、`-timestamp=1796530480`、`-signature` 长 64 | — |
| **SSE 直通** | `GET /api/v1/stream`（后端每 250ms 一帧，共 3 帧） | 收到 3 帧，总耗时 **774ms**（非一次性缓冲） | — |
| **缺密钥失败关闭** | 未设 `GATEWAY_INTERNAL_SECRET` 启动 | `exit=1`，日志：`refusing to start without an internal credential` | — |
| **默认拒绝** | 有密钥、未开单用户模式 | `401` | — |
| 健康检查 | `GET /healthz` | `200 {"status":"ok",...}` | — |
| **Origin 白名单** | `Origin: https://evil.example` | `403` | — |
| 允许来源 | `Origin: app://notebuddy` | `200`，`Access-Control-Allow-Origin: app://notebuddy` | — |
| **后端不可用** | 指向 `127.0.0.1:8099`（无监听） | `503` | — |

## 结果与交接

- 已完成：Gateway 骨架、默认拒绝、内部主体签名、头部净化、流式代理、Origin 白名单、失败关闭。
- 遗留问题/风险：
  1. **Better Auth 未接入**：`GATEWAY_SINGLE_USER` 是显式开发开关，生产必须为 `false`；
     接入后应删除该代码路径。
  2. **Backend 尚未校验内部签名**：直接连 Backend 仍可绕过 Gateway。这是 Gate 1 的核心缺口，
     需要 Backend 侧 `identity` 依赖 + 绑定策略（下一批）。
  3. Gateway 未接入 `scripts/dev.ps1`，Web 仍直连 8000；切换需同步 Vite 代理与文档。
  4. 真 FastAPI 的 multipart/大文件/取消连接未经 Gateway 实测（本轮用桩后端）。
- 下一步：Backend 内部主体校验（`app/core/identity.py` + 全局依赖 + 未分类路由默认拒绝），
  再回头用真 FastAPI 复测代理。
- PR：无
- 提交状态：已提交（本地）
