import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'

type NotebookAction = {
  label: string
  run: () => void
  disabled?: boolean
  group?: string
  shortcut?: string
}

export function NotebookActionsMenu({ actions }: { actions: NotebookAction[] }) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const focusLast = useRef(false)

  function enabledItems() {
    return Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  }

  useEffect(() => {
    if (!open) return
    const items = enabledItems()
    const item = focusLast.current ? items.at(-1) : items[0]
    item?.focus({ preventScroll: true })
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function closeAndFocusTrigger() {
    triggerRef.current?.focus({ preventScroll: true })
    setOpen(false)
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const items = enabledItems()
    const index = items.findIndex((item) => item === document.activeElement)
    let target: HTMLButtonElement | undefined
    if (event.key === 'ArrowDown') target = items[(index + 1) % items.length]
    else if (event.key === 'ArrowUp') target = items[(index - 1 + items.length) % items.length]
    else if (event.key === 'Home') target = items[0]
    else if (event.key === 'End') target = items.at(-1)
    else return
    event.preventDefault()
    target?.focus()
  }

  return <div className="notebook-document-more" ref={containerRef}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeAndFocusTrigger()
      }
    }}>
    <button type="button" className="notebook-document-more-trigger" ref={triggerRef}
      aria-label="更多笔记操作" title="更多笔记操作" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      onClick={() => { focusLast.current = false; setOpen((current) => !current) }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          focusLast.current = event.key === 'ArrowUp'
          const items = enabledItems()
          if (open) (focusLast.current ? items.at(-1) : items[0])?.focus()
          else setOpen(true)
        }
      }}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="5" cy="12" r="1.75" /><circle cx="12" cy="12" r="1.75" /><circle cx="19" cy="12" r="1.75" />
      </svg>
    </button>
    {open && <div className="notebook-document-more-menu" id={menuId} role="menu" aria-label="笔记操作"
      ref={menuRef} onKeyDown={moveFocus}>
      {actions.map(({ label, run, disabled, group, shortcut }, index) => {
        const previousGroup = index > 0 ? actions[index - 1]?.group : undefined
        const showGroupDivider = Boolean(group && group !== previousGroup)
        return (
          <div key={label} className="notebook-document-more-item">
            {showGroupDivider && (
              <div className="notebook-document-more-group" aria-hidden="true">
                {group}
              </div>
            )}
            <button type="button" role="menuitem" tabIndex={-1} disabled={disabled} onClick={() => {
              closeAndFocusTrigger()
              run()
            }}>
              <span>{label}</span>
              {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
            </button>
          </div>
        )
      })}
    </div>}
  </div>
}
