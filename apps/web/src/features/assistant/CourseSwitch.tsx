import { useEffect, useRef, useState } from 'react'

import type { Course } from '../../types'

/**
 * 答疑页顶栏的「切换课程」：只复用 ScopePicker 的视觉样式（scope-picker-*），
 * 行为保持原来的纯切课——点课程交给 onSelect，不做全局/笔记分级、不改范围状态。
 */
export function CourseSwitch({ courses, currentId, onSelect, disabled }: {
  courses: Course[]
  currentId?: string
  onSelect: (id: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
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

  const label = courses.find((item) => item.id === currentId)?.name ?? '选择课程'

  return (
    <div className="scope-picker course-switch" ref={rootRef}>
      <button type="button" className="scope-picker-trigger" disabled={disabled}
        onClick={() => setOpen((value) => !value)} aria-haspopup="true" aria-expanded={open} aria-label="切换课程">
        <span>{label}</span><span className="scope-picker-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="scope-picker-menu" role="menu">
          {courses.map((course) => (
            <button key={course.id} type="button" role="menuitemradio" aria-checked={course.id === currentId}
              className={`scope-picker-option${course.id === currentId ? ' is-active' : ''}`}
              onClick={() => { setOpen(false); onSelect(course.id) }}>
              {course.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
