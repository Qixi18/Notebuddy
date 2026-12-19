import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import type { Course } from '../../types'

export type ScopePick =
  | { kind: 'global' }
  | { kind: 'course'; courseId: string }
  | { kind: 'notebook'; courseId: string; notebookId: string }

/**
 * 悬浮坞顶栏的总范围选择器：一级「全局 + 各课程」，悬浮课程异步展开该课程的笔记作为二级。
 * 只读展示与选择，不持有范围状态——选中结果交给调用方决定如何进入该范围。
 */
export function ScopePicker({ courses, current, notebookTitle, onPick, disabled }: {
  courses: Course[]
  /** 当前范围，用于按钮文案与高亮 */
  current: ScopePick
  /** 当前笔记本标题，notebook 档显示在按钮上以精确到具体笔记 */
  notebookTitle?: string
  onPick: (pick: ScopePick) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [hoverCourse, setHoverCourse] = useState<string | null>(null)
  const [notebooks, setNotebooks] = useState<Record<string, { id: string; title: string }[] | null>>({})
  const rootRef = useRef<HTMLDivElement>(null)
  const hoverTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!open) { setHoverCourse(null); return }
    function onDocClick(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => () => window.clearTimeout(hoverTimer.current), [])

  /* 悬浮 200ms 再加载，避免鼠标划过时打一堆请求；已加载的直接用缓存 */
  function enterCourse(courseId: string) {
    window.clearTimeout(hoverTimer.current)
    setHoverCourse(courseId)
    if (notebooks[courseId] != null) return
    hoverTimer.current = window.setTimeout(() => {
      void api.listNotebooks(courseId)
        .then((items) => setNotebooks((cache) => ({ ...cache, [courseId]: items.map((item) => ({ id: item.id, title: item.title })) })))
        .catch(() => setNotebooks((cache) => ({ ...cache, [courseId]: null })))
    }, 200)
  }

  const courseLabel = current.kind === 'global' ? undefined : courses.find((item) => item.id === current.courseId)?.name
  const label = current.kind === 'global'
    ? '全局可查'
    : current.kind === 'notebook'
      ? (notebookTitle ? `${courseLabel ? `${courseLabel} · ` : ''}${notebookTitle}` : courseLabel ?? '选择笔记本')
      : courseLabel ?? '选择范围'

  function pick(next: ScopePick) {
    setOpen(false)
    setHoverCourse(null)
    onPick(next)
  }

  return (
    <div className="scope-picker" ref={rootRef} onKeyDown={event => {
      if (!open || event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      rootRef.current?.querySelector<HTMLButtonElement>('.scope-picker-trigger')?.focus()
    }}>
      <button type="button" className="scope-picker-trigger" disabled={disabled}
        onClick={() => setOpen((value) => !value)} aria-haspopup="menu" aria-expanded={open} aria-label="选择范围">
        <span>{label}</span><span className="scope-picker-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="scope-picker-menu" role="menu">
          <button type="button" role="menuitemradio" aria-checked={current.kind === 'global'}
            className={`scope-picker-option${current.kind === 'global' ? ' is-active' : ''}`}
            onClick={() => pick({ kind: 'global' })}>
            全局可查<small>跨所有课程检索</small>
          </button>
          <div className="scope-picker-group-label">课程</div>
          {courses.map((course) => {
            const active = current.kind === 'course' && current.courseId === course.id
            const items = notebooks[course.id]
            return (
              <div key={course.id} className="scope-picker-course"
                onMouseEnter={() => enterCourse(course.id)}
                onMouseLeave={event => {
                  if (!event.currentTarget.contains(document.activeElement)) setHoverCourse(id => id === course.id ? null : id)
                }}>
                <button type="button" role="menuitemradio" aria-checked={active}
                  className={`scope-picker-option${active ? ' is-active' : ''}`}
                  onClick={() => pick({ kind: 'course', courseId: course.id })}>
                  {course.name}
                </button>
                <button type="button" className="scope-expand" aria-label={`查看${course.name}的笔记`}
                  aria-expanded={hoverCourse === course.id} disabled={disabled}
                  onClick={() => enterCourse(course.id)}>笔记</button>
                {hoverCourse === course.id && (
                  <div className="scope-picker-submenu" role="menu">
                    <div className="scope-picker-group-label">笔记</div>
                    {items === undefined ? <div className="scope-picker-tip">加载中…</div>
                      : items === null ? <button type="button" className="scope-picker-tip" onClick={() => enterCourse(course.id)}>笔记加载失败，重试</button>
                      : items.length === 0 ? <div className="scope-picker-tip">该课程暂无笔记</div>
                      : items.map((note) => {
                        const noteActive = current.kind === 'notebook' && current.notebookId === note.id
                        return (
                          <button key={note.id} type="button" role="menuitemradio" aria-checked={noteActive}
                            className={`scope-picker-option${noteActive ? ' is-active' : ''}`}
                            onClick={() => pick({ kind: 'notebook', courseId: course.id, notebookId: note.id })}>
                            {note.title}
                          </button>
                        )
                      })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
