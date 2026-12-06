/**
 * API 基址解析（ADR-0018 决定 3）。
 *
 * Web 在浏览器中与后端同源（Vite 代理或网关），基址为空字符串。
 * 桌面端渲染进程来源是 `app://notebuddy`，与后端不同源，主进程通过
 * `additionalArguments` 注入 `--nb-api-base=...`，preload 再暴露到
 * `window.__NB_API_BASE__`。
 *
 * 注意：`<img>`/`<iframe>` 等 DOM 属性不会经过本模块的 `request()`，
 * 所有裸媒体 URL 也必须显式调用 `withApiBase()`。
 */

declare global {
  interface Window {
    __NB_API_BASE__?: string
    noteBuddyDesktop?: {
      onDeepLink: (listener: (url: string) => void) => void
      clearAuthSession: () => Promise<void>
    }
  }
}

/** 当前 API 基址；空字符串表示同源。 */
export function apiBase(): string {
  if (typeof window === 'undefined') return ''
  const injected = window.__NB_API_BASE__
  return typeof injected === 'string' ? injected.replace(/\/+$/, '') : ''
}

/** 把根相对路径拼到 API 基址上；绝对 URL 或空基址原样返回。 */
export function withApiBase(path: string): string {
  const base = apiBase()
  if (!base || !path.startsWith('/')) return path
  return `${base}${path}`
}

/** 统一请求层入口用：只处理字符串路径，其余原样透传。 */
export function resolveRequestInput(input: RequestInfo | URL): RequestInfo | URL {
  return typeof input === 'string' ? withApiBase(input) : input
}
