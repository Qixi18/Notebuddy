export type SidebarNavId =
  | 'review'
  | 'home'
  | 'create'
  | 'courses'
  | 'forest'
  | 'recycle'
  | 'assistant'
  | 'ai-canvas'
  | 'account'

export type SidebarNavItem = {
  id: SidebarNavId
  label: string
  icon: string
}

/** 主导航：数组顺序即侧边栏从上到下的展示顺序。 */
export const primaryNavItems: SidebarNavItem[] = [
  { id: 'home', label: '首页', icon: '⌂' },
  { id: 'courses', label: '课程', icon: '▦' },
  { id: 'review', label: '复习', icon: '◷' },
  { id: 'forest', label: '知识森林', icon: 'forest' },
  { id: 'assistant', label: 'AI 助教', icon: '✧' },
  { id: 'ai-canvas', label: 'AI 画布', icon: '◇' },
]

/** 底部固定区：与主导航用分隔线隔开。 */
export const footerNavItems: SidebarNavItem[] = [
  { id: 'recycle', label: '回收站', icon: 'recycle' },
  { id: 'account', label: '账户', icon: '◎' },
]

/**
 * 当前路由对应的侧边栏项。命令型入口（新建）不会成为当前项。
 * 先判定更具体的路由，否则 /courses/:id/assistant 会同时命中「课程」与「答疑桌宠」。
 */
export function resolveActiveNav(pathname: string): SidebarNavId | undefined {
  if (pathname === '/') return 'home'
  if (pathname === '/forest') return 'forest'
  if (pathname === '/recycle') return 'recycle'
  if (pathname === '/ai-canvas') return 'ai-canvas'
  if (pathname === '/account') return 'account'
  if (pathname.endsWith('/assistant')) return 'assistant'
  if (pathname.startsWith('/notebooks/unbound/')) return 'courses'
  if (pathname === '/courses' || pathname.startsWith('/courses/')) return 'courses'
  return undefined
}
