# ADR-0018：桌面来源、打包与认证回调

状态：**Proposed**。本 ADR 只裁决 Electron 外壳的「运行来源 + 打包 + 深链回调 + 凭证通道」；
身份模型见 [ADR-0020](ADR-0020-gateway-auth-boundary.md)，数据库见
[ADR-0019](ADR-0019-postgresql-migration-baseline.md)。技术审查前不实施、不标 Accepted。

## 问题

打包版当前不是“认证未实现”，而是**基础链路不成立**：三个独立缺陷叠加，使打包产物
连一次普通 GET 都发不出去。

1. **没有打包能力**：`apps/desktop/package.json` 无 `build` 段、无 `electron-builder`/
   `electron-forge` 依赖、无安装包脚本；[apps/desktop/README.md](../../apps/desktop/README.md)
   自述“当前版本还没有……制作安装包”。
2. **生产来源是 `file://`**：`apps/desktop/src/main.ts:31` 用 `loadFile()`，渲染进程 origin
   为不透明（opaque）。
3. **资源与路由假设了 HTTP origin**：web 构建未设 `base`（`apps/web/vite.config.ts`），
   产物资源为根绝对路径；前端路由用 `createBrowserRouter`（history 模式，
   `apps/web/src/main.tsx`）；API 调用一律根相对 `/api/v1/...`（`apps/web/src/api/http.ts:1-2`
   及全仓调用点）。三者叠加后，`file://` 下资源解析到磁盘根、API 解析为 `file:///api/v1/...`、
   history 路由无法刷新。

## 现状证据（`feat/auth-database` @ `b562980`）

由 [第一阶段桌面可运行性检查](../../docs/development/phase1/desktop-runnability.md) 生成，
7 项静态检查**全部 FAIL**：

| 检查项 | 证据 | 后果 |
| --- | --- | --- |
| 打包/安装包配置 | 无 `build`、无 builder/forge；scripts 仅 `build:main`/`dev`/`start` | Gate 4 的“打包产物”无法验收 |
| Web 构建 base | `vite.config.ts` 未设 `base` | 资源为根绝对路径 |
| 生产加载方式 | `main.ts:31` `loadFile(getWebEntry())` | origin 为 `file://` |
| 前端路由模式 | `createBrowserRouter` | `file://` 下 history 不可用 |
| API 基址 | 根相对 `/api/v1/...` | 解析为 `file:///api/v1/...` |
| 后端 CORS | `apps/backend/app/main.py:35` 仅 `localhost`/`127.0.0.1:5173` | 换来源后仍需改同源策略 |
| 受控 IPC/凭证通道 | 无 `ipcMain`；`preload.ts:3-6` 仅暴露 `platform`/`version` | 无主进程会话与回调落点 |

补充事实：窗口已具备 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`
（`main.ts:19-24`），这是有利基础；缺的是来源、协议、IPC 与打包，而不是隔离配置。

## 备选方案

| 方案 | 稳定 origin | Cookie/分区 | 深链回调 | 攻击面 | 改动量 |
| --- | --- | --- | --- | --- | --- |
| **A. 自定义特权协议 `app://`** | 有 | 可分区 | 可配 `notebuddy://` | 小（仅本进程协议处理器） | 中 |
| B. 主进程内置 loopback HTTP 服务 | 有（`http://127.0.0.1:port`） | 可分区 | 可配 | 中（本机任意进程可访问该端口） | 中 |
| C. 直接加载远程 `https://` 站点 | 有 | 可分区 | 走 https 回调 | 大（外壳作用弱化） | 小但偏离“桌面应用” |

## 决定

1. **采用方案 A**：注册 `app://notebuddy` 为 privileged scheme（`standard`、`secure`、
   `supportFetchAPI`、`corsEnabled`），用 `protocol.handle` 服务 `apps/web/dist`。
2. web 构建设 `base: './'`，使产物在不同 origin 下均可解析；来源稳定后路由保持 history 模式。
3. **API 基址由主进程注入**：渲染层通过 `window.__NB_API_BASE__` 取得 gateway 地址，
   `src/api/http.ts` 统一读取；默认同源，开发期仍由 Vite 代理。
4. **认证回调**：`notebuddy://auth/callback` + `app.setAsDefaultProtocolClient` +
   `requestSingleInstanceLock` + `second-instance`（Windows）/`open-url`（macOS）。
5. **凭证存放**：main 进程用 `safeStorage.encryptString` 保存会话令牌；`preload.ts` 只暴露
   白名单 IPC（`auth:getToken` / `auth:setToken` / `auth:clear`）。
6. **会话分区**：正式账户与游客使用不同 `session.fromPartition('persist:notebuddy-*')`；
   注销时清分区、`clearStorageData` 与凭证。
7. **导航加固**：`will-navigate` 只允许 `app://notebuddy` 与 gateway 源；`setWindowOpenHandler`
   一律 deny 并交系统浏览器。此项必须在暴露令牌 IPC **之前**生效。
8. **打包**：引入 `electron-builder`，输出 NSIS 安装包；`files` 显式包含 web 构建产物；
   `asar: true`；安装器负责协议注册。
9. **CSP**：在协议响应头注入，禁止 `unsafe-eval` 与远程脚本。

## 依赖与边界

- 依赖 [ADR-0020](ADR-0020-gateway-auth-boundary.md) 的 gateway 地址与回调契约先确定；
- 依赖 [ADR-0019](ADR-0019-postgresql-migration-baseline.md) 的认证表迁移线；
- 不修改后端业务代码、正文/CAS、迁移或 Worker。

## 兼容与回滚

- 开发期继续支持 `NOTEBOOK_DESKTOP_DEV_URL` 加载 Vite，不受本决策影响。
- 若 `app://` 不可行（例如某 API 在非 http 协议下受限），回滚到方案 B：只需改 `main.ts`
  的协议/来源层；`base: './'` 与 API 基址注入对两种方案都成立。

## 验证

- 在**打包产物**中（非 Vite 窗口）断言 `location.origin === 'app://notebuddy'`；
- 跑通：健康检查、登录、上传、SSE 流式、刷新保持会话、注销清分区；
- 断言 `will-navigate` 与 `setWindowOpenHandler` 拦截生效；
- 断言卸载后协议注册项被清理（或明确残留）。

## 风险

- Windows 协议注册写注册表，卸载残留可能让系统误判；
- 无代码签名会触发 SmartScreen，影响分发；
- `app://` 下相对 URL 与 `fetch` 行为需实测，不能只按文档推断；
- 打包产物依赖 web dist 与 gateway 地址，发布顺序必须先 gateway 后桌面。

## 待裁决参数

代码签名与自动更新、目标平台（是否仅 Windows）、API 是否固定为 loopback、
安装器是否需要静默安装与企业分发。
