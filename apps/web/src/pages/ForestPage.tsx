import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { useWorkspace } from '../components/AppLayout'
import { CurriculumImportPanel } from '../features/forest/CurriculumImportPanel'
import { ForestCoursePanel } from '../features/forest/ForestCoursePanel'
import { ForestCourseSwitcher } from '../features/forest/ForestCourseSwitcher'
import { ForestRelationsPanel } from '../features/forest/ForestRelationsPanel'
import { HomeCoursesDialog } from '../features/forest/HomeCoursesDialog'
import { LeafPreviewProvider } from '../features/home/LeafPreviewProvider'
import { HOME_COURSE_LIMIT } from '../features/workspace/homeCourses'
import { KnowledgeTreeScene, type KnowledgeTreeView } from '../features/tree/KnowledgeTreeScene'
import { NotebookRootMenu } from '../features/notebook/NotebookRootMenu'
import { useNotebookRelations } from '../features/forest/useNotebookRelations'
import { useTreeDirectories } from '../features/forest/useTreeDirectories'
import { readCachedForestCourses, writeCachedForestCourses } from '../features/forest/forestCache'
import { readSceneSnapshot, saveSceneSnapshot } from '../features/tree/snapshot'
import { growthLedger } from '../features/tree/growth/ledger'
import { notebookPath } from '../features/notebook/navigation'
import type { ForestCourse, ForestSearchResult } from '../features/forest/types'
import type { NotebookSection } from '../types'
import '../features/forest/forest.css'
import '../features/forest/forest-polish.css'

