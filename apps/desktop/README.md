# NoteBuddy Desktop

Electron 复用 `apps/web` 界面。开发时加载 Vite；生产模式以 `app://notebuddy` 加载构建产物。主进程使用 `contextIsolation`、关闭 `nodeIntegration`、启用沙箱；preload 只暴露运行信息、认证会话清理和深链回调。实现见 `src/main.ts`、`src/preload.ts`。

先按根目录 [README](../../README.md) 启动 Gateway、Backend 和 Worker。开发窗口在 `apps/desktop` 中运行：

```powershell
$env:NOTEBOOK_DESKTOP_DEV_URL = 'http://127.0.0.1:5173'
npm run dev
```

生产预览或安装包需先在 `apps/web` 执行 `npm run build`，再在本目录执行 `npm run start`、`npm run dist:dir` 或 `npm run dist`。`electron-builder.yml` 配置 Windows NSIS 和 Web 资源打包。安装包登录、Cookie、深链和 API 连通尚需实际验收。Desktop 不自动启动或打包 PostgreSQL、Gateway、Backend、Worker，也不内置 API 密钥；正式发行还需处理签名。

## 分发许可证核验

`electron-builder` 的 Windows 目录打包会保留 Electron 与 Chromium 的许可证；本轮 `npm run dist:dir` 产物已核对 `LICENSE.electron.txt`、`LICENSES.chromium.html`。`web-dist` 含字体等第三方资源，但未见独立的 Web 运行依赖许可证清单。正式分发前应核对 Web 字体、KaTeX 等资源及 JS 依赖的通知要求，并在实际 NSIS 安装包中验证归属文件；锁文件的 `license` 字段不能替代随包通知。本轮没有执行 NSIS 安装包构建或安装验收。
