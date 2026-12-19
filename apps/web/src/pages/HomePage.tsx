import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { useWorkspace, type Feature } from '../components/AppLayout'
import { CourseGate } from '../components/CourseGate'
import { Dialog } from '../components/Dialog'
import { HomeCourseGarden } from '../features/home/HomeCourseGarden'
import { HomeStudyOverview } from '../features/home/HomeStudyOverview'
import { NotebookRootMenu } from '../features/notebook/NotebookRootMenu'
import { ForestRelationsPanel } from '../features/forest/ForestRelationsPanel'
import { useTreeDirectories } from '../features/forest/useTreeDirectories'
import { useNotebookRelations } from '../features/forest/useNotebookRelations'
import { readCachedForestCourses, writeCachedForestCourses } from '../features/forest/forestCache'
import type { ForestCourse, ForestSearchResult } from '../features/forest/types'
import { notebookPath } from '../features/notebook/navigation'
import { selectHomeCourses } from '../features/workspace/homeCourses'
import { HomeSearch } from '../features/home/HomeSearch'
import { growthLedger } from '../features/tree/growth/ledger'
import '../features/forest/forest.css'

export function HomePage() {
  const location = useLocation()
  const state = location.state as { restoreSceneEntry?: string } | null
  return <HomeScene key={state?.restoreSceneEntry ?? location.key} />
}

