# 第一阶段 · 桌面可运行性（静态证据）

> 由 `scripts/qa/phase1_baseline.py` 生成。这是**静态**判定，不等于已运行打包版；
> 真实运行证据需在打包产物上单独登记。

FAIL 项：**0** / 7

| 检查项 | 状态 | 证据 | 后果 |
| --- | --- | --- | --- |
| 打包/安装包配置 | **PASS** | electron-builder 依赖=True、dist 脚本=True、electron-builder.yml=True；scripts=['build:main', 'dev', 'dist', 'dist:dir', 'start'] | 无打包配置则 Gate 4 的「Electron 打包版」无法验收 |
| Web 构建 base 路径 | **PASS** | apps/web/vite.config.ts 已设置 base | 根绝对资源路径在非 http 来源下会解析到磁盘根 |
| 生产加载方式与来源 | **PASS** | apps/desktop/src/main.ts: protocol.handle=True、loadFile=False | file:// 的 origin 为不透明(OPAQUE)，Cookie/存储分区/回调均不可用 |
| 前端路由模式 | **PASS** | 协议处理器含 index.html SPA 回退=True | 稳定来源 + 回退后 history 路由可用；缺回退则刷新/深链 404 |
| API 基址可注入 | **PASS** | apps/web/src/api/http.ts 读取外部基址=True；调用仍为根相对 /api/v1/... | app:// 下 /api/v1 会被协议处理器回退成 index.html，接口必然失败 |
| 后端 CORS 是否覆盖桌面来源 | **PASS** | 调用 app.main._cors_origins() → allow_origins=['http://localhost:5173', 'http://127.0.0.1:5173', 'app://notebuddy'] | 跨源请求会被浏览器拒绝；同源网关落地前必须显式放行桌面来源 |
| 受控 IPC 与凭证通道 | **PASS** | ipcMain 出现于 ['apps\\desktop\\src\\main.ts']；preload 暴露 ['noteBuddyDesktop', '__NB_API_BASE__'] | 无主进程会话存储与回调通道，正式账户流程无处落地 |

## 含义

当前打包路径不是「认证未验证」，而是**基础链路不成立**：`file://` 来源 + 根相对 API +
history 路由三者叠加，使打包版连一次普通 GET 都无法发出。

第一阶段必须先由 Spike + ADR 裁决来源方案（自定义协议 / 受控本地服务 / 官方集成），
再把打包配置写进第一阶段文件树；否则第二阶段「双端最小接入」与 Gate 4 无法达标。
