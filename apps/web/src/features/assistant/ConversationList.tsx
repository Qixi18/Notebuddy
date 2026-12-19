import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import { api } from '../../api'
import type { ConversationMessageHit } from '../../api/conversations'
import type { Conversation, Course } from '../../types'
import { conversationTime, conversationTimeLabel, groupConversations } from '../conversation/conversationGroups'
import {
  ConversationContextMenu,
  RenameConversationDialog,
  type ConversationMenuState,
} from './ConversationContextMenu'

function GlobeIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.6 2.7 2.6 14.3 0 17M12 3.5c-2.6 2.7-2.6 14.3 0 17" />
    </svg>
  )
}

function NoteIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 3.5h7l4.5 4.5v12.5H7z" />
      <path d="M14 3.5V8h4.5M10 12h5M10 15.5h5" />
    </svg>
  )
}

function MoreDotsIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  )
}

/**
 * 会话标题：平时省略号截断；鼠标悬浮且确实溢出时，自动向尾部滚动把标题看全。
 * 溢出量纯 CSS 拿不到，只能量：量完写进 --nb-marquee-shift 交给 CSS 动画，
 * 悬浮期间在「原位 → 末尾 → 原位」之间往复，离开即回位。
 */
function ConversationTitle({ text }: { text: string }) {
  const outerRef = useRef<HTMLSpanElement>(null)
  const innerRef = useRef<HTMLSpanElement>(null)
  const [marquee, setMarquee] = useState<{ shift: number; seconds: number } | null>(null)

  function start() {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return
    const overflow = inner.scrollWidth - outer.clientWidth
    /* 没溢出就别滚，省得白白加动画 */
    if (overflow <= 2) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    /* 距离越远给越长时间，保证阅读速度大致恒定 */
    setMarquee({ shift: overflow, seconds: Math.min(7, Math.max(2.4, overflow / 22)) })
  }

  function stop() {
    setMarquee(null)
  }

  return (
    <span ref={outerRef} className="workspace-conv-title" onMouseEnter={start} onMouseLeave={stop}>
      <span
        ref={innerRef}
        className={`workspace-conv-title-text${marquee ? ' is-marqueeing' : ''}`}
        style={marquee ? ({
          '--nb-marquee-shift': `${marquee.shift}px`,
          animationDuration: `${marquee.seconds}s`,
        } as CSSProperties) : undefined}
      >
        {text}
      </span>
    </span>
  )
}

/**
 * 左栏历史：扁平时间分组（今天 / 昨天 / 更早），消除多层课程/笔记树嵌套。
 * 仅对跨课程（全局）或旧版锁定笔记会话附一个轻量角标，普通课程对话保持单行清爽展示。
 */