function HomeScene() {
  const { courses, coursesLoading, createCourse, busy } = useWorkspace()
  const navigate = useNavigate()
  const location = useLocation()
  const state = location.state as { restoreSceneEntry?: string; openCreateCourse?: boolean; pendingFeature?: Feature } | null
  const entry = state?.restoreSceneEntry ?? location.key
  const cachedCourses = readCachedForestCourses()
  const [forestCourses, setForestCourses] = useState<ForestCourse[]>(() => cachedCourses ?? [])
  const [forestLoading, setForestLoading] = useState(() => cachedCourses === undefined)
  const [forestError, setForestError] = useState<string>()
  const [forestReload, setForestReload] = useState(0)
  const [root, setRoot] = useState<string>()
  const [createOpen, setCreateOpen] = useState(Boolean(state?.openCreateCourse))
  const [requestedFeature, setRequestedFeature] = useState(state?.pendingFeature)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string>()
  const directories = useTreeDirectories()
  const vines = useNotebookRelations(directories.trees, directories.settledVersion, directories.watchKey, directories.refresh)
  const [relationsOpen, setRelationsOpen] = useState(false)
  const [selectedRelation, setSelectedRelation] = useState<string>()

  useEffect(() => {
    let active = true
    if (readCachedForestCourses() === undefined) setForestLoading(true)
    setForestError(undefined)
    void api.getForest().then(result => {
      if (active) {
        growthLedger.observeCourses(result.courses.map(course => course.course_id))
        writeCachedForestCourses(result.courses)
        setForestCourses(result.courses)
      }
    }).catch((cause: unknown) => { if (active) setForestError(cause instanceof Error ? cause.message : '课程树读取失败') }).finally(() => { if (active) setForestLoading(false) })
    return () => { active = false }
  }, [courses, forestReload])

  useEffect(() => {
    const refresh = () => {
      setForestReload(value => value + 1)
      void directories.refresh()
      void vines.refresh()
      void vines.discoverJobs()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [directories.refresh, vines.refresh, vines.discoverJobs])
  const visible = selectHomeCourses(forestCourses)
  const returnState = { sceneReturn: '/', sceneEntry: entry }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!name.trim() || creating) return
    setCreating(true); setCreateError(undefined)
    try { navigate(`/courses/${(await createCourse(name.trim())).id}`) }
    catch (cause) { setCreateError(cause instanceof Error ? cause.message : '课程创建失败') }
    finally { setCreating(false) }
  }

  function closeCreate() { setCreateOpen(false); setName(''); setCreateError(undefined) }

  return <div className="home-tree-page home-garden-page">
    <div className="home-canvas">
      <header className="home-garden-header">
        <div className="home-heading"><h1>让知识慢慢生长</h1>{!visible.length && <p>在知识森林选择最多三门正在学的课程，从一片叶子继续今天的学习。</p>}</div>
        <div className="home-header-search">
          <HomeSearch courses={courses} onCourse={id => navigate(`/forest?course=${encodeURIComponent(id)}`)} onNote={(item: ForestSearchResult) => navigate(item.block_id ? `/courses/${item.course_id}/notebooks/${item.notebook_id}?section=${encodeURIComponent(item.block_id)}` : `/courses/${item.course_id}/notebooks/${item.notebook_id}`, { state: returnState })} />
          {vines.records.length > 0 && <button className="home-relations-link" onClick={() => { setSelectedRelation(undefined); setRelationsOpen(true) }}>查看知识关联 ↗</button>}
        </div>
        <div className="home-garden-actions" data-has-courses={visible.length > 0}><Link to="/forest">走进知识森林<span aria-hidden="true"> ↗</span></Link><button onClick={() => setCreateOpen(true)}><span aria-hidden="true">＋ </span>新建课程</button></div>
      </header>
      <div className="home-dashboard-layout">
      <div className="home-tree-surface">
        {visible.length > 0 && <HomeCourseGarden key={entry} courses={visible} trees={directories.trees} onVisibleCourseIdsChange={directories.watch} relations={vines.relations} relationRecords={vines.records}
          onRoot={setRoot} onNotebook={(courseId, notebookId) => navigate(notebookPath(courseId, undefined, undefined, notebookId), { state: returnState })}
          onNote={(courseId, notebookId, section) => navigate(notebookPath(courseId, section, undefined, notebookId), { state: returnState })} selectedRelationId={selectedRelation} onRelation={relation => { setSelectedRelation(relation.id); setRelationsOpen(true) }} />}
        {(coursesLoading || forestLoading) && <p className="forest-scene-message" role="status">正在读取课程…</p>}
        {!coursesLoading && !forestLoading && !forestError && !visible.length && <div className="home-learning-empty"><h2>{courses.length ? '选择你正在学的课程' : '从一门课程开始'}</h2><p>{courses.length ? '从知识森林把课程树放到首页，最多三棵。其他课程随时可以在森林中找到。' : '创建课程，然后从树根新建笔记本并上传第一讲。'}</p>{courses.length ? <Link to="/forest?home=manage">选择首页课程</Link> : <button onClick={() => setCreateOpen(true)}>创建课程</button>}</div>}
      </div>
      {!!visible.length && <HomeStudyOverview courses={visible} trees={directories.trees} errors={directories.errors}
        onRoot={setRoot}
        onNotebook={(courseId, notebookId) => navigate(notebookPath(courseId, undefined, undefined, notebookId), { state: returnState })}
        onRetry={courseId => directories.load([courseId])}
      />}
      </div>
      <footer className="home-garden-footer" aria-label="知识树操作说明"><span><i aria-hidden="true">＋</i><b>根部</b> 添加资料</span><span><i aria-hidden="true">⌁</i><b>主枝</b> 继续阅读</span><span><i aria-hidden="true">❧</i><b>叶子</b> 打开笔记</span><small>鼠标停在叶子上预览知识点，点击进入正文</small></footer>
      {forestError && <p role="alert">{forestError}<button onClick={() => setForestReload(value => value + 1)}>重新读取课程树</button></p>}
      {vines.error && <p role="alert">{vines.error}<button onClick={() => void vines.refresh()}>重试关联</button></p>}
      {Object.keys(directories.errors).length > 0 && <p role="alert">部分课程目录读取失败。<button onClick={() => directories.load(Object.keys(directories.errors))}>重试目录</button></p>}
    </div>

    {relationsOpen && <ForestRelationsPanel relations={vines.records} courses={forestCourses} selectedRelationId={selectedRelation} returnState={returnState}
      onRank={vines.rankPair} relationJobs={vines.jobs} onLocate={relation => navigate(`/forest?relation=${encodeURIComponent(relation.id)}`)}
      onChanged={() => { void vines.refresh(); void directories.refresh() }} onClose={() => setRelationsOpen(false)} />}
    {root && <NotebookRootMenu courseId={root} courseName={courses.find(course => course.id === root)?.name ?? '课程'} onClose={() => setRoot(undefined)} returnState={returnState} />}
    {requestedFeature && <CourseGate feature={requestedFeature} onClose={() => setRequestedFeature(undefined)} />}
    {createOpen && <Dialog title="创建课程" description="为一门课程留下一片生长的空间。首页有空位时，新课程会自动加入。" onClose={closeCreate} busy={creating}>
      <form className="botanical-dialog-form" onSubmit={event => void create(event)}>
        <label>课程名称<input autoFocus required maxLength={120} value={name} placeholder="例如：数字逻辑" disabled={creating} onChange={event => setName(event.target.value)} /></label>
        {createError && <p className="form-error" role="alert">{createError}</p>}
        <div className="botanical-dialog-actions"><button type="button" className="secondary-button" disabled={creating} onClick={closeCreate}>取消</button><button type="submit" className="primary-button" disabled={!name.trim() || creating || busy}>{creating ? '创建中…' : '创建并打开'}</button></div>
      </form>
    </Dialog>}
  </div>
}
