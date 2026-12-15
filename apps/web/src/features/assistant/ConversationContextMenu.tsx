import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export type ConversationMenuState = {
  anchor: HTMLButtonElement
  id: string
  title: string
  mode: 'menu' | 'delete'
} | null

function positionPanel(anchor: HTMLButtonElement, panel: HTMLDivElement) {
  const row = (anchor.closest('.workspace-conv-row') ?? anchor).getBoundingClientRect()
  const width = document.documentElement.clientWidth || window.innerWidth
  const height = document.documentElement.clientHeight || window.innerHeight
  const margin = 12
  const gap = 6
  const { offsetWidth, offsetHeight } = panel
  const right = row.right + gap
  const left = row.left - offsetWidth - gap
  const side = right + offsetWidth <= width - margin ? right : left >= margin ? left : undefined
  const below = height - row.bottom - gap - margin
  const above = row.top - gap - margin
  const top = side !== undefined ? row.top : below >= offsetHeight || below >= above ? row.bottom + gap : row.top - gap - offsetHeight
  panel.style.left = `${Math.max(margin, Math.min(side ?? row.left, width - offsetWidth - margin))}px`
  panel.style.top = `${Math.max(margin, Math.min(top, height - offsetHeight - margin))}px`
}

export function ConversationContextMenu({ state, saving, error, onClose, onAutoTitle, onRename, onDelete, onConfirm }: {
  state: ConversationMenuState
  saving: boolean
  error?: string
  onClose: () => void
  onAutoTitle?: (id: string) => void
  onRename: (id: string, title: string) => void
  onDelete: () => void
  onConfirm: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const initialFocus = useRef<HTMLButtonElement>(null)

  function closeAndRestore() {
    if (saving) return
    onClose()
    state?.anchor.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!state || !panelRef.current) return
    positionPanel(state.anchor, panelRef.current)
  }, [state, error, saving])

  useEffect(() => { if (state) initialFocus.current?.focus({ preventScroll: true }) }, [state])

  useEffect(() => {
    if (!state) return
    const anchor = state.anchor
    function handlePointerDown(event: MouseEvent) {
      if (!saving && !anchor.contains(event.target as Node) && !panelRef.current?.contains(event.target as Node)) onClose()
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || saving) return
      event.stopPropagation()
      onClose()
      anchor.focus({ preventScroll: true })
    }
    function updatePosition(event: Event) {
      const panel = panelRef.current
      if (!panel || (event.target instanceof Node && panel.contains(event.target))) return
      if (event.type === 'scroll' && !saving) onClose()
      else positionPanel(anchor, panel)
    }
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('scroll', updatePosition, true)
    window.addEventListener('resize', updatePosition)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('scroll', updatePosition, true)
      window.removeEventListener('resize', updatePosition)
    }
  }, [state, saving, onClose])

  if (!state) return null
  const title = state.title || '未命名会话'
  return createPortal(state.mode === 'delete' ? (
    <div className="conversation-action-panel conversation-delete-panel" ref={panelRef} role="dialog" aria-label="删除会话">
      <h3 className="modal-danger-title">删除会话</h3>
      <p className="modal-hint">将永久删除会话 <b>{title}</b> 及其全部问答内容，无法恢复。</p>
      <p className="modal-hint">此操作仅删除会话。</p>
      {error && <p className="modal-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" ref={initialFocus} className="ghost-button" disabled={saving} onClick={closeAndRestore}>取消</button>
        <button type="button" className="danger-button" disabled={saving} onClick={onConfirm}>{saving ? '删除中…' : '确认删除'}</button>
      </div>
    </div>
  ) : (
    <div className="conversation-action-panel context-menu" ref={panelRef} role="menu" aria-label={`${title} 操作菜单`}>
      <div className="context-menu-title" title={title}>{title}</div>
      {onAutoTitle && (
        <button type="button" ref={initialFocus} role="menuitem" disabled={saving} onClick={() => onAutoTitle(state.id)}>
          {saving ? 'AI 命名中…' : 'AI 自动命名'}
        </button>
      )}
      <button type="button" ref={onAutoTitle ? undefined : initialFocus} role="menuitem" disabled={saving} onClick={() => onRename(state.id, state.title)}>重命名</button>
      <button type="button" role="menuitem" className="context-menu-danger" disabled={saving} onClick={onDelete}>删除会话</button>
      {error && <p className="modal-error" role="alert">{error}</p>}
    </div>
  ), document.body)
}

export function RenameConversationDialog({ open, initialTitle, saving, error, onSubmit, onCancel }: {
  open: boolean
  initialTitle: string
  saving: boolean
  /** 上一次提交失败的原因；非空时对话框保持打开并显示，避免「点了没反应」 */
  error?: string
  onSubmit: (title: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initialTitle)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setValue(initialTitle)
      window.setTimeout(() => inputRef.current?.select(), 0)
    }
  }, [open, initialTitle])

  useEffect(() => {
    if (!open) return
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onCancel])

  if (!open) return null
  const trimmed = value.trim()

  return createPortal(
    <div className="modal-backdrop conversation-rename-backdrop" onClick={onCancel} role="presentation">
      <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="重命名会话">
        <h3>重命名会话</h3>
        <p className="modal-hint">改个更好认的名字，方便以后在历史里找回。</p>
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && trimmed && trimmed !== initialTitle) onSubmit(trimmed) }}
          maxLength={300}
          aria-label="会话标题"
        />
        {error && <p className="modal-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="ghost-button" onClick={onCancel}>取消</button>
          <button
            className="primary-button"
            disabled={saving || !trimmed || trimmed === initialTitle}
            onClick={() => onSubmit(trimmed)}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>, document.body,
  )
}
