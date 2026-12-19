import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { CourseTree, NotebookRead, SectionRead } from '../../types'
import type { TreeRelation, ForestCourse, NotebookRelation } from '../forest/types'
import { stateLabels } from '../forest/types'
import { notebookGeometry } from '../tree/treeGeometry'
import { NotebookPicker } from '../notebook/NotebookPicker'
import { HomeCourseTree, type HomeLeafPreview } from './HomeCourseTree'
import { StoneCourseTitle } from './StoneCourseTitle'
import { HomeNotePreview } from './HomeNotePreview'
import { LeafPreviewProvider } from './LeafPreviewProvider'
import { HomeCourseVines } from './HomeCourseVines'
import { growthLedger } from '../tree/growth/ledger'
import { useGrowthPlayback, type GrowthAnimations } from '../tree/growth/useGrowthPlayback'
import { hashId } from '../tree/layout'
import { HOME_TREE_GROWTH_TIME_SCALE } from '../tree/growth/timing'
import { getExpectedUserId } from '../../api/http'

type Actions = {
  onRoot: (courseId: string) => void
  onNotebook: (courseId: string, notebookId: string) => void
  onNote: (courseId: string, notebookId: string, section: SectionRead) => void
}
const pickerKey = (ownerId?: string) => ownerId
  ? `notebuddy.user.${encodeURIComponent(ownerId)}.home.notebooks.v1`
  : 'notebuddy.home.notebooks.v1'
const NO_RELATIONS: NotebookRelation[] = []
function readSelectedBooks(key: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([key, item]) => key && typeof item === 'string'))
  } catch { return {} }
}
export function HomeCourseGarden({ courses, trees, relations = [], relationRecords = NO_RELATIONS, selectedRelationId, onRelation = () => {}, onVisibleCourseIdsChange, ...actions }: Actions & {
  courses: ForestCourse[]; trees: CourseTree[]; onVisibleCourseIdsChange?: (ids: string[]) => void
  relations?: TreeRelation[]; relationRecords?: NotebookRelation[]; selectedRelationId?: string; onRelation?: (relation: TreeRelation) => void
}) {
  const [focusedCourse, setFocusedCourse] = useState<string>()
  const current = courses.find(course => course.course_id === focusedCourse) ?? courses[0]
  const selectedStorageKey = pickerKey(getExpectedUserId())
  const grove = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { for (const tree of trees) growthLedger.observeDirectory(tree) }, [trees])
  const courseIds = courses.map(course => course.course_id)
  const growth = useGrowthPlayback(trees, courseIds, courseIds, HOME_TREE_GROWTH_TIME_SCALE)
  const [selectedBooks, setSelectedBooks] = useState<Record<string, string>>(() => readSelectedBooks(selectedStorageKey))
  const selectBook = (courseId: string, notebookId: string) => {
    setSelectedBooks(previous => {
      const next = { ...previous, [courseId]: notebookId }
      try { sessionStorage.setItem(selectedStorageKey, JSON.stringify(next)) } catch { /* Browsing remains available. */ }
      return next
    })
  }
  const visibleKey = courses.map(course => course.course_id).join('|')
  useEffect(() => { onVisibleCourseIdsChange?.(visibleKey ? visibleKey.split('|') : []) }, [visibleKey, onVisibleCourseIdsChange])
  return <LeafPreviewProvider relations={relationRecords}><div className="home-course-garden">
    {courses.length > 1 && <div className="home-course-switch" role="group" aria-label="切换在学课程">
      {courses.map(course => <button type="button" key={course.course_id} title={course.name}
        aria-pressed={course === current} onClick={() => setFocusedCourse(course.course_id)}>{course.name}</button>)}
    </div>}
    <div className="home-course-grove" ref={grove} data-vine-breeze-surface>
    <div className={`home-course-grid${courses.length === 3 ? ' home-course-grid-triangle' : ''}`} style={{ '--home-columns': Math.max(1, courses.length) } as CSSProperties}>
      {courses.map(course => <HomeCourseCard key={course.course_id} course={course} current={course === current} directory={trees.find(tree => tree.course_id === course.course_id)} selected={selectedBooks[course.course_id]} onSelect={id => selectBook(course.course_id, id)} growth={growth} {...actions} />)}
    </div>
    <HomeCourseVines host={grove} courses={courses} trees={trees} selectedBooks={selectedBooks} relations={relations} selectedRelationId={selectedRelationId} onRelation={onRelation} />
    </div>
  </div></LeafPreviewProvider>
}

