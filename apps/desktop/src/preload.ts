import { contextBridge, ipcRenderer } from 'electron'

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
  /** 深链回调（如 notebuddy://auth/callback）；认证落地后由渲染层消费。 */
  onDeepLink: (listener: (url: string) => void): void => {
    ipcRenderer.on('nb:deep-link', (_event, url: string) => listener(url))
  },
}

contextBridge.exposeInMainWorld('noteBuddyDesktop', desktopApi)
