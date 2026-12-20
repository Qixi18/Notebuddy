import { HomeActions } from '../features/home/HomeActions'
import { ReviewShortcut } from '../features/home/ReviewShortcut'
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
  useEffect(() => { let active = true; void api.getForest().then(r => { if (active) { setLearning(selectHomeCourses(r.courses)); setForestError(false) } }).catch(() => { if (active) setForestError(true) }); return () => { active = false } }, [courses, reload])
  const [create, setCreate] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (coursesLoading) return
    let active = true
    setLoading(true)
    void loadCatalog(courses).then(result => {
      if (!active) return
      setNotes(result.notes); setErrors(result.errors); setLoading(false)
    })
    return () => { active = false }
  }, [courses, coursesLoading, reload])
  const recent = readRecentNotebooks().flatMap(entry => {
    const note = notes.find(n => n.id === entry.notebookId)
    return note ? [{ note, time: entry.openedAt }] : []
  })
  const sorted = [...notes].sort((a,b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
  const resume = recent[0]?.note ?? sorted[0]
  const others = recent.length ? recent.slice(1, 6).map(r => r.note) : sorted.slice(1, 6)
  useEffect(() => { const refresh = () => setReload(v => v + 1); window.addEventListener('focus', refresh); return () => window.removeEventListener('focus', refresh) }, [])
  const courseName = (id: string | null) => courses.find(c => c.id === id)?.name ?? '未归类'
  return <div className="home-workspace">
    <header className="home-workspace-header"><div><p className="home-welcome-kicker">NoteBuddy · 学习空间</p><h1>今天想学些什么？</h1><p className="home-welcome-description">从资料开始，或接着上次的学习继续。</p></div>
      <HomeSearch courses={courses} onCourse={id => navigate('/forest?course=' + encodeURIComponent(id))} onNote={item => navigate('/courses/' + item.course_id + '/notebooks/' + item.notebook_id + (item.block_id ? '?section=' + encodeURIComponent(item.block_id) : ''))} />
    </header>
    {loading ? <p role="status">正在读取学习空间…</p> : <>
      <HomeActions note={resume} onAssistant={() => window.dispatchEvent(new CustomEvent('notebuddy:open-assistant'))} />
      <div className="home-content-heading"><div><p className="home-section-kicker">学习记录</p><h2>{recent.length ? '最近打开' : '最近修改'}</h2></div><Link to="/courses">查看笔记库 →</Link></div>
      {resume ? <RecentNotebooks hideHeading notes={[resume, ...others]} recent={Boolean(recent.length)} courseName={courseName} /> : <p className="home-empty">还没有笔记，导入资料即可开始学习。</p>}
      <section className="home-course-section"><div className="workspace-section-heading"><div><p className="home-section-kicker">学习空间</p><h2>我的课程</h2></div><Link to="/courses">全部课程 →</Link></div><div className="home-course-cards">
        {learning.map(c => <Link className="home-course-tile" key={c.course_id} data-course-id={c.course_id} to={'/forest?course=' + encodeURIComponent(c.course_id)}><strong>{c.name}</strong><span>查看课程 →</span></Link>)}
        {forestError && <p role="alert">课程状态读取失败。<button onClick={() => setReload(v => v + 1)}>重试</button></p>}
        </div><Link className="home-manage-link" to="/forest?home=manage">管理在学课程 →</Link>
        {!learning.length && <p>还没有在学课程。可在知识森林中选择。</p>}
      </section>
    </>}
    {!loading && <div className="home-review-row"><ReviewShortcut courseId={resume?.course_id ?? courses[0]?.id} /></div>}
    {errors.length > 0 && <p role="alert">部分笔记本读取失败。<button onClick={() => setReload(v => v + 1)}>重试</button></p>}
    <button className="workspace-create-course" onClick={() => setCreate(true)}>＋ 新建课程</button>
    {create && <Dialog title="创建课程" description="输入课程名称。" onClose={() => setCreate(false)} busy={busy}>
      <form className="botanical-dialog-form" onSubmit={async e => { e.preventDefault(); if (!name.trim() || busy) return; setBusy(true); try { await createCourse(name.trim()); setCreate(false); setName('') } catch { setError('创建失败，请重试') } finally { setBusy(false) } }}>
        <label>课程名称<input autoFocus value={name} onChange={e => setName(e.target.value)} /></label>
        {error && <p role="alert">{error}</p>}<button disabled={busy || !name.trim()}>创建课程</button>
      </form>
    </Dialog>}
  </div>
}