function HomeCourseCard({ course, current, directory, selected, onSelect, growth, onRoot, onNotebook, onNote }: Actions & { course: ForestCourse; current: boolean; directory?: CourseTree; selected?: string; onSelect: (id: string) => void; growth: GrowthAnimations }) {
  const books = useMemo(() => [...(directory?.notebooks ?? [])].filter(book => book.course_id === course.course_id).sort((a, b) => a.tree_slot - b.tree_slot), [directory, course.course_id])
  const [preview, setPreview] = useState<HomeLeafPreview>()
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const dismissedLeaf = useRef<string | undefined>(undefined)
  const keepPreview = () => { clearTimeout(hideTimer.current) }
  const dismissPreview = () => { keepPreview(); dismissedLeaf.current = preview?.leaf.section.id; setPreview(undefined) }
  const leavePreview = () => { keepPreview(); dismissedLeaf.current = undefined; hideTimer.current = setTimeout(() => setPreview(undefined), 180) }
  useEffect(() => () => clearTimeout(hideTimer.current), [])
  const showPreview = (next: HomeLeafPreview) => {
    if (dismissedLeaf.current === next.leaf.section.id) return
    dismissedLeaf.current = undefined
    keepPreview()
    setPreview(next)
  }
  const activeBook: NotebookRead | undefined = books.find(book => book.id === selected) ?? books[0]
  const leaves = activeBook ? notebookGeometry(activeBook).leaves : []
  const openBook = (book: NotebookRead) => onNotebook(course.course_id, book.id)
  const previewId = `home-preview-${course.course_id}`
  const stoneVariant = hashId(course.course_id) % 2
  return <article className={`home-course-card kt-tree-${course.learning_state}`} data-current={current} data-course-id={course.course_id} data-stone-variant={stoneVariant} aria-labelledby={`home-course-${course.course_id}`}>
    <HomeCourseTree courseId={course.course_id} books={books} selectedBookId={activeBook?.id} previewId={previewId} previewNoteId={preview?.leaf.section.id} growth={growth} onPreview={showPreview} onLeave={leavePreview} onNotebook={openBook} onNote={(book, section) => onNote(course.course_id, book.id, section)} />
    <div className="home-course-details">
    <header className="home-course-card-header">
      <h2 id={`home-course-${course.course_id}`} aria-label={course.name}>
        <button type="button" className={`home-course-stone-button${Array.from(course.name).length > 10 ? ' is-long-name' : ''}`} aria-label={`课程菜单：${course.name}`} title={`${course.name} · 管理课程、资料与笔记本`} onClick={() => onRoot(course.course_id)}>
          <img className="home-course-stone-art" src={`/assets/forest/course-garden-stone-${stoneVariant ? 'b' : 'a'}.png`} alt="" aria-hidden="true" width="2172" height="724" decoding="async" />
          <StoneCourseTitle name={course.name} />
        </button>
      </h2>
      <p><span className={`home-course-state home-course-state-${course.learning_state}`}><i />{stateLabels[course.learning_state]}</span><span>·</span>{directory ? books.length : course.notebook_count ?? '…'} 本笔记<span>·</span>{course.note_count} 个知识点</p>
    </header>
    <section className="home-course-controls" aria-label={`${course.name}的笔记本入口`}>
      {activeBook ? <>
        <NotebookPicker courseName={course.name} books={books} currentId={activeBook.id}
          onSelect={id => { onSelect(id); dismissPreview() }} />
        <button className="home-directory-more" aria-label={`打开${activeBook.title}的全部${leaves.length}个知识点`} onClick={() => openBook(activeBook)}>继续阅读 ↗</button>
      </> : directory
        ? <button type="button" className="home-course-empty" onClick={() => onRoot(course.course_id)}>上传资料，让第一片知识叶子生长</button>
        : <p className="home-course-empty" role="status">正在读取课程目录…</p>}
    </section>
    </div>
    {preview && <HomeNotePreview id={previewId} preview={preview} courseId={course.course_id} onEnter={keepPreview} onLeave={leavePreview} onDismiss={dismissPreview} />}
  </article>
}
