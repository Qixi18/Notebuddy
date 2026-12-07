import { app, BrowserWindow, ipcMain, protocol, session, shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { shouldClearAuthCookie } from './authCookiePolicy'

/**
 * 桌面外壳的来源与安全边界（ADR-0018）。
 *
 * 生产环境不再用 `file://` 加载页面，而是注册特权协议 `app://notebuddy`：
 * 该来源是 standard + secure，因此 history 路由、Cookie、localStorage 与
 * 会话分区都能正常工作；`file://` 下这三者全部不可用。
 *
 * 开发期仍可通过 `NOTEBOOK_DESKTOP_DEV_URL` 加载 Vite 页面。
 */

const APP_SCHEME = 'app'
const APP_HOST = 'notebuddy'
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`
const DEEP_LINK_SCHEME = 'notebuddy'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
}

// 必须在 app ready 之前调用。
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

function webDistDir(): string {
  const configured = process.env.NOTEBOOK_WEB_DIST
  if (configured) return path.resolve(configured)
  if (app.isPackaged) return path.join(process.resourcesPath, 'web-dist')
  return path.resolve(__dirname, '..', '..', 'web', 'dist')
}

function apiBase(): string {
  return (process.env.NOTEBOOK_API_BASE ?? 'http://127.0.0.1:8080').replace(/\/+$/, '')
}

function contentType(file: string): string {
  return MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

function contentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    // Vite 产物把样式内联到 <style>，需要允许内联样式；不放行内联脚本。
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${apiBase()}`,
    "font-src 'self' data:",
    `connect-src 'self' ${apiBase()}`,
    `frame-src 'self' blob: ${apiBase()}`,
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')
}

async function serveAppRequest(request: Request): Promise<Response> {
  const dist = webDistDir()
  const url = new URL(request.url)
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
  const resolved = path.resolve(dist, relative || 'index.html')
  // 拒绝穿越到产物目录之外。
  if (resolved !== dist && !resolved.startsWith(dist + path.sep)) {
    return new Response('Forbidden', { status: 403 })
  }
  let target = path.join(dist, 'index.html')
  try {
    const stat = await fs.stat(resolved)
    if (stat.isFile()) target = resolved
  } catch {
    // SPA 回退：未知路径交给前端路由处理。
  }
  try {
    const body = await fs.readFile(target)
    const isHtml = target.toLowerCase().endsWith('.html')
    const headers: Record<string, string> = {
      'Content-Type': contentType(target),
      'Cache-Control': isHtml ? 'no-store' : 'public, max-age=3600',
    }
    if (isHtml) headers['Content-Security-Policy'] = contentSecurityPolicy()
    return new Response(body, { headers })
  } catch {
    return new Response('Not Found', { status: 404 })
  }
}

let mainWindow: BrowserWindow | null = null
const pendingDeepLinks: string[] = []

function focusMainWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
}

function handleDeepLink(url: string): void {
  // 冷启动时窗口尚未加载；先缓存认证回调，首屏 ready 后再交给渲染层。
  if (!mainWindow || mainWindow.webContents.isLoading()) {
    pendingDeepLinks.push(url)
    return
  }
  mainWindow.webContents.send('nb:deep-link', url)
  focusMainWindow()
}

function deliverPendingDeepLinks(): void {
  if (!mainWindow || mainWindow.webContents.isLoading()) return
  for (const url of pendingDeepLinks.splice(0)) {
    mainWindow.webContents.send('nb:deep-link', url)
  }
}

function hardenNavigation(window: BrowserWindow): void {
  const allowed = [APP_ORIGIN]
  const devUrl = process.env.NOTEBOOK_DESKTOP_DEV_URL
  if (devUrl) {
    try {
      allowed.push(new URL(devUrl).origin)
    } catch {
      // 非法的开发地址不进入白名单。
    }
  }
  window.webContents.on('will-navigate', (event, url) => {
    if (!allowed.some((origin) => url.startsWith(origin))) event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#f6f7fb',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
      // 渲染层据此解析 API 基址（ADR-0018 决定 3）；沙箱 preload 读 process.argv。
      additionalArguments: [`--nb-api-base=${apiBase()}`],
    },
  })
  mainWindow = window
  hardenNavigation(window)
  window.webContents.once('did-finish-load', deliverPendingDeepLinks)

  const devUrl = process.env.NOTEBOOK_DESKTOP_DEV_URL
  if (devUrl) {
    void window.loadURL(devUrl)
  } else {
    void window.loadURL(`${APP_ORIGIN}/`)
  }

  if (process.env.NOTEBOOK_SMOKE_OUT) {
    // 打包产物验收用：把真实来源与一次真实 API 调用结果写到文件后立即退出。
    window.webContents.once('did-finish-load', () => {
      void window.webContents
        .executeJavaScript(`(async () => {
          const base = window.__NB_API_BASE__ ?? ''
          let health = null
          let healthError = null
          try {
            const res = await fetch(base + '/healthz')
            health = res.status
          } catch (error) {
            healthError = String(error)
          }
          return { origin: location.origin, title: document.title, health, healthError }
        })()`)
        .then(async (result: { origin: string; title: string; health: number | null; healthError: string | null }) => {
          const payload = {
            ...result,
            expectedOrigin: APP_ORIGIN,
            packaged: app.isPackaged,
          }
          await fs.writeFile(process.env.NOTEBOOK_SMOKE_OUT as string, JSON.stringify(payload))
          const ok = result.origin === APP_ORIGIN && result.health === 200
          app.exit(ok ? 0 : 1)
        })
        .catch(async (error: unknown) => {
          await fs.writeFile(
            process.env.NOTEBOOK_SMOKE_OUT as string,
            JSON.stringify({ error: String(error) }),
          )
          app.exit(2)
        })
    })
  }

  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const link = argv.find((arg) => arg.startsWith(`${DEEP_LINK_SCHEME}://`))
    if (link) handleDeepLink(link)
    focusMainWindow()
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLink(url)
  })

  void app.whenReady().then(() => {
    for (const link of process.argv.filter((arg) => arg.startsWith('notebuddy://'))) {
      pendingDeepLinks.push(link)
    }
    if (!process.env.NOTEBOOK_DESKTOP_DEV_URL) {
      session.defaultSession.protocol.handle(APP_SCHEME, serveAppRequest)
    }
    ipcMain.handle('nb:runtime', () => ({
      platform: process.platform,
      version: app.getVersion(),
      apiBase: apiBase(),
      origin: APP_ORIGIN,
      packaged: app.isPackaged,
    }))
    ipcMain.handle('nb:clear-auth-session', async () => {
      const authOrigin = new URL(apiBase()).origin
      // Remove only the Better Auth session cookies. Clearing every cookie on
      // the origin (the previous behaviour) also dropped the pending
      // `nb_claim_authorization` cookie and cancelled in-flight account claims.
      const cookies = await session.defaultSession.cookies.get({ url: authOrigin })
      for (const cookie of cookies) {
        if (!shouldClearAuthCookie(cookie.name)) continue
        await session.defaultSession.cookies.remove(authOrigin, cookie.name)
      }
      await session.defaultSession.clearCache()
    })
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
