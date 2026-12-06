# DEV-005：桌面稳定来源、协议处理器与打包配置

## 任务与基线

- 日期：2026-12-06
- 需求/背景：[ADR-0018](../../../architecture-decisions/ADR-0018-desktop-origin-packaging.md) 决定 1/4/5/7/8。
- 验收目标：打包路径不再使用 `file://`；渲染进程获得稳定来源；具备深链与受控 IPC；
  打包配置齐全，且能在真实 Electron 运行时中证明来源。
- 修改等级：L2（桌面外壳；不改后端、正文、迁移）。
- 分支与起始 SHA：`feat/auth-database` @ `8fa5183`
- ADR：ADR-0018（Proposed）

## 方案与实现

- `apps/desktop/src/main.ts`：
  - 注册特权协议 `app://notebuddy`（`standard`/`secure`/`supportFetchAPI`/`corsEnabled`），
    `session.defaultSession.protocol.handle` 服务 Web 构建产物；
  - SPA 回退：未知路径返回 `index.html`，使 history 路由可用；
  - 路径穿越防护（解析结果必须位于产物目录内）；
  - HTML 响应注入 CSP，`connect-src` 含 `NOTEBOOK_API_BASE`；
  - 单实例锁 + `notebuddy://` 深链（Windows `second-instance` / macOS `open-url`）；
  - 导航加固：`will-navigate` 白名单、`setWindowOpenHandler` 一律 deny 并交系统浏览器；
  - 受控 IPC `nb:runtime`；`NOTEBOOK_SMOKE_OUT` 冒烟钩子（写出来源后退出，供脚本断言）。
- `apps/desktop/src/preload.ts`：只暴露 `{ platform, getRuntime(), onDeepLink() }`。
- `apps/desktop/electron-builder.yml`（新增）：NSIS 目标、`extraResources` 带入 `../web/dist`、
  `protocols` 注册 `notebuddy`、`asar` + `asarUnpack` preload。
- `apps/desktop/package.json`：新增 `dist` / `dist:dir` 脚本；`electron-builder` 入 devDependencies。
- `apps/desktop/package-lock.json`：由 `npm install` 更新。
- 数据库/迁移/API/schema：无。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| 主进程编译 | `npx tsc -p tsconfig.json` | exit 0；`dist/main.js` 7.3 KB、`dist/preload.js` 600 B | — |
| 依赖安装 | `npm install --save-dev electron-builder` | 新增 249 包，exit 0 | npm 11 提示 electron/winstaller 安装脚本未批准；现有二进制可用 |
| **真实运行时来源** | `electron .` + `NOTEBOOK_SMOKE_OUT=<file>` | **exit 0**；`{"origin":"app://notebuddy","title":"NoteBuddy · 课程知识笔记","expectedOrigin":"app://notebuddy","packaged":false}` | **未打包**：electron-builder 打包被网络阻断（见下） |
| 静态基线重算 | `phase1_baseline.py` / `--check` | 桌面检查 **5 PASS / 2 FAIL**（原 7 FAIL），无漂移 | 静态判定 |

**打包失败证据（被动失败 2 次，按断路器停止）**：

```
npm run dist:dir  → ⨯ connect ETIMEDOUT 57.155.223.240:443  (electron-builder 下载构建工具)
重试（ELECTRON_BUILDER_BINARIES_MIRROR=npmmirror）→ 同样 ETIMEDOUT，exit 1
```

已排除：不是本地配置错误（`--dir` 已进入 packaging 阶段）；不是缺少 electron（
`node_modules/electron/dist/electron.exe` 存在且可运行）。
未排除/未尝试：企业代理、其它镜像、离线二进制缓存。

**环境事实（复现要点）**：本机 shell 中存在 `ELECTRON_RUN_AS_NODE=1`，会让 `electron`
按 Node 执行（表现为 `require('electron')` 返回路径字符串、`protocol` 为 undefined）。
运行 Electron 前必须清除该变量。

## 结果与交接

- 已完成：稳定来源、SPA 回退、导航加固、深链、受控 IPC、打包配置、真实运行时来源证据。
- 遗留问题/风险：
  1. **打包产物未生成**（网络阻断），因此 Gate 4 的“打包版”证据仍缺；`--dir` 仍待重试。
  2. **`http.ts` 尚未读取注入的 API 基址**：`app://` 下 `/api/v1/...` 会被 SPA 回退成
     `index.html`，接口不可用。这是下一个必须做的改动。
  3. **后端 CORS 未包含桌面来源**；网关同源方案落地前跨源请求会被拒。
  4. CSP 未在真实浏览器流程中验收（仅注入，未做资源加载回归）。
- 下一步：Web 层读取 `apiBase`（`http.ts`、SSE、裸媒体 URL），随后补 CORS 或转同源网关。
- 最终分支与 SHA：`feat/auth-database` @ 本提交
- PR：无
- 提交状态：已提交（本地）