export function ConversationList({ notebookId, conversations, conversationId, busy, error, onSelect, onAutoTitle, onRename, onDelete }: {
  notebookId?: string
  conversations: Conversation[]
  courses?: Course[]
  conversationId?: string
  busy: boolean
  /** 最近一次操作（重命名/删除）的失败原因，用于在对话框内显示 */
  error?: string
  onSelect: (id: string) => void
  onAutoTitle?: (id: string) => Promise<boolean>
  onRename: (id: string, title: string) => Promise<boolean>
  onDelete: (id: string) => Promise<boolean>
}) {
  const groups = useMemo(() => {
    const visible = conversations.filter((item) => notebookId
      ? item.scope === 'notebook' && item.notebook_id === notebookId
      : item.scope !== 'notebook' && Boolean(item.course_id))
    return groupConversations(visible)
  }, [conversations, notebookId])
  const [menu, setMenu] = useState<ConversationMenuState>(null)
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState<string>()

  if (groups.length === 0) {
    return <p className="workspace-conv-empty">还没有历史会话，提问后会自动保存。</p>
  }

  function requestRename(id: string, title: string) {
    setMenu(null)
    setActionError(undefined)
    setRenameTarget({ id, title })
  }

  function requestDelete() {
    setActionError(undefined)
    setMenu((current) => current && { ...current, mode: 'delete' })
  }

  /* 失败时保留对话框并把原因显示出来，避免「点了没反应」 */
  async function confirmRename(title: string) {
    if (!renameTarget) return
    setSaving(true)
    setActionError(undefined)
    const ok = await onRename(renameTarget.id, title)
    setSaving(false)
    if (ok) setRenameTarget(null)
    else setActionError(error || '重命名失败，请检查后端服务后重试。')
  }

  async function confirmAutoTitle(id: string) {
    if (!onAutoTitle || saving) return
    setSaving(true)
    setActionError(undefined)
    const ok = await onAutoTitle(id)
    setSaving(false)
    if (ok) setMenu(null)
    else setActionError(error || 'AI 自动命名失败，请稍后重试。')
  }

  async function confirmDelete() {
    if (menu?.mode !== 'delete' || saving) return
    setSaving(true)
    setActionError(undefined)
    const ok = await onDelete(menu.id)
    setSaving(false)
    if (ok) setMenu(null)
    else setActionError(error || '删除失败，请检查后端服务后重试。')
  }

  function renderItem(item: Conversation) {
    const active = item.id === conversationId
    const actionOpen = menu?.id === item.id
    const isGlobal = item.scope === 'global' || (!item.scope && item.default_scope === 'global')
    const isLegacyNote = item.scope === 'note' && Boolean(item.note_id)
    function openMenu(anchor: HTMLButtonElement) {
      if (busy || saving) return
      setActionError(undefined)
      setMenu({ anchor, id: item.id, title: item.title, mode: 'menu' })
    }
    return (
      <div className="workspace-conv-row" key={item.id}>
        <button
          type="button"
          className={`workspace-conv-item${active ? ' is-active' : ''}`}
          aria-current={active ? 'true' : undefined}
          disabled={busy || saving}
          onClick={() => { setMenu(null); onSelect(item.id) }}
          onContextMenu={(event) => { event.preventDefault(); openMenu(event.currentTarget) }}
        >
          <span className="workspace-conv-main">
            <ConversationTitle text={item.title || '未命名会话'} />
            {(isGlobal || isLegacyNote) && (
              <span className="workspace-conv-badge">
                {isGlobal ? <><GlobeIcon /><span>全局</span></> : <><NoteIcon /><span>{item.note_title || '锁定笔记'}</span></>}
              </span>
            )}
          </span>
          <span className="workspace-conv-time">{conversationTimeLabel(item)}</span>
        </button>
        <button
          type="button"
          className="workspace-conv-more"
          aria-label={`“${item.title || '未命名会话'}”的会话操作`}
          aria-haspopup={actionOpen && menu.mode === 'delete' ? 'dialog' : 'menu'}
          aria-expanded={actionOpen}
          disabled={busy || saving}
          onClick={(event) => { if (actionOpen) setMenu(null); else openMenu(event.currentTarget) }}
        ><MoreDotsIcon /></button>
      </div>
    )
  }

  return (
    <>
      <nav className="workspace-conv" aria-label="会话历史">
      {groups.map((group) => (
        <section className="workspace-conv-section" key={group.key}>
          <h3 className="workspace-conv-group-label">{group.label}</h3>
          <div className="workspace-conv-group-list">
            {group.items.map(renderItem)}
          </div>
        </section>
      ))}
      </nav>

      <ConversationContextMenu
        state={menu}
        saving={saving}
        error={actionError}
        onClose={() => setMenu(null)}
        onAutoTitle={onAutoTitle ? (id) => void confirmAutoTitle(id) : undefined}
        onRename={requestRename}
        onDelete={requestDelete}
        onConfirm={() => void confirmDelete()}
      />
      <RenameConversationDialog
        open={renameTarget !== null}
        initialTitle={renameTarget?.title ?? ''}
        saving={saving}
        error={actionError}
        onSubmit={(title) => void confirmRename(title)}
        onCancel={() => setRenameTarget(null)}
      />
    </>
  )
}

/** 命中片段按关键词二次定位并高亮（大小写不敏感，中文逐字匹配） */
function HighlightedSnippet({ snippet, keyword }: { snippet: string; keyword: string }) {
  const lowered = snippet.toLowerCase()
  const needle = keyword.toLowerCase()
  const parts: Array<{ text: string; hit: boolean }> = []
  let cursor = 0
  while (cursor < snippet.length) {
    const index = lowered.indexOf(needle, cursor)
    if (index < 0 || !needle) {
      parts.push({ text: snippet.slice(cursor), hit: false })
      break
    }
    if (index > cursor) parts.push({ text: snippet.slice(cursor, index), hit: false })
    parts.push({ text: snippet.slice(index, index + needle.length), hit: true })
    cursor = index + needle.length
  }
  return (
    <span className="workspace-palette-snippet">
      {parts.map((part, index) => (part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>))}
    </span>
  )
}

