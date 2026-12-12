import { useEffect, useRef, useState } from 'react'

/**
 * 顶栏的会话标题：展示当前会话名，点击切换成输入框可重命名。
 * Enter 保存、Esc 取消、失焦保存；空标题或失败时还原。
 */
export function ConversationTitle({ title, canEdit, onRename }: {
  title: string
  canEdit: boolean
  onRename: (title: string) => Promise<boolean> | boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(title)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (!editing) setDraft(title) }, [title, editing])
  useEffect(() => { if (editing) inputRef.current?.select() }, [editing])

  async function commit() {
    const next = draft.trim()
    setEditing(false)
    if (!next || next === title) { setDraft(title); return }
    const ok = await onRename(next)
    if (!ok) setDraft(title)
  }

  if (!canEdit) return <h2 className="workspace-title">{title}</h2>
  if (!editing) {
    return (
      <h2
        className="workspace-title workspace-title-editable"
        role="button"
        tabIndex={0}
        title="点击重命名会话"
        onClick={() => setEditing(true)}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setEditing(true) } }}
      >
        {title}
      </h2>
    )
  }
  return (
    <input
      ref={inputRef}
      className="workspace-title-input"
      aria-label="会话标题"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); void commit() }
        else if (event.key === 'Escape') { event.preventDefault(); setDraft(title); setEditing(false) }
      }}
    />
  )
}
