import { studySummary } from '../features/workspace/studyTime'
import { HomeActions, ImportLink } from '../features/home/HomeActions'
import { ResumeReading, RecentKnowledge } from '../features/home/ResumeReading'
import { HomeCourseGrid } from '../features/home/HomeCourseGrid'
import { useHomeDashboard } from '../features/home/useHomeDashboard'
import { authApi } from '../features/auth/authApi'
import { RecentNotebooks } from '../features/home/RecentNotebooks'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useWorkspace } from '../components/AppLayout'
import { Dialog } from '../components/Dialog'
import { api } from '../api'
import { selectHomeCourses } from '../features/workspace/homeCourses'
import type { ForestCourse } from '../features/forest/types'
import { HomeSearch } from '../features/home/HomeSearch'
import { loadCatalog, type CatalogNotebook } from '../features/library/catalogModel'
import { readRecentNotebooks } from '../features/workspace/recentNotebooks'
import './home-workspace.css'

export function HomePage() {
  const { courses, coursesLoading, createCourse } = useWorkspace()
  const navigate = useNavigate()
  const [learning, setLearning] = useState<ForestCourse[]>([])
  const [forestError, setForestError] = useState(false)

  const [notes, setNotes] = useState<CatalogNotebook[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void api
      .getForest()
      .then((r) => {
        if (active) {
          setLearning(selectHomeCourses(r.courses))
          setForestError(false)
        }
      })
      .catch(() => {
        if (active) setForestError(true)
      })
    return () => {
      active = false
    }
  }, [courses, reload])
  const [create, setCreate] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (coursesLoading) return
    let active = true
    setLoading(true)
    void loadCatalog(courses).then((result) => {
      if (!active) return
      setNotes(result.notes)
      setErrors(result.errors)
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [courses, coursesLoading, reload])
  const recent = readRecentNotebooks().flatMap((entry) => {
    const note = notes.find((n) => n.id === entry.notebookId)
    return note ? [{ note, time: entry.openedAt }] : []
  })
  const sorted = [...notes].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
  const list = recent.length ? recent : sorted.map((note) => ({ note, time: Date.parse(note.updated_at) }))
  const visible = list.slice(0, 4)
  const details = useHomeDashboard(
    visible.map((item) => item.note),
    reload,
  )
  const books = visible.map(({ note, time }) => ({
    note,
    time,
    course: courses.find((c) => c.id === note.course_id)?.name ?? '未归类',
    detail: details[note.id],
  }))
  const stats = studySummary()
  const [user, setUser] = useState('')
  useEffect(() => {
    let active = true
    function refresh() {
      void authApi
        .session()
        .then((s) => {
          if (active) setUser(s?.user.isAnonymous ? '' : (s?.user.name.trim() ?? ''))
        })
        .catch(() => {})
    }
    refresh()
    window.addEventListener('notebuddy:profile-changed', refresh)
    return () => {
      active = false
      window.removeEventListener('notebuddy:profile-changed', refresh)
    }
  }, [])
  useEffect(() => {
    const refresh = () => setReload((v) => v + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  return (
    <div className="home-workspace">
      <header className="nb-head">
        <div>
          <h1>今天想学些什么{user ? '，' + user : ''}？</h1>
          <p>
            从资料开始，或接着上次的学习继续。
            {stats.minutes > 0 && (
              <span title="本机当前账户的活跃阅读时间，每天满一分钟计入连续天数">
                今日已读 {stats.minutes} 分钟 · 连续阅读第 {stats.streak} 天 🌿
              </span>
            )}
          </p>
        </div>
        <HomeSearch
          courses={courses}
          onCourse={(id) => navigate('/forest?course=' + encodeURIComponent(id))}
          onNote={(item) =>
            navigate(
              '/courses/' +
                item.course_id +
                '/notebooks/' +
                item.notebook_id +
                (item.block_id ? '?section=' + encodeURIComponent(item.block_id) : ''),
            )
          }
        />
        <ImportLink />
      </header>
      <HomeActions courseId={books[0]?.note.course_id ?? courses[0]?.id} />
      {loading ? (
        <p role="status">正在读取学习空间…</p>
      ) : (
        <>
          <div className="nb-learning">
            <ResumeReading book={books[0]} recent={!!recent.length} />
            <RecentKnowledge books={books} />
          </div>
          <RecentNotebooks books={books.slice(books.length === 4 ? 1 : 0)} recent={!!recent.length} />
        </>
      )}
      <HomeCourseGrid
        courses={courses}
        learning={learning}
        notes={notes}
        opened={new Set(recent.map((r) => r.note.id))}
        onCreate={() => setCreate(true)}
      />
      {forestError && (
        <p role="alert">
          课程状态读取失败。<button onClick={() => setReload((v) => v + 1)}>重试</button>
        </p>
      )}
      {!loading && !forestError && !learning.length && <p>还没有在学课程。可在知识森林中选择。</p>}
      {errors.length > 0 && (
        <p role="alert">
          部分笔记本读取失败。<button onClick={() => setReload((v) => v + 1)}>重试</button>
        </p>
      )}
      {create && (
        <Dialog title="创建课程" description="输入课程名称。" onClose={() => setCreate(false)} busy={busy}>
          <form
            className="botanical-dialog-form"
            onSubmit={async (e) => {
              e.preventDefault()
              if (!name.trim() || busy) return
              setBusy(true)
              try {
                await createCourse(name.trim())
                setCreate(false)
                setName('')
              } catch {
                setError('创建失败，请重试')
              } finally {
                setBusy(false)
              }
            }}
          >
            <label>
              课程名称
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {error && <p role="alert">{error}</p>}
            <button disabled={busy || !name.trim()}>创建课程</button>
          </form>
        </Dialog>
      )}
    </div>
  )
}
