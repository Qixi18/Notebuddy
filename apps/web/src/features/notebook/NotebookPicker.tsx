import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../../api'
import './NotebookPicker.css'

type Book = { id: string; title: string }
type PickerProps = {
  courseName: string
  currentId: string
  onSelect: (id: string) => void
} & ({ books: Book[]; courseId?: never } | { courseId: string; books?: never })

export function NotebookPicker({ courseName, currentId, onSelect, courseId, books }: PickerProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [mode, setMode] = useState<'hover' | 'click'>()
  const [directory, setDirectory] = useState<Book[]>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const open = Boolean(mode)
  const options = books ?? directory
  const title = books?.find(book => book.id === currentId)?.title ?? courseName
  const label = `${courseName}的笔记本目录`

  useEffect(() => {
    if (!open || !courseId) return
    let active = true
    setFailed(false)
    setDirectory(undefined)
    void api.listNotebooks(courseId).then(items => {
      if (active) setDirectory(items.filter(book => book.course_id === courseId))
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [courseId, open, retry])

  useLayoutEffect(() => {
    if (!open) return
    function position() {
      if (!trigger.current || !popup.current) return
      const rect = trigger.current.getBoundingClientRect()
      const panel = popup.current
      const width = document.body.clientWidth || window.innerWidth
      const below = window.innerHeight - rect.bottom
      const above = below < Math.min(340, panel.scrollHeight + 22) && rect.top > below
      panel.style.maxHeight = `${Math.min(340, (above ? rect.top : below) - 18)}px`
      panel.style.left = `${Math.max(10, Math.min(rect.left, width - panel.offsetWidth - 10))}px`
      panel.style.top = `${above ? rect.top - panel.offsetHeight - 6 : rect.bottom + 6}px`
    }
    position()
    if (mode === 'click') {
      const panel = popup.current
      const selected = panel?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      const target = selected ?? panel?.querySelector('button')
      target?.focus({ preventScroll: true })
      selected?.scrollIntoView?.({ block: 'nearest' })
    }
    function dismiss(event: Event) {
      const node = event.target as Node
      if (!trigger.current?.contains(node) && !popup.current?.contains(node)) setMode(undefined)
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      setMode(undefined)
      if (mode === 'click') trigger.current?.focus()
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [mode, open, options, failed])

  useEffect(() => () => clearTimeout(closeTimer.current), [])
  function leave() {
    clearTimeout(closeTimer.current)
    if (mode === 'hover') closeTimer.current = setTimeout(() => setMode(undefined), 200)
  }

  function moveFocus(event: KeyboardEvent) {
    const items = Array.from(popup.current?.querySelectorAll('button') ?? [])
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const positions: Record<string, number> = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: (current + items.length - 1) % items.length,
      Home: 0, End: items.length - 1,
    }
    if (event.key === 'Tab') {
      setMode(undefined)
      trigger.current?.focus()
    } else if (event.key in positions) {
      event.preventDefault()
      items[positions[event.key]].focus()
    }
  }

  return <>
    <button ref={trigger} type="button" className={books ? 'book-picker home-book-picker' : 'book-picker course-book-picker'}
      aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      title={books ? title : undefined}
      onMouseEnter={() => {
        clearTimeout(closeTimer.current)
        if (courseId && !open) setMode('hover')
      }}
      onMouseLeave={leave}
      onClick={() => { clearTimeout(closeTimer.current); setMode(mode === 'click' ? undefined : 'click') }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setMode('click')
        }
      }}>
      {books && <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="3" width="16" height="18" rx="3" /><path d="M8 3v18M12 8h4" />
      </svg>}
      <span>{title}</span>
      <svg className="book-picker-arrow" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && createPortal(<div ref={popup} className="book-picker-menu" id={menuId} role="menu" aria-label={label}
      onMouseEnter={() => clearTimeout(closeTimer.current)} onMouseLeave={leave} onKeyDown={moveFocus}>
      <div className="book-picker-heading">{courseName}</div>
      {failed ? <button type="button" role="menuitem" onClick={() => setRetry(value => value + 1)}>读取失败，点击重试</button>
        : !options ? <p role="status">正在读取笔记本…</p>
        : !options.length ? <p role="status">暂无笔记本</p>
        : options.map(book => <button type="button" role="menuitemradio" key={book.id}
          aria-checked={book.id === currentId} tabIndex={-1}
          onClick={() => {
            setMode(undefined)
            trigger.current?.focus()
            if (book.id !== currentId) onSelect(book.id)
          }}>
          <span>{book.title}</span>
          {book.id === currentId && <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg>}
        </button>)}
    </div>, document.body)}
  </>
}