/** Ctrl+K 会话搜索命令面板：两级结果——会话（标题命中，本地过滤）+ 消息（内容命中，后端搜索） */
export function ConversationSearch({ conversations, conversationId, courseId, onSelect, onSelectMessage, onClose }: {
  conversations: Conversation[]
  conversationId?: string
  /** 传入才启用消息全文搜索（P6，课程内） */
  courseId?: string
  onSelect: (id: string) => void
  /** 点消息命中：打开该会话并定位高亮该条消息 */
  onSelectMessage: (conversationId: string, messageId: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ConversationMessageHit[]>([])
  const [hitsLoading, setHitsLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { inputRef.current?.focus() }, [])

  const keyword = query.trim()
  const results = useMemo(() => {
    const sorted = [...conversations].sort((a, b) => conversationTime(b) - conversationTime(a))
    const lowered = keyword.toLowerCase()
    const matched = lowered
      ? sorted.filter((item) => (item.title || '').toLowerCase().includes(lowered))
      : sorted
    return matched.slice(0, 8)
  }, [conversations, keyword])

  /* 消息搜索：300ms 防抖；请求级守门（递增序号）防晚到的旧响应覆盖新结果（v6 P5） */
  const searchSeqRef = useRef(0)
  useEffect(() => {
    if (!courseId || !keyword) { setHits([]); setHitsLoading(false); return }
    setHitsLoading(true)
    const timer = window.setTimeout(() => {
      const requestId = ++searchSeqRef.current
      void api.searchMessages(courseId, keyword)
        .then((items) => { if (searchSeqRef.current === requestId) setHits(items) })
        .catch(() => { if (searchSeqRef.current === requestId) setHits([]) })
        .finally(() => { if (searchSeqRef.current === requestId) setHitsLoading(false) })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [courseId, keyword])

  return (
    <div className="workspace-palette-backdrop" onClick={onClose}>
      <div
        className="workspace-palette"
        role="dialog"
        aria-modal="true"
        aria-label="搜索会话"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索会话标题或消息内容…"
          aria-label="搜索会话标题"
          maxLength={120}
          onKeyDown={(event) => {
            if (event.key === 'Escape') { onClose(); return }
            if (event.key === 'Enter') {
              if (results[0]) { onSelect(results[0].id); onClose(); return }
              if (hits[0]) { onSelectMessage(hits[0].conversation_id, hits[0].message_id); onClose() }
            }
          }}
        />
        {results.length === 0 && hits.length === 0 ? (
          <p className="workspace-palette-empty">
            {!courseId || !keyword ? '没有匹配的会话' : hitsLoading ? '正在搜索消息…' : '没有匹配的会话或消息'}
          </p>
        ) : (
          <div className="workspace-palette-list">
            {results.length > 0 && (
              <>
                <p className="workspace-palette-group">会话</p>
                <ul>
                  {results.map((item) => {
                    const active = item.id === conversationId
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className={active ? 'is-active' : undefined}
                          aria-current={active ? 'true' : undefined}
                          onClick={() => { onSelect(item.id); onClose() }}
                        >
                          <span>{item.title || '未命名会话'}</span>
                          <small>{conversationTimeLabel(item)}</small>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
            {hits.length > 0 && (
              <>
                <p className="workspace-palette-group">消息</p>
                <ul>
                  {hits.map((hit) => (
                    <li key={hit.message_id}>
                      <button
                        type="button"
                        onClick={() => { onSelectMessage(hit.conversation_id, hit.message_id); onClose() }}
                      >
                        <span className="workspace-palette-hit-title">{hit.conversation_title || '未命名会话'}</span>
                        <HighlightedSnippet snippet={hit.snippet} keyword={keyword} />
                        <small>{hit.message_role === 'user' ? '提问' : '回答'}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        <p className="workspace-palette-hint">Enter 打开第一条 · Esc 关闭</p>
      </div>
    </div>
  )
}
