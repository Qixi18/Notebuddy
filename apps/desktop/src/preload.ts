import { contextBridge, ipcRenderer } from 'electron'

let deepLinkListener: ((url: string) => void) | null = null
const pendingDeepLinks: string[] = []
ipcRenderer.on('nb:deep-link', (_event, url: string) => {
  if (deepLinkListener) deepLinkListener(url)
  else pendingDeepLinks.push(url)
})

/**
 * 渲染层可见的最小桌面能力（ADR-0018）。只暴露白名单方法，
 * 不把 ipcRenderer、Node 或文件系统直接交给页面。
 */

export interface DesktopRuntime {
  platform: string
  version: string
  apiBase: string
  origin: string
  packaged: boolean
}

const desktopApi = {
  platform: process.platform,
  /** 运行环境：版本、API 基址、页面来源。 */
  getRuntime: (): Promise<DesktopRuntime> => ipcRenderer.invoke('nb:runtime'),
  /** 退出或切换账户后清除 Gateway Cookie 与 HTTP 缓存。 */
  clearAuthSession: (): Promise<void> => ipcRenderer.invoke('nb:clear-auth-session'),
  /** 深链回调（如 notebuddy://auth/callback）；认证落地后由渲染层消费。 */
  onDeepLink: (listener: (url: string) => void): void => {
    deepLinkListener = listener
    for (const url of pendingDeepLinks.splice(0)) listener(url)
  },
}

contextBridge.exposeInMainWorld('noteBuddyDesktop', desktopApi)

// 同步暴露给渲染层的 API 基址：请求可能早于任何异步 IPC 返回，必须同步可用。
const API_BASE_ARG = '--nb-api-base='
const injectedApiBase = process.argv
  .find((arg) => arg.startsWith(API_BASE_ARG))
  ?.slice(API_BASE_ARG.length)
if (injectedApiBase) {
  contextBridge.exposeInMainWorld('__NB_API_BASE__', injectedApiBase)
}
