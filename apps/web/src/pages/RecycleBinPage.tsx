import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { ApiError } from '../api/http'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { COURSE_NOTEBOOK_LIMIT_ERROR } from '../features/notebook/capacity'
import type { Course } from '../types'
import type { DeletedNotebookSummary } from '../api/courses'

type Target = { kind: 'course' | 'notebook'; id: string; name: string }
const date = (value?: string | null) => value ? new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }) : '时间未知'

export function RecycleBinPage() {
  const [courses, setCourses] = useState<Course[]>([])
  const [notebooks, setNotebooks] = useState<DeletedNotebookSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [restoreWithoutCourseId, setRestoreWithoutCourseId] = useState<string>()
  const [purgeTarget, setPurgeTarget] = useState<Target>()
  const [purgeError, setPurgeError] = useState<string>()
  const purgeInFlight = useRef(false)
  const purgeTrigger = useRef<HTMLButtonElement>(null)

  async function load() {
    setLoading(true)
    setError(undefined)
    try {
      const [nextCourses, nextNotebooks] = await Promise.all([api.listDeletedCourses(), api.listDeletedNotebooks()])
      setCourses(nextCourses)
      setNotebooks(nextNotebooks)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取失败') }
    finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])

  async function restore(kind: Target['kind'], id: string, courseId?: string | null) {
    if (busy || purgeTarget) return
    setBusy(id)
    setRestoreWithoutCourseId(undefined)
    try {
      if (kind === 'course') await api.restoreCourse(id)
      else await api.restoreDeletedNotebook(id, courseId ?? null)
      await load()
    } catch (cause) {
      if (kind === 'notebook' && courseId && cause instanceof ApiError && cause.code === COURSE_NOTEBOOK_LIMIT_ERROR) {
        setRestoreWithoutCourseId(id)
        setError('原课程已满。可以先腾出名额，或把这本笔记恢复到未分类。')
      } else setError(cause instanceof Error ? cause.message : '恢复失败')
    }
    finally { setBusy(undefined) }
  }

  async function purge() {
    if (!purgeTarget || busy || purgeInFlight.current) return
    const { id, kind } = purgeTarget
    purgeInFlight.current = true
    setBusy(id)
    setPurgeError(undefined)
    try {
      if (kind === 'course') {
        await api.permanentlyDeleteCourse(id)
        setCourses(current => current.filter(course => course.id !== id))
      } else {
        await api.permanentlyDeleteNotebook(id)
        setNotebooks(current => current.filter(notebook => notebook.id !== id))
      }
      setPurgeTarget(undefined)
    } catch (cause) { setPurgeError(cause instanceof Error ? cause.message : '彻底删除失败') }
    finally { purgeInFlight.current = false; setBusy(undefined) }
  }

  function cancelPurge() {
    if (purgeInFlight.current) return
    setPurgeTarget(undefined)
    purgeTrigger.current?.focus({ preventScroll: true })
  }

  const actions = (item: Target, courseId?: string | null) => <div className="recycle-actions">
    <button type="button" className="recycle-restore" disabled={Boolean(busy)} onClick={() => void restore(item.kind, item.id, courseId)}>{busy === item.id ? '处理中…' : '恢复'}</button>
    {restoreWithoutCourseId === item.id && <button type="button" className="recycle-restore" disabled={Boolean(busy)}
      onClick={() => void restore('notebook', item.id, null)}>恢复到未分类</button>}
    <button type="button" className="recycle-purge" disabled={Boolean(busy)} onClick={event => {
      if (purgeTarget) return
      purgeTrigger.current = event.currentTarget
      setPurgeError(undefined)
      setPurgeTarget(item)
    }}>彻底删除</button>
  </div>

  return <main className="recycle-page page-enter" aria-labelledby="recycle-title">
    <header className="recycle-heading">
      <div>
        <h1 id="recycle-title">回收站</h1>
        <p>误删的课程和笔记会保留在这里，可随时恢复或彻底清除。</p>
      </div>
      <Link className="secondary-button link-button" to="/courses">返回课程</Link>
    </header>

    {error && <div className="recycle-error" role="alert">{error}<button type="button" onClick={() => void load()}>重新读取</button></div>}

    {loading ? <p className="recycle-state" role="status">正在读取回收站…</p> : courses.length === 0 && notebooks.length === 0 ? (
      <div className="recycle-empty">
        <span aria-hidden="true">✓</span>
        <h2>回收站是空的</h2>
        <p>移除的课程和笔记会显示在这里。</p>
      </div>
    ) : (
      <>
        {courses.length > 0 && (
          <section className="recycle-section" aria-labelledby="recycle-courses-title">
            <div className="recycle-section-heading"><h2 id="recycle-courses-title">课程</h2><span className="recycle-count" aria-label={`${courses.length} 门`}>{courses.length}</span></div>
            <div className="recycle-list">
              {courses.map(course => (
                <article className="recycle-row" key={course.id}>
                  <span className="recycle-item-icon" aria-hidden="true">▦</span>
                  <div className="recycle-item-copy"><h3>{course.name}</h3><p>删除于 {date(course.deleted_at)}</p></div>
                  {actions({ kind: 'course', id: course.id, name: course.name })}
                </article>
              ))}
            </div>
          </section>
        )}
        {notebooks.length > 0 && (
          <section className="recycle-section" aria-labelledby="recycle-notebooks-title">
            <div className="recycle-section-heading"><h2 id="recycle-notebooks-title">笔记</h2><span className="recycle-count" aria-label={`${notebooks.length} 篇`}>{notebooks.length}</span></div>
            <div className="recycle-list">
              {notebooks.map(book => (
                <article className="recycle-row" key={book.id}>
                  <span className="recycle-item-icon" aria-hidden="true">▤</span>
                  <div className="recycle-item-copy"><h3>{book.title}</h3><p>{book.course_id ? '课程笔记' : '未分类笔记'} · 删除于 {date(book.deleted_at)}</p></div>
                  {actions({ kind: 'notebook', id: book.id, name: book.title }, book.course_id)}
                </article>
              ))}
            </div>
          </section>
        )}
        <p className="recycle-note">彻底删除无法撤销；删除课程不会同时删除已独立存放的笔记。</p>
      </>
    )}
    {purgeTarget && createPortal(<ConfirmDialog
      eyebrow="回收站"
      title={`彻底删除“${purgeTarget.name}”？`}
      description={purgeTarget.kind === 'notebook' ? '将永久删除笔记及其独占资料。此操作无法撤销。' : '将永久删除这门课程。此操作无法撤销。'}
      confirmLabel="确认彻底删除"
      pendingLabel="正在彻底删除…"
      tone="danger"
      pending={busy === purgeTarget.id}
      error={purgeError}
      onCancel={cancelPurge}
      onConfirm={() => void purge()}
    />, document.body)}
  </main>
}