export function ForestPage() {
  const navigate = useNavigate()
  const openSettings = useOutletContext<(() => void) | null>()
  const location = useLocation()
  const [query, setQuery] = useSearchParams()
  const { refreshCourses } = useWorkspace()
  const restored = useRef(readSceneSnapshot('forest')).current
  const cachedCourses = readCachedForestCourses()
  const [courses, setCourses] = useState<ForestCourse[]>(() => cachedCourses ?? [])
  const [focusId, setFocusId] = useState(query.get('course') ?? restored?.view?.focusedCourseId)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [root, setRoot] = useState<string>()
  const [dialog, setDialog] = useState<'import' | 'relations'>()
  const [homeOpen, setHomeOpen] = useState(query.get('home') === 'manage')
  const [homeBusy, setHomeBusy] = useState<string>()
  const [homeError, setHomeError] = useState<string>()
  const [loading, setLoading] = useState(() => cachedCourses === undefined)
  const [error, setError] = useState<string>()
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<ForestSearchResult[]>([])
  const [searchError, setSearchError] = useState<string>()
  const [searching, setSearching] = useState(false)
  const queryRelation = query.get('relation') ?? undefined
  const [selectedRelation, setSelectedRelation] = useState(queryRelation)
  const [relationLocation, setRelationLocation] = useState<{ id: string; request: number }>()
  const [pinnedNotes, setPinnedNotes] = useState<string[]>([])
  const directories = useTreeDirectories()
  const vines = useNotebookRelations(directories.trees, directories.settledVersion, directories.watchKey, directories.refresh)
  const { relations } = vines
  const [showVines, setShowVines] = useState(true)
  const visibleDirectories = useCallback((ids: string[]) => directories.watch(ids), [directories.watch])
  const mounted = useRef(true)
  const forestRead = useRef(0)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const reload = useCallback(async () => {
    const read = ++forestRead.current
    void directories.refresh()
    const [forest] = await Promise.allSettled([api.getForest(), vines.refresh()])
    if (!mounted.current || read !== forestRead.current) return
    if (forest.status === 'fulfilled') {
      growthLedger.observeCourses(forest.value.courses.map(course => course.course_id))
      writeCachedForestCourses(forest.value.courses)
      setCourses(forest.value.courses)
    }
    else setError(forest.reason instanceof Error ? forest.reason.message : '森林读取失败')
    setLoading(false)
  }, [directories.refresh, vines.refresh])
  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    const refresh = () => { void reload(); void vines.discoverJobs() }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [reload, vines.discoverJobs])
  useEffect(() => { if (query.get('course')) setFocusId(query.get('course')!) }, [query])
  useEffect(() => {
    if (!queryRelation) return
    setSelectedRelation(queryRelation)
    setRelationLocation(previous => ({ id: queryRelation, request: (previous?.request ?? 0) + 1 }))
  }, [queryRelation])
  useEffect(() => {
    const selected = vines.records.find(relation => relation.id === relationLocation?.id)
    if (selected) directories.load([selected.source_course_id, selected.target_course_id])
  }, [relationLocation, vines.records, directories.load])
  useEffect(() => {
    let active = true
    const text = search.trim()
    setSearchError(undefined)
    if (!text) { setResults([]); setSearching(false); return }
    setSearching(true)
    const timer = setTimeout(() => {
      void api.searchForest(text).then(items => { if (active) { setResults(items); directories.load([...new Set(items.map(item => item.course_id))]) } }).catch((cause: unknown) => { if (active) { setResults([]); setSearchError(cause instanceof Error ? cause.message : '搜索失败') } }).finally(() => { if (active) setSearching(false) })
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [search, directories.load])
  const activeCourseId = courses.some(course => course.course_id === focusId)
    ? focusId
    : (courses.find(course => course.learning_state === 'learning')?.course_id ?? courses[0]?.course_id)
  useEffect(() => {
    if (activeCourseId) directories.load([activeCourseId])
  }, [activeCourseId, directories.load])
  useEffect(() => {
    if (!activeCourseId || !vines.records.length) return
    const linked = vines.records
      .filter(record => record.source_course_id === activeCourseId || record.target_course_id === activeCourseId)
      .flatMap(record => [record.source_course_id, record.target_course_id])
    if (linked.length) directories.load([...new Set(linked)])
  }, [activeCourseId, vines.records, directories.load])
  const focusCourse = courses.find(course => course.course_id === activeCourseId)
  const courseTree = directories.trees.find(tree => tree.course_id === activeCourseId)
  const [panelBookId, setPanelBookId] = useState('')
  const panelBook = courseTree?.notebooks.find(book => book.id === panelBookId) ?? courseTree?.notebooks[0]
  const returnState = { sceneReturn: activeCourseId ? `/forest?course=${encodeURIComponent(activeCourseId)}` : '/forest', sceneEntry: location.key }
  function openNote(courseId: string, notebookId: string, section: Pick<NotebookSection, 'id' | 'material_id' | 'block_id'>) { navigate(notebookPath(courseId, section, undefined, notebookId), { state: returnState }) }
  function focus(id: string) { setFocusId(id); setPinnedNotes([]); directories.load([id]); setQuery({ course: id }, { replace: true }); setSearch('') }
  function jumpToRelatedCourse(targetCourseId: string, relation: { id: string }, targetBlockId?: string | null) {
    setSelectedRelation(relation.id)
    setFocusId(targetCourseId)
    directories.load([targetCourseId])
    setQuery({ course: targetCourseId }, { replace: true })
    setPinnedNotes(targetBlockId ? [targetBlockId] : [])
  }
  const rememberView = (view: KnowledgeTreeView) => saveSceneSnapshot('forest', { view, courseIds: courses.map(course => course.course_id) })
  const homeCount = courses.filter(course => course.learning_state === 'learning').length
  async function toggleHome(course: ForestCourse) {
    if (homeBusy) return
    const active = course.learning_state === 'learning'
    setHomeError(undefined)
    if (!active && homeCount >= HOME_COURSE_LIMIT) {
      setHomeError('首页最多放 3 棵正在学的课程树，请先移出一门课程。')
      setHomeOpen(true)
      return
    }
    setHomeBusy(course.course_id)
    try {
      const next = await api.updateForestCourse(course.course_id, { expected_revision: course.revision, learning_state: active ? 'planned' : 'learning' })
      ++forestRead.current
      setCourses(current => {
        const updated = current.map(row => row.course_id === next.course_id ? next : row)
        writeCachedForestCourses(updated)
        return updated
      })
      void refreshCourses()
    } catch (cause) {
      setHomeError(cause instanceof Error ? cause.message : '首页课程保存失败')
      setHomeOpen(true)
      void reload()
    } finally { setHomeBusy(undefined) }
  }
  const tools = <div className="forest-explore-tools">
    <div className="forest-search"><label>
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.8" /><path d="m10.8 10.8 3 3" /></svg>
      <input aria-label="搜索课程或知识点" placeholder="寻找课程或知识点" value={search} onChange={event => setSearch(event.target.value)} />
    </label>{search.trim() && <div className="forest-search-results" aria-label="搜索结果">
      {courses.filter(course => course.name.toLowerCase().includes(search.toLowerCase())).slice(0, 8).map(course => <button key={course.course_id} onClick={() => focus(course.course_id)}><span>课程</span><strong>{course.name}</strong></button>)}
      {results.map(item => <button key={`${item.notebook_id}:${item.block_id ?? ''}`} onClick={() => navigate(notebookPath(item.course_id, item.block_id ? { id: item.block_id, block_id: item.block_id, material_id: null } : undefined, undefined, item.notebook_id), { state: returnState })}><span>笔记</span><strong>{item.title}</strong><small>{item.course_name} · {item.snippet}</small></button>)}
      {searching && <p role="status">寻找知识点…</p>}{searchError && <p role="alert">{searchError}</p>}
    </div>}</div>
    <div className="forest-legend" aria-label="课程学习状态"><span><i className="forest-state-planned" />未开始</span><span><i className="forest-state-learning" />在学</span><span><i className="forest-state-completed" />已完成</span></div>
    {relations.length > 0 && (
      <button
        type="button"
        className={`forest-vines-toggle${showVines ? ' is-active' : ''}`}
        aria-pressed={showVines}
        onClick={() => setShowVines(value => !value)}
        title={showVines ? '隐藏跨课藤蔓连线' : '显示跨课藤蔓连线'}
      >
        {showVines ? '藤蔓：开' : '藤蔓：关'}
      </button>
    )}
    <button className="forest-home-manage" onClick={() => { setHomeError(undefined); setHomeOpen(true); void reload() }} aria-label={`首页正在学 ${homeCount}/${HOME_COURSE_LIMIT}，管理首页课程`}>首页正在学 <b>{homeCount}/{HOME_COURSE_LIMIT}</b></button>
  </div>
  const bottomControls = (
    <details className="forest-minimap">
      <summary>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 4.2 6 2.8l4 1.4 3.5-1.4v9L10 13.2 6 11.8l-3.5 1.4v-9Z" />
          <path d="M6 2.8v9M10 4.2v9" />
        </svg>
        <span>森林地图 · {courses.length} 门课程</span>
      </summary>
      <div className="forest-course-map">{courses.map(course => <button key={course.course_id} aria-label={`地图定位${course.name}`} onClick={() => focus(course.course_id)}>{course.semester ? `第${course.semester}学期 · ` : ''}{course.name}</button>)}</div>
    </details>
  )
  return <div className="forest-page">
    <header className="forest-header"><div className="forest-heading"><h1>知识森林</h1></div>{tools}<div className="forest-header-actions"><button onClick={() => { setSettingsOpen(true); if (activeCourseId) focus(activeCourseId) }}>课程设置</button><button onClick={() => setDialog('relations')}>跨课藤蔓</button><button className="forest-action" onClick={() => setDialog('import')}>导入培养方案</button></div></header>
    <div className="forest-surface">
      <LeafPreviewProvider relations={vines.records}>
        <KnowledgeTreeScene
          bottomControls={bottomControls}
          bottomCenter={<ForestCourseSwitcher courses={courses} activeCourseId={activeCourseId} onSelect={focus} />}
          courses={courses}
          trees={directories.trees}
          initialView={restored?.view}
          onViewChange={rememberView}
          focusCourseId={activeCourseId}
          onFocusCourse={focus}
          search={search}
          pinnedNoteIds={pinnedNotes}
          relations={showVines ? relations : []}
          selectedRelationId={selectedRelation}
          relationLocation={relationLocation}
          onVisibleCourseIdsChange={visibleDirectories}
          homeBusyCourseId={homeBusy}
          onToggleHome={id => { const course = courses.find(row => row.course_id === id); if (course) void toggleHome(course) }}
          onRoot={setRoot}
          onNotebook={(courseId, notebookId) => navigate(notebookPath(courseId, undefined, undefined, notebookId), { state: returnState })}
          onNote={openNote}
          onRelation={relation => { setSelectedRelation(relation.id); setDialog('relations') }}
          onJumpToCourse={jumpToRelatedCourse}
        />
      </LeafPreviewProvider>
      {loading && <p role="status" className="forest-scene-message">正在打开森林…</p>}
      {(error || vines.error) && <div className="forest-scene-error" role="alert">{error ?? vines.error}<button onClick={() => { setError(undefined); void reload() }}>重新读取</button></div>}
      {Object.keys(directories.errors).length > 0 && <div className="forest-outline-error" role="alert">部分课程目录读取失败<button onClick={() => directories.load(Object.keys(directories.errors))}>重试目录</button></div>}
      {!loading && !courses.length && !error && <div className="forest-scene-empty"><h2>你的森林，从一门课程开始</h2><button className="forest-action" onClick={() => setDialog('import')}>导入培养方案</button><button onClick={() => navigate('/', { state: { openCreateCourse: true } })}>手动创建课程</button></div>}
      {settingsOpen && focusCourse && <div className="forest-settings-wrap"><label>设置课程<select value={activeCourseId} onChange={event => focus(event.target.value)}>{courses.map(course => <option key={course.course_id} value={course.course_id}>{course.name}</option>)}</select></label>
        {courseTree && <label>笔记本<select value={panelBook?.id ?? ''} onChange={event => setPanelBookId(event.target.value)}>{courseTree.notebooks.map(book => <option key={book.id} value={book.id}>{book.title}</option>)}</select></label>}
        <ForestCoursePanel key={`${activeCourseId}:${focusCourse.revision}`} course={focusCourse} book={panelBook} expanded={expanded} onExpand={id => setExpanded(current => current.has(id) ? new Set() : new Set([id]))} onClose={() => setSettingsOpen(false)} onUpdated={next => { ++forestRead.current; setCourses(current => { const updated = current.map(course => course.course_id === next.course_id ? next : course); writeCachedForestCourses(updated); return updated }); void refreshCourses() }} onOpen={section => panelBook && openNote(focusCourse.course_id, panelBook.id, section)} onFit={() => { setSettingsOpen(false); setFocusId(undefined); setTimeout(() => setFocusId(focusCourse.course_id), 0) }} onJob={next => vines.track(focusCourse.course_id, next)} />
      </div>}
    </div>
    {root && <NotebookRootMenu courseId={root} courseName={courses.find(course => course.course_id === root)?.name ?? '课程'} onClose={() => setRoot(undefined)} returnState={returnState} />}
    {homeOpen && <HomeCoursesDialog courses={courses} busyCourseId={homeBusy} error={homeError} onToggle={course => void toggleHome(course)} onClose={() => setHomeOpen(false)} />}
    {dialog === 'relations' && <ForestRelationsPanel relations={vines.records} courses={courses} selectedRelationId={selectedRelation} returnState={returnState}
      onRank={vines.rankPair} relationJobs={vines.jobs} onLocate={relation => {
      setSelectedRelation(relation.id)
      setRelationLocation(previous => ({ id: relation.id, request: (previous?.request ?? 0) + 1 }))
      focus(relation.source_course_id)
      setSettingsOpen(false)
      setDialog(undefined)
    }} onChanged={() => void reload()} onClose={() => setDialog(undefined)} />}
    {dialog === 'import' && <CurriculumImportPanel courses={courses} onConfirmed={() => { void reload(); void refreshCourses() }} onClose={() => setDialog(undefined)}
      onOpenSettings={openSettings ? () => { setDialog(undefined); openSettings() } : undefined} />}
  </div>
}
