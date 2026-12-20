import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { authApi, type AuthSession } from '../features/auth/authApi'
import { useAccountAvatar } from '../features/auth/avatarStore'

import { readSidebarQuote } from '../features/navigation/sidebarQuote'
import { footerNavItems, primaryNavItems, resolveActiveNav, type SidebarNavId } from '../features/navigation/sidebarNav'

import './app-shell-polish.css'

function SidebarIcon({ id, fallback }: { id: SidebarNavId; fallback: string }) {
  if (id === 'forest') return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 5 12l3 2-5 6 4 3h10l4-3-5-6 3-2-7-9ZM12 23v6M23 12l-3 4 2 2-2 3 2 3h6l2-3-3-3 2-2-6-4ZM25 24v5"/></svg>
  if (id === 'recycle') return <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 9h22M12 9V5h8v4M8 9l1 19h14l1-19M13 14v9M19 14v9"/></svg>
  return <span aria-hidden="true">{fallback}</span>
}

export function AppSidebar({
  collapsed,
  onCollapsedChange,
  onNavigate,
  onPrefetch,
  onCreateCourse,
  onCreateNote,
}: {
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  onNavigate: (id: SidebarNavId) => void
  onPrefetch?: (id: SidebarNavId) => void
  onCreateCourse: () => void
  onCreateNote: () => void
}) {
  const location = useLocation()
  const activeNav = resolveActiveNav(location.pathname)
  const [session, setSession] = useState<AuthSession | null>(null)
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null)
  const accountAvatar = useAccountAvatar(session?.user.isAnonymous ? null : session?.user.id)
  useEffect(() => {
    let active = true
    const refresh = () => { void authApi.session().then(value => { if (active) setSession(value) }).catch(() => {}) }
    refresh()
    window.addEventListener('notebuddy:profile-changed', refresh)
    return () => { active = false; window.removeEventListener('notebuddy:profile-changed', refresh) }
  }, [])
  const [quote, setQuote] = useState(readSidebarQuote)
  const [createOpen, setCreateOpen] = useState(false)
  const createAreaRef = useRef<HTMLDivElement>(null)


  useEffect(() => {
    const refreshQuote = () => setQuote(readSidebarQuote())
    window.addEventListener('notebuddy-settings-changed', refreshQuote)
    window.addEventListener('storage', refreshQuote)
    return () => {
      window.removeEventListener('notebuddy-settings-changed', refreshQuote)
      window.removeEventListener('storage', refreshQuote)
    }
  }, [])
  useEffect(() => {
    if (!createOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (!createAreaRef.current?.contains(event.target as Node)) setCreateOpen(false)
    }
    const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setCreateOpen(false) }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeEscape)
    }
  }, [createOpen])

  return (
    <aside className="app-sidebar">
      <div className="sidebar-header">
        <button className="brand-lockup" onClick={() => onNavigate('home')} onPointerEnter={() => onPrefetch?.('home')} onFocus={() => onPrefetch?.('home')} aria-label="返回首页" title={collapsed ? '返回首页' : undefined}>
          <span className="brand-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.7 3.8c-7 .3-12.4 2.4-14.6 6.8-1.5 3 .1 6.1 3.2 6.4 4.9.5 9.1-4.7 11.4-13.2Z"/><path d="M4.6 21c1.9-5.4 5.3-8.9 10.4-11.8"/></svg></span>
          <span><strong>NoteBuddy</strong><small>课程学习空间</small></span>
        </button>
        <button className="sidebar-collapse-toggle" type="button" aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'} aria-expanded={!collapsed} onClick={() => onCollapsedChange(!collapsed)}>
          <span aria-hidden="true">{collapsed ? '›' : '‹'}</span>
        </button>
      </div>

      <div className="sidebar-create-area" ref={createAreaRef}>
        <button className="sidebar-create-button" type="button" title={collapsed ? '新建' : undefined} aria-expanded={createOpen} aria-controls={createOpen ? 'sidebar-create-menu' : undefined} onClick={() => setCreateOpen((open) => !open)}>
          <span aria-hidden="true">＋</span><span className="sidebar-create-label">新建</span>
        </button>
        {createOpen && <div className="sidebar-create-menu" id="sidebar-create-menu" aria-label="新建内容">
          <button type="button" onClick={() => { setCreateOpen(false); onCreateCourse() }}>新建课程</button>
          <button type="button" onClick={() => { setCreateOpen(false); onCreateNote() }}>新建笔记</button>
        </div>}
      </div>
      <nav className="sidebar-nav" aria-label="主导航">
        {primaryNavItems.map((item) => (
          <button className={`sidebar-link ${activeNav === item.id ? 'sidebar-link-active' : ''}`} key={item.id}
            type="button" aria-label={item.label} aria-current={activeNav === item.id ? 'page' : undefined}
            title={collapsed ? item.label : undefined}
            onPointerEnter={() => onPrefetch?.(item.id)}
            onFocus={() => onPrefetch?.(item.id)}
            onClick={() => onNavigate(item.id)}>
            <span className="sidebar-link-icon" aria-hidden="true"><SidebarIcon id={item.id} fallback={item.icon} /></span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
      {!collapsed && <p className="home-sidebar-quote">{quote}</p>}
      <div className="sidebar-footer">
        {footerNavItems.filter(item => item.id !== 'account').map(item => <button key={item.id} className="sidebar-link" type="button" title={item.label} aria-current={activeNav === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}><span className="sidebar-link-icon"><SidebarIcon id={item.id} fallback={item.icon} /></span><span>{item.label}</span></button>)}
        {footerNavItems.filter(item => item.id === 'account').map((item) => (
          <button className="sidebar-settings-button sidebar-account-button" key={item.id} type="button" onClick={() => onNavigate(item.id)} aria-label={`打开${item.label}`}>
            <span className="sidebar-account-avatar" aria-hidden="true">{accountAvatar && failedAvatar !== accountAvatar && <img src={accountAvatar} alt="" onError={() => setFailedAvatar(accountAvatar)} />}{(!accountAvatar || failedAvatar === accountAvatar) && (session?.user.name?.trim() || '访').slice(0, 1).toUpperCase()}</span><span className="sidebar-settings-label sidebar-account-label"><strong>{session?.user.name || '账户'}</strong><small>{session?.user.isAnonymous ? '访客账户' : '个人账户'}</small></span>
          </button>
        ))}
      </div>
    </aside>
  )
}
