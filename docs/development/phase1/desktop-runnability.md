# 第一阶段 · 桌面可运行性（静态证据）

> 由 `scripts/qa/phase1_baseline.py` 生成。这是**静态**判定，不等于已运行打包版；
> 真实运行证据需在打包产物上单独登记。

FAIL 项：**6** / 7

| 检查项 | 状态 | 证据 | 后果 |
| --- | --- | --- | --- |
| 打包/安装包配置 | **FAIL** | apps/desktop/package.json: build=缺失, electron-builder/forge=缺失；scripts=['build:main', 'dev', 'start'] | 无打包产物，Gate 4 的「Electron 打包版」无法验收 |
| Web 构建 base 路径 | **PASS** | apps/web/vite.config.ts 未设置 base（默认 '/'） | dist/index.html 资源为根绝对路径，file:// 下解析到磁盘根 |
| 生产加载方式与来源 | **FAIL** | apps/desktop/src/main.ts:31 loadFile(getWebEntry()) → 渲染进程来源为 file:// | file:// 的 origin 为不透明(OPAQUE)，Cookie/存储分区/回调均不可用 |
| 前端路由模式 | **FAIL** | createBrowserRouter 出现在 main.tsx（history 模式） | file:// 下无法用 history 路由，刷新/深链会失败 |
| API 基址 | **FAIL** | apps/web/src/api/http.ts 直接 fetch(input) 且全仓调用使用根相对 /api/v1/... | file:// 下 /api/v1 解析为 file:///api/v1，请求必然失败 |
| 后端 CORS 是否覆盖桌面来源 | **FAIL** | apps/backend/app/main.py allow_origins=['http://localhost:5173', 'http://127.0.0.1:5173'] | 即使换成自定义协议来源，也必须先改 CORS/同源策略 |
| 受控 IPC 与凭证通道 | **FAIL** | ipcMain 出现于 无；preload 只暴露 ['noteBuddyDesktop'] | 无主进程会话存储与回调通道，正式账户流程无处落地 |

## 含义

当前打包路径不是「认证未验证」，而是**基础链路不成立**：`file://` 来源 + 根相对 API +
history 路由三者叠加，使打包版连一次普通 GET 都无法发出。

第一阶段必须先由 Spike + ADR 裁决来源方案（自定义协议 / 受控本地服务 / 官方集成），
再把打包配置写进第一阶段文件树；否则第二阶段「双端最小接入」与 Gate 4 无法达标。
