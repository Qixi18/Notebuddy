import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { NoteCover, NotebookCoverDialog } from '../features/notebook/NotebookCover'
import type { UnboundNotebookSummary } from '../api/notebook'
import { useWorkspace } from '../components/AppLayout'
import type { Course, DeletionPreview, NotebookSummary } from '../types'
import './CourseLibraryPage.css'

type CourseNotes = { course: Course; notes: NotebookSummary[]; materialCount?: number | null; error?: string }
type LibraryNote = (NotebookSummary | (UnboundNotebookSummary & { course_id: null })) & { course_ids?: string[] }
const COURSE_ICONS = [
  { key: 'book', label: '书本' }, { key: 'tree', label: '树形' },
  { key: 'network', label: '网络' }, { key: 'curve', label: '曲线' },
  { key: 'chip', label: '芯片' }, { key: 'graph', label: '图论' },
] as const
const COURSE_COLORS = [
  { key: 'sage', label: '浅绿' }, { key: 'sand', label: '浅黄' },
  { key: 'sky', label: '浅蓝' }, { key: 'lavender', label: '浅紫' },
] as const

type CourseIconKey = (typeof COURSE_ICONS)[number]['key']
type CourseColorKey = (typeof COURSE_COLORS)[number]['key']

function CourseIconSvg({ icon }: { icon: CourseIconKey }) {
  switch (icon) {
    case 'tree':
      return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2.2" /><circle cx="6.5" cy="18" r="2.2" /><circle cx="17.5" cy="18" r="2.2" /><path d="M12 7.2v4.3M12 11.5 7.5 16M12 11.5l4.5 4.5" /></svg>
    case 'network':
      return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.4" /><circle cx="5.5" cy="6.5" r="1.8" /><circle cx="18.5" cy="6.5" r="1.8" /><circle cx="6" cy="18" r="1.8" /><circle cx="18" cy="18" r="1.8" /><path d="M7.1 7.8 10.2 10.4M16.9 7.8 13.8 10.4M7.5 16.7 10.3 13.8M16.5 16.7 13.7 13.8" /></svg>
    case 'curve':
      return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 18.5h17M4.5 5.5v13" /><path d="M5.5 15.5c2.2-7.5 4.3-7.5 6.5 0s4.3 0 6.5-7.5" /></svg>
    case 'chip':
      return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3" /></svg>
    case 'graph':
      return <svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="12,4 19.5,9.5 16.5,18.5 7.5,18.5 4.5,9.5" /><path d="M12 4v14.5M4.5 9.5l15 0" /></svg>
    default:
      return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6.2A2.2 2.2 0 0 1 7.2 4H19v15.2H7.2A2.2 2.2 0 0 0 5 21.4V6.2Z" /><path d="M5 17.5h14M9 8.5h6M9 12h4.5" /></svg>
  }
}

function resolveCourseVisual(course: Course): { icon: CourseIconKey; color: CourseColorKey } {
  const rawIcon = course.icon_key ?? 'book'
  const rawColor = course.color_key ?? 'sage'
  if (rawIcon !== 'book' || rawColor !== 'sage') {
    return { icon: rawIcon, color: rawColor }
  }
  const name = course.name
  if (/数据|算法|树|编程|软件/.test(name)) return { icon: 'tree', color: 'sage' }
  if (/物理|光学|力学|电磁/.test(name)) return { icon: 'curve', color: 'sky' }
  if (/概率|统计|随机|矩阵|线性/.test(name)) return { icon: 'graph', color: 'lavender' }
  if (/数学|微积分|分析|函数/.test(name)) return { icon: 'book', color: 'sand' }
  if (/网络|通信|系统/.test(name)) return { icon: 'network', color: 'sky' }
  if (/机器|芯片|电路|人工智能|AI/i.test(name)) return { icon: 'chip', color: 'lavender' }
  let hash = 0
  for (let i = 0; i < course.id.length; i += 1) hash = (hash * 31 + course.id.charCodeAt(i)) >>> 0
  return {
    icon: COURSE_ICONS[hash % COURSE_ICONS.length].key,
    color: COURSE_COLORS[hash % COURSE_COLORS.length].key,
  }
}

function positionActionMenu(trigger: HTMLButtonElement | null, menu: HTMLDivElement | null) {
  if (!trigger || !menu) return
  const anchor = trigger.getBoundingClientRect()
  const { width, height } = menu.getBoundingClientRect()
  const viewportWidth = document.body.clientWidth || document.documentElement.clientWidth || window.innerWidth
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight
  const gap = 6
  const margin = 12
  const above = Math.max(0, anchor.top - gap - margin)
  const below = Math.max(0, viewportHeight - anchor.bottom - gap - margin)
  const openBelow = below >= height || below >= above
  const space = openBelow ? below : above
  menu.style.left = `${Math.max(margin, Math.min(anchor.right - width, viewportWidth - width - margin))}px`
  menu.style.top = `${openBelow ? anchor.bottom + gap : anchor.top - gap - Math.min(height, space)}px`
  menu.style.maxHeight = `${space}px`
}

function serverDate(value: string): Date {
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`)
}

function noteUpdatedLabel(value: string): string {
  return serverDate(value).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

function NoteLink({ to, title, children, onClick }: { to: string; title: string; children: ReactNode; onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void }) {
  const location = useLocation()
  return <Link
    state={{ sceneReturn: location.pathname + location.search }}
    className="course-note-card"
    to={to}
    aria-label={`打开笔记：${title}`}
    onClick={onClick}
  >{children}</Link>
}

export function CourseLibraryPage() {
  const uploadAfterCreate = useRef(false)
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const { courses, coursesLoading, createCourse, refreshCourses } = useWorkspace()
  const navigate = useNavigate()
  const location = useLocation()
  const libraryView = new URLSearchParams(location.search).get('view') === 'notes' ? 'notes' : 'courses'
  const locationParams = new URLSearchParams(location.search)
  const queries = { courses: locationParams.get('q_courses') ?? '', notes: locationParams.get('q_notes') ?? '' }
  const courseFilter = locationParams.get('course') ?? ''
  const noteSort = locationParams.get('sort') === 'created' ? 'created' : 'updated'
  function updateLibraryParam(key: string, value: string) {
    const params = new URLSearchParams(location.search)
    if (value) params.set(key, value); else params.delete(key)
    navigate({ pathname: '/courses', search: params.toString() ? `?${params}` : '' }, { replace: true, state: location.state })
  }
  function updateQuery(view: 'courses' | 'notes', value: string) {
    const params = new URLSearchParams(location.search)
    const key = view === 'courses' ? 'q_courses' : 'q_notes'
    if (value) params.set(key, value); else params.delete(key)
    navigate({ pathname: '/courses', search: params.toString() ? `?${params}` : '' }, { replace: true, state: location.state })
  }
  function changeLibraryView(view: 'courses' | 'notes') {
    const params = new URLSearchParams(location.search)
    if (view === 'notes') params.set('view', 'notes'); else params.delete('view')
    navigate({ pathname: '/courses', search: params.toString() ? `?${params}` : '' }, { state: null })
    setSelectionMode(false)
    setSelectedNotebookIds(new Set())
  }
  function searchNotesForCurrentCourseQuery() {
    const params = new URLSearchParams(location.search)
    params.set('view', 'notes')
    params.delete('course')
    if (queries.courses) params.set('q_notes', queries.courses)
    navigate({ pathname: '/courses', search: `?${params}` }, { state: null })
    setSelectionMode(false)
    setSelectedNotebookIds(new Set())
  }
  const [groups, setGroups] = useState<CourseNotes[]>([])
  const [notesLoading, setNotesLoading] = useState(true)
  const query = queries[libraryView]
  const [coursePopoverOpen, setCoursePopoverOpen] = useState(false)
  const [courseName, setCourseName] = useState('')
  const [courseIconKey, setCourseIconKey] = useState<Course['icon_key']>('book')
  const [courseColorKey, setCourseColorKey] = useState<Course['color_key']>('sage')
  const [creatingCourse, setCreatingCourse] = useState(false)
  const [createError, setCreateError] = useState<string>()
  const [notePopoverOpen, setNotePopoverOpen] = useState(false)
  const [noteName, setNoteName] = useState('')
  const [newNoteCourseIds, setNewNoteCourseIds] = useState<string[]>([])
  const [creatingNote, setCreatingNote] = useState(false)
  const [noteError, setNoteError] = useState<string>()
  const [unboundNotes, setUnboundNotes] = useState<UnboundNotebookSummary[]>([])
  const [unboundLoadError, setUnboundLoadError] = useState('')
  const [bindNote, setBindNote] = useState<UnboundNotebookSummary>()
  const [bindCourseId, setBindCourseId] = useState('')
  const [bindingNote, setBindingNote] = useState(false)
  const [bindError, setBindError] = useState<string>()
  const [libraryError, setLibraryError] = useState<string>()
  const [libraryNotice, setLibraryNotice] = useState<{ text: string; showRecycle?: boolean }>()
  const viewMode = locationParams.get('layout') === 'list' ? 'list' : 'cover'
  const setViewMode = (mode: string) => updateLibraryParam('layout', mode)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedNotebookIds, setSelectedNotebookIds] = useState<Set<string>>(() => new Set())
  const [bulkTargetCourseId, setBulkTargetCourseId] = useState('')
  const [bulkCoursePickerOpen, setBulkCoursePickerOpen] = useState(false)
  const [bulkReplaceOpen, setBulkReplaceOpen] = useState(false)
  const [bulkReplaceCourseIds, setBulkReplaceCourseIds] = useState<string[]>([])
  const [expandedTagNoteId, setExpandedTagNoteId] = useState<string>()
  const [bulkBusy, setBulkBusy] = useState(false)
  const [activeMenu, setActiveMenu] = useState<string>()
  const [activeCourseMenu, setActiveCourseMenu] = useState<string>()
  const [courseAction, setCourseAction] = useState<{ course: Course; kind: 'rename' } | { course: Course; kind: 'delete'; impact?: DeletionPreview; notebookCount: number }>()
  const [courseActionValue, setCourseActionValue] = useState('')
  const [courseActionIconKey, setCourseActionIconKey] = useState<Course['icon_key']>('book')
  const [courseActionColorKey, setCourseActionColorKey] = useState<Course['color_key']>('sage')
  const [courseActionBusy, setCourseActionBusy] = useState(false)
  const [courseActionError, setCourseActionError] = useState<string>()
  const [courseDeletionPreviewingId, setCourseDeletionPreviewingId] = useState<string>()
  const [actionNote, setActionNote] = useState<LibraryNote>()
  const [actionKind, setActionKind] = useState<'rename' | 'manage'>()
  const [actionValue, setActionValue] = useState('')
  const [actionCourseIds, setActionCourseIds] = useState<string[]>([])
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const [coverNote, setCoverNote] = useState<LibraryNote>()
  const menuRef = useRef<HTMLDivElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const createAreaRef = useRef<HTMLDivElement>(null)
  const courseTriggerRef = useRef<HTMLButtonElement>(null)
  const noteTriggerRef = useRef<HTMLButtonElement>(null)
  const courseMenuRef = useRef<HTMLDivElement>(null)
  const courseMenuTriggerRef = useRef<HTMLButtonElement>(null)
  const bulkCoursePickerRef = useRef<HTMLDivElement>(null)
  const bulkCoursePickerTriggerRef = useRef<HTMLButtonElement>(null)
  const bulkCourseOptionRef = useRef<HTMLButtonElement>(null)

  function toggleCourseMenu(event: React.MouseEvent<HTMLButtonElement>, courseId: string) {
    if (activeCourseMenu === courseId) { setActiveCourseMenu(undefined); return }
    courseMenuTriggerRef.current = event.currentTarget
    setActiveCourseMenu(courseId)
  }

  async function previewCourseDeletion(course: Course) {
    if (courseDeletionPreviewingId || courseActionBusy) return
    setActiveCourseMenu(undefined)
    setCourseDeletionPreviewingId(course.id)
    try {
      const impact = await api.previewCourseDeletion(course.id)
      const notebookCount = groups.find(group => group.course.id === course.id)?.notes.length ?? 0
      setCourseAction({ course, kind: 'delete', impact, notebookCount })
      setCourseActionError(undefined)
    } catch (cause) { setLibraryError(cause instanceof Error ? cause.message : '无法读取课程删除影响') }
    finally { setCourseDeletionPreviewingId(undefined) }
  }

  async function submitCourseAction(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!courseAction || courseActionBusy) return
    setCourseActionBusy(true); setCourseActionError(undefined)
    try {
      let renamedCourseName: string | undefined
      if (courseAction.kind === 'rename') {
        const name = courseActionValue.trim()
        if (!name) return
        const updated = await api.renameCourse(courseAction.course.id, name, courseActionIconKey, courseActionColorKey)
        renamedCourseName = updated.name
        setGroups(current => current.map(group => group.course.id === updated.id
          ? { ...group, course: { ...group.course, name: updated.name, icon_key: updated.icon_key, color_key: updated.color_key } }
          : group))
      } else {
        await api.deleteCourse(courseAction.course.id)
      }
      await refreshCourses()
      if (renamedCourseName) {
        setGroups(current => current.map(group => group.course.id === courseAction.course.id
          ? { ...group, course: { ...group.course, name: renamedCourseName! } }
          : group))
      } else {
        setGroups(current => current.filter(group => group.course.id !== courseAction.course.id))
      }
      setCourseAction(undefined)
      setCourseActionValue('')
    } catch (cause) { setCourseActionError(cause instanceof Error ? cause.message : '课程操作失败') }
    finally { setCourseActionBusy(false) }
  }

  function toggleCardMenu(event: React.MouseEvent<HTMLButtonElement>, noteId: string) {
    if (activeMenu === noteId) { setActiveMenu(undefined); return }
    menuTriggerRef.current = event.currentTarget
    setActiveMenu(noteId)
  }

  useLayoutEffect(() => {
    positionActionMenu(menuTriggerRef.current, menuRef.current)
    positionActionMenu(courseMenuTriggerRef.current, courseMenuRef.current)
  }, [activeMenu, activeCourseMenu])

  useEffect(() => {
    if (!activeMenu) return
    const initialAnchor = menuTriggerRef.current?.getBoundingClientRect()
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || menuTriggerRef.current?.contains(target)) return
      setActiveMenu(undefined)
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') { setActiveMenu(undefined); menuTriggerRef.current?.focus() }
    }
    function closeMenu() { setActiveMenu(undefined) }
    function onScroll(event: Event) {
      if (event.target === menuRef.current) return
      // A scroll that brought the trigger into view can finish dispatching after the click.
      const anchor = menuTriggerRef.current?.getBoundingClientRect()
      if (anchor?.top !== initialAnchor?.top || anchor?.left !== initialAnchor?.left) closeMenu()
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', closeMenu)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', closeMenu)
    }
  }, [activeMenu])

  useEffect(() => {
    if (!activeCourseMenu) return
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (courseMenuRef.current?.contains(target) || courseMenuTriggerRef.current?.contains(target)) return
      setActiveCourseMenu(undefined)
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') { setActiveCourseMenu(undefined); courseMenuTriggerRef.current?.focus() }
    }
    function closeMenu() { setActiveCourseMenu(undefined) }
    function onScroll(event: Event) {
      if (event.target !== courseMenuRef.current) closeMenu()
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', closeMenu)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', closeMenu)
    }
  }, [activeCourseMenu])

  useEffect(() => {
    if (!bulkCoursePickerOpen) return
    bulkCourseOptionRef.current?.focus()
    function onPointerDown(event: PointerEvent) {
      if (!bulkCoursePickerRef.current?.contains(event.target as Node)) setBulkCoursePickerOpen(false)
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setBulkCoursePickerOpen(false)
        bulkCoursePickerTriggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [bulkCoursePickerOpen])

  // 承接侧边栏快捷新建入口。
  useEffect(() => {
    const state = location.state as { openCreateCourse?: boolean; openCreateNote?: boolean; uploadAfterCreate?: boolean } | null
    if (!state?.openCreateCourse && !state?.openCreateNote) return
    if (state.openCreateNote) {
      uploadAfterCreate.current = Boolean(state.uploadAfterCreate)
      setCoursePopoverOpen(false)
      setNoteName('')
      setNoteError(undefined)
      setNotePopoverOpen(true)
    } else {
      setNotePopoverOpen(false)
      setCreateError(undefined)
      setCoursePopoverOpen(true)
    }
    navigate('/courses', { replace: true, state: null })
  }, [location.state, navigate])

  useEffect(() => {
    if (coursesLoading) return
    let active = true
    setNotesLoading(true)
    void Promise.all([
      Promise.all(courses.map(async (course): Promise<CourseNotes> => {
        const [notesResult, overviewResult] = await Promise.allSettled([
          api.listNotebooks(course.id), api.getCourseOverview(course.id),
        ])
        return {
          course,
          notes: notesResult.status === 'fulfilled' ? notesResult.value : [],
          materialCount: overviewResult.status === 'fulfilled' ? overviewResult.value.counts.materials : null,
          ...(notesResult.status === 'rejected' ? { error: notesResult.reason instanceof Error ? notesResult.reason.message : '笔记读取失败' } : {}),
        }
      })),
      api.listUnboundNotebooks().then(notes => ({ notes, error: '' })).catch((cause) => ({ notes: [] as UnboundNotebookSummary[], error: cause instanceof Error ? cause.message : '未分类笔记读取失败' })),
    ]).then(([result, unbound]) => { if (active) { setGroups(result); setUnboundNotes(unbound.notes); setUnboundLoadError(unbound.error) } })
      .finally(() => { if (active) setNotesLoading(false) })
    return () => { active = false }
  }, [courses, coursesLoading])

  useEffect(() => {
    if (!coursePopoverOpen && !notePopoverOpen && !bindNote) return
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (bindNote && !bindingNote) setBindNote(undefined)
      else if (notePopoverOpen && !creatingNote) { setNotePopoverOpen(false); noteTriggerRef.current?.focus() }
      else if (coursePopoverOpen && !creatingCourse) { setCoursePopoverOpen(false); courseTriggerRef.current?.focus() }
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [bindNote, bindingNote, coursePopoverOpen, creatingCourse, notePopoverOpen, creatingNote])

  useEffect(() => {
    if (!coursePopoverOpen && !notePopoverOpen && !createMenuOpen) return
    function onPointerDown(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (createAreaRef.current?.contains(target)) return
      setCoursePopoverOpen(false)
      setNotePopoverOpen(false)
      setCreateMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [coursePopoverOpen, notePopoverOpen, createMenuOpen])

  const visibleGroups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return groups.map(({ course, notes, error, materialCount }) => ({
      course, error, materialCount, notebookCount: notes.length,
      notes: needle ? notes.filter((note) => note.title.toLocaleLowerCase().includes(needle)) : notes,
    })).filter(({ course, notes }) => !needle || course.name.toLocaleLowerCase().includes(needle) || notes.length > 0)
  }, [groups, query])
  const visibleCourseGroups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return groups.filter(({ course }) => !needle || course.name.toLocaleLowerCase().includes(needle))
  }, [groups, query])

  const visibleUnboundNotes = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return unboundNotes.filter((note) => !needle || note.title.toLocaleLowerCase().includes(needle))
  }, [unboundNotes, query])
  const allLibraryNotes = useMemo(() => {
    const notes: LibraryNote[] = [...unboundNotes.map(note => ({ ...note, course_id: null })), ...groups.flatMap(group => group.notes)]
    return notes.filter((note, index, all) => all.findIndex(item => item.id === note.id) === index)
  }, [groups, unboundNotes])
  const filteredLibraryNotes = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return allLibraryNotes.filter(note => {
      const memberships = groups.filter(group => group.notes.some(item => item.id === note.id)).map(group => group.course.id)
      if (needle && !note.title.toLocaleLowerCase().includes(needle)) return false
      if (courseFilter === '__unbound__' && memberships.length) return false
      return !courseFilter || courseFilter === '__unbound__' || courseFilter.split(',').some(id => memberships.includes(id))
    }).sort((left, right) => {
      const a = noteSort === 'updated' ? left.updated_at : left.created_at
      const b = noteSort === 'updated' ? right.updated_at : right.created_at
      return b.localeCompare(a) || left.id.localeCompare(right.id)
    })
  }, [allLibraryNotes, courseFilter, groups, noteSort, query])

  async function handleCreateCourse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!courseName.trim() || creatingCourse) return
    setCreatingCourse(true)
    setCreateError(undefined)
    try {
      const created = await createCourse(courseName.trim(), courseIconKey, courseColorKey)
      await refreshCourses()
      setCoursePopoverOpen(false)
      setCourseName('')
      setCourseIconKey('book'); setCourseColorKey('sage')
      navigate(`/courses/${created.id}`)
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : '课程创建失败，请重试。')
    } finally { setCreatingCourse(false) }
  }

  function openCreateCourse() {
    setNotePopoverOpen(false)
    setCourseIconKey('book'); setCourseColorKey('sage')
    setCreateError(undefined)
    if (coursePopoverOpen) setCoursePopoverOpen(false)
    else setCoursePopoverOpen(true)
  }

  function openCreateNote() {
    uploadAfterCreate.current = false
    setCoursePopoverOpen(false)
    if (notePopoverOpen) setNotePopoverOpen(false)
    else { setNoteName(''); setNewNoteCourseIds([]); setNoteError(undefined); setNotePopoverOpen(true) }
  }

  async function handleCreateNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!noteName.trim() || creatingNote) return
    setCreatingNote(true)
    setNoteError(undefined)
    try {
      const notebook = await api.createUnboundNotebook(noteName.trim(), newNoteCourseIds)
      if (!newNoteCourseIds.length) setUnboundNotes((current) => [notebook, ...current])
      setNotePopoverOpen(false)
      setNoteName('')
      const destination = `/notebooks/${notebook.id}${uploadAfterCreate.current ? '?upload=1' : ''}`
      setNewNoteCourseIds([])
      navigate(destination)
      uploadAfterCreate.current = false
    } catch (cause) {
      setNoteError(cause instanceof Error ? cause.message : '笔记创建失败，请重试。')
    } finally { setCreatingNote(false) }
  }

  async function handleBindNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!bindNote || !bindCourseId || bindingNote) return
    setBindingNote(true)
    setBindError(undefined)
    try {
      const bound = await api.bindNotebook(bindNote.id, bindCourseId)
      setUnboundNotes((current) => current.filter((note) => note.id !== bindNote.id))
      setGroups((current) => current.map((group) => group.course.id === bindCourseId
        ? { ...group, notes: [...group.notes, bound] }
        : group))
      setBindNote(undefined)
      navigate(`/courses/${bindCourseId}/notebooks/${bound.id}`)
    } catch (cause) {
      setBindError(cause instanceof Error ? cause.message : '绑定失败，请重试。')
    } finally { setBindingNote(false) }
  }

  async function createBlankNotebook(courseId: string) {
    setLibraryError(undefined)
    try {
      const notebook = await api.createNotebook(courseId, '未命名笔记')
      navigate(`/courses/${courseId}/notebooks/${notebook.id}`)
    } catch (cause) { setLibraryError(cause instanceof Error ? cause.message : '笔记创建失败') }
  }

  async function submitCardAction(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!actionNote || !actionKind || actionBusy || bulkBusy) return
    setActionBusy(true); setActionError(undefined)
    setLibraryNotice(undefined)
    try {
      if (actionKind === 'manage') {
        await api.setNotebookAssociations(actionNote.id, actionCourseIds)
        const [unbound, refreshedGroups] = await Promise.all([
          api.listUnboundNotebooks(),
          Promise.all(courses.map(async course => ({ course, notes: await api.listNotebooks(course.id) }))),
        ])
        setGroups(refreshedGroups)
        setUnboundNotes(unbound)
        setSelectedNotebookIds(current => { const next = new Set(current); next.delete(actionNote.id); return next })
      } else if (actionNote.course_id) {
        const renamed = await api.renameNotebook(actionNote.course_id, actionNote.id, actionValue.trim())
        setGroups(current => current.map(group => group.course.id === actionNote.course_id
          ? { ...group, notes: group.notes.map(note => note.id === actionNote.id ? { ...note, title: renamed.title } : note) }
          : group))
      } else {
        const renamed = await api.renameUnboundNotebook(actionNote.id, actionValue.trim())
        setUnboundNotes(current => current.map(note => note.id === actionNote.id ? renamed : note))
      }
      setActionNote(undefined); setActionKind(undefined)
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : '操作失败') }
    finally { setActionBusy(false) }
  }

  function removeDeletedNotebooks(ids: ReadonlySet<string>) {
    setGroups(current => current.map(group => ({ ...group, notes: group.notes.filter(note => !ids.has(note.id)) })))
    setUnboundNotes(current => current.filter(note => !ids.has(note.id)))
    setSelectedNotebookIds(current => new Set([...current].filter(id => !ids.has(id))))
  }

  async function deleteCardNote(note: LibraryNote) {
    if (actionBusy || bulkBusy) return
    const names = groups.filter(g => g.notes.some(n => n.id === note.id)).map(g => g.course.name)
    if (!window.confirm(`将《${note.title}》移入回收站？将从${names.join('、') || '未分类'}中移除，可在回收站恢复。`)) return
    setActionBusy(true); setLibraryError(undefined)
    setLibraryNotice(undefined)
    try {
      if (note.course_id) await api.deleteNotebook(note.course_id, note.id)
      else await api.deleteUnboundNotebook(note.id)
      removeDeletedNotebooks(new Set([note.id]))
      setActiveMenu(undefined)
      setLibraryNotice({ text: `“${note.title}”已移入回收站。`, showRecycle: true })
    } catch (cause) {
      setLibraryError(cause instanceof Error ? cause.message : '笔记删除失败')
    } finally { setActionBusy(false) }
  }

  function toggleNotebookSelection(notebookId: string) {
    setSelectedNotebookIds(current => {
      const next = new Set(current)
      if (next.has(notebookId)) next.delete(notebookId)
      else next.add(notebookId)
      return next
    })
  }

  async function runBulkAction(action: 'associate' | 'remove' | 'replace' | 'clear' | 'delete', explicitCourseIds?: string[]) {
    if (!selectedNotebookIds.size || actionBusy || bulkBusy) return
    if ((action === 'associate' || action === 'remove') && !bulkTargetCourseId) return
    if (action === 'replace' && (!explicitCourseIds || !explicitCourseIds.length)) return
    if (action === 'delete' && !window.confirm(`将选中的 ${selectedNotebookIds.size} 篇笔记移入回收站？将从所有关联课程中移除。`)) return
    if (action === 'clear' && !window.confirm(`清空所选 ${selectedNotebookIds.size} 篇笔记的全部课程标签？这些笔记将进入未分类。`)) return
    if (action === 'replace') {
      const targetNames = (explicitCourseIds ?? []).map(id => courses.find(c => c.id === id)?.name ?? id).join('、')
      if (!window.confirm(`将所选 ${selectedNotebookIds.size} 篇笔记的课程标签全部替换为「${targetNames}」？原有其他课程关联将被移除。`)) return
    }
    if (action === 'remove') {
      const becomesUnbound = [...selectedNotebookIds].filter(id => groups.filter(group => group.notes.some(note => note.id === id)).length === 1 && groups.some(group => group.course.id === bulkTargetCourseId && group.notes.some(note => note.id === id))).length
      if (!window.confirm(`从“${courses.find(course => course.id === bulkTargetCourseId)?.name ?? '课程'}”移除所选笔记？${becomesUnbound} 篇将变成未分类。`)) return
    }
    const notebooks = new Set(selectedNotebookIds)
    setBulkBusy(true); setLibraryError(undefined)
    setLibraryNotice(undefined)
    try {
      const result = await api.bulkManageNotebooks(
        [...notebooks], action,
        action === 'associate' || action === 'remove' ? bulkTargetCourseId : null,
        action === 'replace' ? explicitCourseIds : undefined,
      )
      setSelectedNotebookIds(new Set())
      setSelectionMode(false)
      setBulkReplaceOpen(false)
      setBulkReplaceCourseIds([])
      if (action === 'delete') {
        removeDeletedNotebooks(notebooks)
        setLibraryNotice({ text: `已将 ${result.affected} 篇笔记移入回收站。`, showRecycle: true })
      } else {
        const noticeText = action === 'associate'
          ? (result.affected ? `已为 ${result.affected} 篇笔记添加课程关联。` : '所选笔记已关联到该课程。')
          : action === 'remove'
            ? (result.affected ? `已从课程移除 ${result.affected} 篇笔记。` : '所选笔记均未关联到该课程。')
            : action === 'replace'
              ? (result.affected ? `已替换 ${result.affected} 篇笔记的全部课程标签。` : '所选笔记的课程标签未发生变化。')
              : (result.affected ? `已清空 ${result.affected} 篇笔记的课程标签，已进入未分类。` : '所选笔记均已是未分类。')
        setLibraryNotice({ text: noticeText })
        try {
          const [unbound, refreshedGroups] = await Promise.all([
            api.listUnboundNotebooks(),
            Promise.all(courses.map(async course => ({ course, notes: await api.listNotebooks(course.id) }))),
          ])
          setUnboundNotes(unbound)
          setGroups(refreshedGroups)
        } catch { setLibraryError('笔记列表刷新失败，重新打开课程库可查看移动结果。') }
      }
    } catch (cause) {
      setLibraryError(cause instanceof Error ? cause.message : action === 'associate' ? '批量添加课程关联失败' : action === 'remove' ? '批量移除课程关联失败' : action === 'replace' ? '批量替换课程失败' : action === 'clear' ? '批量清空课程失败' : '批量删除失败')
    } finally { setBulkBusy(false) }
  }

  function beginBulkSelection(notebookId?: string) {
    setSelectionMode(true)
    if (notebookId) setSelectedNotebookIds(current => new Set(current).add(notebookId))
  }

  function openCoverDialog(note: LibraryNote) {
    setActiveMenu(undefined)
    menuTriggerRef.current?.focus()
    setCoverNote(note)
  }

  function saveCover(url: string | null) {
    if (!coverNote) return
    const update = <T extends UnboundNotebookSummary>(note: T) =>
      note.id === coverNote.id ? { ...note, cover_url: url } : note
    setGroups(current => current.map(group => ({ ...group, notes: group.notes.map(update) })))
    setUnboundNotes(current => current.map(update))
    setCoverNote(undefined)
  }

  useEffect(() => {
    const legacyCourse = location.hash.match(/^#course-notes-(.+)$/)
    if (!legacyCourse || coursesLoading) return
    let courseId = legacyCourse[1]
    try { courseId = decodeURIComponent(courseId) } catch { /* malformed legacy ID falls back to the library */ }
    if (courses.some(course => course.id === courseId)) navigate(`/courses/${courseId}`, { replace: true })
    else {
      setLibraryNotice({ text: '原课程链接已失效，已返回课程总览。' })
      navigate('/courses', { replace: true })
    }
  }, [courses, coursesLoading, location.hash, navigate])

  return (
    <section className="course-notes-page page-enter" aria-label="课程与笔记">
      <header className="course-notes-header">
        <div>
          <h1>课程与笔记</h1>
          <p>{libraryView === 'courses' ? '按课程整理笔记、资料与学习内容。' : '集中查找和管理全部笔记。'}</p>
        </div>
      </header>
      {libraryError && <p className="course-notes-error" role="alert">{libraryError}</p>}
      {libraryView === 'notes' && unboundLoadError && <p className="course-notes-error" role="alert">未分类笔记读取失败：{unboundLoadError}</p>}
      {libraryNotice && <div className="course-notes-notice">
        <span role="status">{libraryNotice.text}</span>
        {libraryNotice.showRecycle && <Link to="/recycle">前往回收站</Link>}
      </div>}
      <div className="course-notes-toolbar">
        <div className="course-library-tabs" role="tablist" aria-label="课程与笔记视图">
          <button type="button" role="tab" aria-selected={libraryView === 'courses'} className={libraryView === 'courses' ? 'is-active' : ''} onClick={() => changeLibraryView('courses')}>全部课程</button>
          <button type="button" role="tab" aria-selected={libraryView === 'notes'} className={libraryView === 'notes' ? 'is-active' : ''} onClick={() => changeLibraryView('notes')}>全部笔记</button>
        </div>
        <div className="course-notes-search">
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="10.8" cy="10.8" r="7.1" /><path d="m16 16 5 5" /></svg>
          <input value={query} onChange={(event) => { updateQuery(libraryView, event.target.value); setSelectedNotebookIds(new Set()) }} type="search" aria-label={libraryView === 'courses' ? '搜索课程' : '搜索笔记'} placeholder={libraryView === 'courses' ? '搜索课程…' : '搜索笔记…'} />
          {query && <button type="button" className="course-notes-search-clear" aria-label="清空搜索" onClick={() => { updateQuery(libraryView, ''); setSelectedNotebookIds(new Set()) }}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>}
        </div>
        <div className="course-notes-create" ref={createAreaRef}>
          {libraryView === 'notes' && <button className={`course-notes-create-trigger course-notes-create-secondary${selectionMode ? ' is-active' : ''}`} type="button" aria-pressed={selectionMode} onClick={() => { setSelectionMode(value => !value); setSelectedNotebookIds(new Set()) }}>{selectionMode ? '退出批量管理' : '批量管理'}</button>}
          {!selectionMode && <button type="button" className="course-notes-create-trigger" aria-expanded={createMenuOpen} onClick={() => setCreateMenuOpen(v => !v)}>＋ 新建 ▾</button>}
          {(createMenuOpen) && <div className="course-create-options">
                    <button ref={courseTriggerRef} className="course-notes-create-trigger course-notes-create-secondary" hidden={selectionMode} type="button" onClick={() => { setCreateMenuOpen(false); openCreateCourse() }} aria-expanded={coursePopoverOpen} aria-controls={coursePopoverOpen ? 'course-notes-course-popover' : undefined}>新建课程</button>
          <button hidden={selectionMode} ref={noteTriggerRef} className="course-notes-create-trigger" type="button" onClick={() => { setCreateMenuOpen(false); openCreateNote() }} aria-expanded={notePopoverOpen} aria-controls={notePopoverOpen ? 'course-notes-note-popover' : undefined}><span aria-hidden="true">＋</span> 新建笔记</button>
          </div>}
          {coursePopoverOpen && <form id="course-notes-course-popover" className="course-notes-create-popover" onSubmit={(event) => void handleCreateCourse(event)}>
            <label htmlFor="course-notes-create-name">课程名称</label>
            <input id="course-notes-create-name" autoFocus value={courseName} onChange={(event) => setCourseName(event.target.value)} placeholder="例如：数学分析" maxLength={120} />
            <fieldset className="course-visual-options"><legend>课程图标</legend>{COURSE_ICONS.map(item => <button type="button" key={item.key} aria-label={item.label} aria-pressed={courseIconKey === item.key} className={courseIconKey === item.key ? 'is-selected' : ''} onClick={() => setCourseIconKey(item.key)}><CourseIconSvg icon={item.key} /></button>)}</fieldset>
            <fieldset className="course-color-options"><legend>底色</legend>{COURSE_COLORS.map(item => <button type="button" key={item.key} aria-label={item.label} aria-pressed={courseColorKey === item.key} data-color={item.key} className={courseColorKey === item.key ? 'is-selected' : ''} onClick={() => setCourseColorKey(item.key)} />)}</fieldset>
            {createError && <p className="course-notes-error" role="alert">{createError}</p>}
            <button className="course-notes-dialog-submit" type="submit" disabled={!courseName.trim() || creatingCourse}>{creatingCourse ? '正在创建…' : '确认新建'}</button>
          </form>}
          {notePopoverOpen && <form id="course-notes-note-popover" className="course-notes-create-popover" onSubmit={(event) => void handleCreateNote(event)}>
            <label htmlFor="course-notes-create-note-name">笔记名称</label>
            <input id="course-notes-create-note-name" autoFocus value={noteName} onChange={(event) => setNoteName(event.target.value)} placeholder="例如：一元微积分" maxLength={120} />
            <fieldset className="course-note-tag-options"><legend>课程（可选）</legend>{courses.map(course => <label key={course.id}><input type="checkbox" checked={newNoteCourseIds.includes(course.id)} onChange={event => setNewNoteCourseIds(ids => event.target.checked ? [...ids, course.id] : ids.filter(id => id !== course.id))} />{course.name}</label>)}</fieldset>
            {noteError && <p className="course-notes-error" role="alert">{noteError}</p>}
            <button className="course-notes-dialog-submit" type="submit" disabled={!noteName.trim() || creatingNote}>{creatingNote ? '正在创建…' : '确认新建'}</button>
          </form>}
        </div>
      </div>

      {libraryView === 'notes' && <div className="course-note-filters" aria-label="笔记筛选">
        <button type="button" className={!courseFilter ? 'is-active' : ''} onClick={() => { updateLibraryParam('course', ''); setSelectedNotebookIds(new Set()) }}>全部 {allLibraryNotes.length}</button>
        <button type="button" className={courseFilter === '__unbound__' ? 'is-active' : ''} onClick={() => { updateLibraryParam('course', courseFilter === '__unbound__' ? '' : '__unbound__'); setSelectedNotebookIds(new Set()) }}>未分类 {allLibraryNotes.filter(note => !groups.some(group => group.notes.some(item => item.id === note.id))).length}</button>
        <details className="course-detail-add-notes"><summary>按课程筛选</summary>
          <div className="course-detail-add-panel course-detail-add-options">{courses.map(course => <label key={course.id}>
            <input type="checkbox" checked={courseFilter.split(',').includes(course.id)} onChange={event => {
              const ids = new Set(courseFilter.split(',').filter(id => id && id !== '__unbound__'))
              if (event.target.checked) ids.add(course.id)
              else ids.delete(course.id)
              updateLibraryParam('course', [...ids].join(','))
              setSelectedNotebookIds(new Set())
            }} />{course.name}</label>)}</div></details>
        {courses.filter(course => courseFilter.split(',').includes(course.id)).map(course => <button key={course.id} type="button" onClick={() => { updateLibraryParam('course', courseFilter.split(',').filter(id => id !== course.id).join(',')); setSelectedNotebookIds(new Set()) }}>{course.name} ×</button>)}
        {courseFilter && <button type="button" className="course-filter-clear" onClick={() => { updateLibraryParam('course', ''); setSelectedNotebookIds(new Set()) }}>清除筛选</button>}
        <div className="course-note-filter-controls">
          <select aria-label="笔记排序" value={noteSort} onChange={event => { updateLibraryParam('sort', event.target.value); setSelectedNotebookIds(new Set()) }}><option value="updated">最近编辑</option><option value="created">创建时间</option></select>
          <div className="course-notes-view course-notes-view-compact" role="group" aria-label="笔记显示方式">
            <button type="button" className={viewMode === 'cover' ? 'is-active' : ''} aria-pressed={viewMode === 'cover'} onClick={() => setViewMode('cover')}>封面</button>
            <button type="button" className={viewMode === 'list' ? 'is-active' : ''} aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>列表</button>
          </div>
        </div>
      </div>}

      {selectionMode && <div className="course-bulk-toolbar" role="region" aria-label="批量管理笔记">
        <span className="course-bulk-count">已选 <strong>{selectedNotebookIds.size}</strong> 篇{(() => {
          const visibleIds = new Set(filteredLibraryNotes.map(note => note.id))
          const hidden = [...selectedNotebookIds].filter(id => !visibleIds.has(id)).length
          return hidden > 0 ? <em className="course-bulk-hidden">其中 {hidden} 篇在筛选范围外</em> : null
        })()}</span>
        <button type="button" className="course-bulk-select-all" onClick={() => {
          const ids = filteredLibraryNotes.map(note => note.id)
          setSelectedNotebookIds(new Set(ids))
        }}>全选当前结果</button>
        <div className="course-bulk-target">
          <span>目标课程</span>
          <div className="course-bulk-picker" ref={bulkCoursePickerRef}>
            <button ref={bulkCoursePickerTriggerRef} type="button" className="course-bulk-picker-trigger" aria-haspopup="listbox" aria-expanded={bulkCoursePickerOpen} aria-controls="course-bulk-course-options" onClick={() => setBulkCoursePickerOpen(open => !open)} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setBulkCoursePickerOpen(true) } }}>
              <span className={bulkTargetCourseId ? '' : 'is-placeholder'}>{bulkTargetCourseId === '__unbound__' ? '未分类' : courses.find(course => course.id === bulkTargetCourseId)?.name ?? '选择课程'}</span>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4 4.5-4" /></svg>
            </button>
            {bulkCoursePickerOpen && <div id="course-bulk-course-options" className="course-bulk-picker-options" role="listbox" aria-label="选择目标归属">
              {courses.map(course => <button key={course.id} type="button" role="option" aria-selected={bulkTargetCourseId === course.id} className={bulkTargetCourseId === course.id ? 'is-selected' : ''} onClick={() => { setBulkTargetCourseId(course.id); setBulkCoursePickerOpen(false); bulkCoursePickerTriggerRef.current?.focus() }}><span>{course.name}</span>{bulkTargetCourseId === course.id && <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.5" /></svg>}</button>)}
            </div>}
          </div>
        </div>
        <button type="button" className="course-bulk-move" disabled={!selectedNotebookIds.size || !bulkTargetCourseId || bulkBusy || actionBusy} onClick={() => void runBulkAction('associate')}>{bulkBusy ? '处理中…' : '添加到课程'}</button>
        <button type="button" className="course-bulk-move" disabled={!selectedNotebookIds.size || !bulkTargetCourseId || bulkBusy || actionBusy} onClick={() => void runBulkAction('remove')}>{bulkBusy ? '处理中…' : '从课程移除'}</button>
        <button type="button" className="course-bulk-move" disabled={!selectedNotebookIds.size || !courses.length || bulkBusy || actionBusy} onClick={() => { setBulkReplaceCourseIds(bulkTargetCourseId ? [bulkTargetCourseId] : []); setBulkReplaceOpen(true) }}>替换课程</button>
        <button type="button" className="course-bulk-move" disabled={!selectedNotebookIds.size || bulkBusy || actionBusy} onClick={() => void runBulkAction('clear')}>清空课程</button>
        <button type="button" className="course-bulk-delete" disabled={!selectedNotebookIds.size || bulkBusy || actionBusy} onClick={() => void runBulkAction('delete')}>{bulkBusy ? '处理中…' : '批量删除'}</button>
      </div>}

      {libraryView === 'courses' ? (coursesLoading || notesLoading ? (
        <div className="course-notes-loading" role="status" aria-label="正在读取课程"><span className="course-notes-loading-title" /><div className="course-notes-loading-grid">{[0, 1, 2].map(item => <span key={item} />)}</div></div>
      ) : visibleCourseGroups.length === 0 && query.trim() ? (
        <div className="course-notes-empty"><h2>没有找到相关课程</h2><p>可以在全部笔记中搜索“{query}”。</p><button type="button" onClick={searchNotesForCurrentCourseQuery}>搜索全部笔记</button></div>
      ) : visibleCourseGroups.length === 0 ? (
        <div className="course-notes-empty"><h2>还没有课程</h2><p>{unboundNotes.length ? `已有 ${unboundNotes.length} 篇笔记，可以稍后归类。` : '新建课程后即可整理学习内容。'}</p><button type="button" onClick={openCreateCourse}>新建课程</button></div>
      ) : (
        <div className="course-cards-grid">{visibleCourseGroups.map(({ course, notes, error, materialCount }) => {
          const visual = resolveCourseVisual(course)
          return <article className="course-overview-card" data-color={visual.color} key={course.id}>
          <Link className="course-overview-card-main" data-color={visual.color} to={`/courses/${course.id}`} aria-label={`进入课程：${course.name}`}>
            <span className="course-overview-icon" aria-hidden="true"><CourseIconSvg icon={visual.icon} /></span>
            <strong>{course.name}</strong>
            <span className="course-overview-meta">{error ? '笔记数暂不可用' : `${notes.length} 篇笔记`} · {materialCount == null ? '资料数暂不可用' : `${materialCount} 份资料`}</span>
            <span className="course-overview-meta course-overview-last">{course.last_opened_at ? `上次学习 ${noteUpdatedLabel(course.last_opened_at)}` : '尚未学习'}</span>
            <span className="course-overview-enter">进入课程 <span aria-hidden="true">→</span></span>
          </Link>
          <button className="course-group-menu-trigger course-overview-menu" type="button" aria-label={`课程“${course.name}”的更多操作`} aria-expanded={activeCourseMenu === course.id} onClick={event => toggleCourseMenu(event, course.id)}><span aria-hidden="true"><i /><i /><i /></span></button>
          {activeCourseMenu === course.id && createPortal(<div id="course-group-menu" className="course-note-menu course-group-menu" role="menu" ref={courseMenuRef}><button type="button" role="menuitem" onClick={() => { setCourseAction({ course, kind: 'rename' }); setCourseActionValue(course.name); setCourseActionIconKey(visual.icon); setCourseActionColorKey(visual.color); setCourseActionError(undefined); setActiveCourseMenu(undefined) }}>编辑课程</button><button type="button" role="menuitem" className="course-note-menu-danger" disabled={Boolean(courseDeletionPreviewingId)} onClick={() => void previewCourseDeletion(course)}>{courseDeletionPreviewingId === course.id ? '正在读取影响…' : '删除课程'}</button></div>, document.body)}
          {error && <p className="course-notes-error">{error}</p>}
        </article>})}</div>
      )) : (notesLoading ? <div className="course-notes-loading" role="status">正在读取笔记…</div> : filteredLibraryNotes.length === 0 ? <div className="course-notes-empty"><h2>没有匹配的笔记</h2><p>试试清除课程筛选或更换搜索词。</p></div> : <div className={`course-notes-all-grid${viewMode === 'list' ? ' is-list-view' : ''}`}>
        {filteredLibraryNotes.map(note => {
          const membershipGroups = groups.filter(group => group.notes.some(item => item.id === note.id))
            .sort((a,b) => Number(courseFilter.split(',').includes(b.course.id)) - Number(courseFilter.split(',').includes(a.course.id)))
          const memberships = membershipGroups.map(group => group.course.name)
          return <article className={`course-note-card-unbound${selectedNotebookIds.has(note.id) ? ' is-selected' : ''}`} key={note.id}>
          {selectionMode && <button type="button" role="checkbox" aria-checked={selectedNotebookIds.has(note.id)} aria-label={`选择笔记：${note.title}`} className="course-note-select" onClick={() => toggleNotebookSelection(note.id)}><span /></button>}
          <NoteLink to={`/notebooks/${note.id}`} title={note.title} onClick={event => { if (selectionMode) { event.preventDefault(); toggleNotebookSelection(note.id) } }}><NoteCover note={note} /><strong title={note.title}>{note.title}</strong></NoteLink>
          <div className="course-note-memberships">
            {memberships.length ? <>
              {memberships.slice(0, 1).map(name => <span key={name}>{name}</span>)}
              {memberships.length > 1 && <button type="button" className="course-note-more-tags" aria-expanded={expandedTagNoteId === note.id} title={memberships.join('、')} onClick={() => setExpandedTagNoteId(current => current === note.id ? undefined : note.id)}>+{memberships.length - 1}</button>}
              {expandedTagNoteId === note.id && <div className="course-note-tag-popover" role="region" aria-label={`《${note.title}》关联课程`}>
                {membershipGroups.map(group => <Link key={group.course.id} to={`/courses/${group.course.id}`} onClick={() => setExpandedTagNoteId(undefined)}>{group.course.name}</Link>)}
                <button type="button" onClick={() => { setExpandedTagNoteId(undefined); setActionNote(note); setActionKind('manage'); setActionCourseIds(membershipGroups.map(group => group.course.id)); setActionError(undefined) }}>管理课程标签</button>
              </div>}
            </> : <span className="is-unbound">未分类</span>}
            {viewMode === 'list' && <span className="course-note-source-count" title="关联来源资料数">{note.source_count ?? 0} 份资料</span>}
          </div>
          <div className="course-note-card-footer"><time className="course-note-card-date" dateTime={note.updated_at}>{noteUpdatedLabel(note.updated_at)}</time>{!selectionMode && <button className="course-note-menu-trigger" type="button" aria-label={`“${note.title}”的更多操作`} aria-expanded={activeMenu === note.id} onClick={event => toggleCardMenu(event, note.id)}><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg></button>}</div>
          {activeMenu === note.id && createPortal(<div className="course-note-menu" role="menu" ref={menuRef}>
            <button type="button" role="menuitem" onClick={() => { setActionNote(note); setActionKind('rename'); setActionValue(note.title); setActionError(undefined); setActiveMenu(undefined) }}>重命名</button>
            <button type="button" role="menuitem" onClick={() => { setActionNote(note); setActionKind('manage'); setActionCourseIds(membershipGroups.map(group => group.course.id)); setActionError(undefined); setActiveMenu(undefined) }}>管理课程标签</button>
            <button type="button" role="menuitem" onClick={() => { openCoverDialog(note); setActiveMenu(undefined) }}>设置封面</button>
            <button type="button" role="menuitem" className="course-note-menu-danger" disabled={actionBusy || bulkBusy} onClick={() => { setActiveMenu(undefined); void deleteCardNote(note) }}>移入回收站</button>
          </div>, document.body)}</article>
        })}
      </div>)}
      {bindNote && (
        <div className="course-notes-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !bindingNote) setBindNote(undefined) }}>
          <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-notes-bind-title">
            <button className="course-notes-dialog-close" type="button" onClick={() => setBindNote(undefined)} disabled={bindingNote} aria-label="关闭">×</button>
            <h2 id="course-notes-bind-title">归入课程</h2>
            <p>为“{bindNote.title}”选择一个课程文件夹。</p>
            <form onSubmit={(event) => void handleBindNote(event)}>
              <label htmlFor="course-notes-bind-course">课程文件夹</label>
              <select id="course-notes-bind-course" value={bindCourseId} onChange={(event) => setBindCourseId(event.target.value)}>
                {courses.map((course) => <option key={course.id} value={course.id}>{course.name}</option>)}
              </select>
              {bindError && <p className="course-notes-error" role="alert">{bindError}</p>}
              <button className="course-notes-dialog-submit" type="submit" disabled={!bindCourseId || bindingNote}>{bindingNote ? '正在绑定…' : '确认绑定'}</button>
            </form>
          </section>
        </div>
      )}
      {coverNote && createPortal(<NotebookCoverDialog note={coverNote}
        courseName={courses.find(course => course.id === coverNote.course_id)?.name}
        onClose={() => setCoverNote(undefined)} onSave={saveCover} />, document.body)}
      {actionNote && actionKind && createPortal(
        <div className="course-notes-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !actionBusy) setActionNote(undefined) }}>
          <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-note-action-title">
            <button className="course-notes-dialog-close" type="button" onClick={() => setActionNote(undefined)} disabled={actionBusy} aria-label="关闭">×</button>
            <h2 id="course-note-action-title">{actionKind === 'rename' ? '重命名笔记' : '管理课程标签'}</h2>
            <p>{actionNote.title}</p>
            <form onSubmit={(event) => void submitCardAction(event)}>
              {actionKind === 'rename' ? <><label htmlFor="course-note-action-value">笔记名称</label><input id="course-note-action-value" autoFocus maxLength={200} value={actionValue} onChange={(event) => setActionValue(event.target.value)} /></> : <fieldset className="course-note-tag-options"><legend>选择课程，取消勾选会移除对应课程标签</legend>{courses.map(course => <label key={course.id}><input type="checkbox" checked={actionCourseIds.includes(course.id)} onChange={event => setActionCourseIds(ids => event.target.checked ? [...ids, course.id] : ids.filter(id => id !== course.id))} />{course.name}</label>)}</fieldset>}
              {actionError && <p className="course-notes-error" role="alert">{actionError}</p>}
              <button className="course-notes-dialog-submit" type="submit" disabled={actionBusy || (actionKind === 'rename' && !actionValue.trim())}>{actionBusy ? '正在保存…' : actionKind === 'manage' ? '保存课程标签' : '保存'}</button>
            </form>
          </section>
        </div>, document.body,
      )}
      {courseAction?.kind === 'rename' && createPortal(
        <div className="course-notes-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !courseActionBusy) setCourseAction(undefined) }}>
          <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-action-title">
            <button className="course-notes-dialog-close" type="button" onClick={() => setCourseAction(undefined)} disabled={courseActionBusy} aria-label="关闭">×</button>
            <h2 id="course-action-title">编辑课程</h2>
            <form onSubmit={event => void submitCourseAction(event)}>
              <label htmlFor="course-action-name">课程名称</label>
              <input id="course-action-name" autoFocus maxLength={200} value={courseActionValue} onChange={event => setCourseActionValue(event.target.value)} />
              <fieldset className="course-visual-options"><legend>课程图标</legend>{COURSE_ICONS.map(item => <button type="button" key={item.key} aria-label={item.label} aria-pressed={courseActionIconKey === item.key} className={courseActionIconKey === item.key ? 'is-selected' : ''} onClick={() => setCourseActionIconKey(item.key)}><CourseIconSvg icon={item.key} /></button>)}</fieldset>
              <fieldset className="course-color-options"><legend>底色</legend>{COURSE_COLORS.map(item => <button type="button" key={item.key} aria-label={item.label} aria-pressed={courseActionColorKey === item.key} data-color={item.key} className={courseActionColorKey === item.key ? 'is-selected' : ''} onClick={() => setCourseActionColorKey(item.key)} />)}</fieldset>
              {courseActionError && <p className="course-notes-error" role="alert">{courseActionError}</p>}
              <button className="course-notes-dialog-submit" type="submit" disabled={!courseActionValue.trim() || courseActionBusy}>{courseActionBusy ? '正在保存…' : '保存'}</button>
            </form>
          </section>
        </div>, document.body,
      )}
      {bulkReplaceOpen && createPortal(
        <div className="course-notes-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !bulkBusy) setBulkReplaceOpen(false) }}>
          <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-bulk-replace-title">
            <button className="course-notes-dialog-close" type="button" onClick={() => setBulkReplaceOpen(false)} disabled={bulkBusy} aria-label="关闭">×</button>
            <h2 id="course-bulk-replace-title">替换 {selectedNotebookIds.size} 篇笔记的全部课程</h2>
            <p>所选笔记原有的其他课程关联将被替换为以下选中的课程集合。</p>
            <form onSubmit={event => { event.preventDefault(); void runBulkAction('replace', bulkReplaceCourseIds) }}>
              <fieldset className="course-note-tag-options"><legend>选择目标课程（至少一门）</legend>{courses.map(course => <label key={course.id}><input type="checkbox" checked={bulkReplaceCourseIds.includes(course.id)} onChange={event => setBulkReplaceCourseIds(ids => event.target.checked ? [...ids, course.id] : ids.filter(id => id !== course.id))} />{course.name}</label>)}</fieldset>
              <div className="course-note-delete-actions">
                <button type="button" disabled={bulkBusy} onClick={() => setBulkReplaceOpen(false)}>取消</button>
                <button className="course-notes-dialog-submit" type="submit" disabled={!bulkReplaceCourseIds.length || bulkBusy}>{bulkBusy ? '处理中…' : '确认替换'}</button>
              </div>
            </form>
          </section>
        </div>, document.body,
      )}
      {courseAction?.kind === 'delete' && createPortal(
        <div className="course-notes-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !courseActionBusy) setCourseAction(undefined) }}>
          <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-delete-title">
            <button className="course-notes-dialog-close" type="button" onClick={() => setCourseAction(undefined)} disabled={courseActionBusy} aria-label="关闭">×</button>
            <h2 id="course-delete-title">删除课程“{courseAction.course.name}”？</h2>
            <p>{courseAction.impact?.total_notebooks ?? courseAction.notebookCount} 篇笔记全部保留{courseAction.impact?.notebooks_becoming_unbound ? `，其中 ${courseAction.impact.notebooks_becoming_unbound} 篇将进入未分类` : ''}。</p>
            {courseAction.impact && <ul className="course-delete-impact">
              <li>{courseAction.impact.materials} 份直接资料{courseAction.impact.exclusive_materials ? `（其中 ${courseAction.impact.exclusive_materials} 份仅在本课程收录，恢复课程后可重新访问）` : ''}</li>
              <li>{courseAction.impact.pages} 个资料页面</li>
              {courseAction.impact.active_jobs > 0 && <li>有 {courseAction.impact.active_jobs} 个任务运行中，需完成或取消后再删除</li>}
            </ul>}
            {courseActionError && <p className="course-notes-error" role="alert">{courseActionError}</p>}
            <div className="course-note-delete-actions"><button type="button" disabled={courseActionBusy} onClick={() => setCourseAction(undefined)}>取消</button><button className="course-note-delete-confirm" type="button" disabled={courseActionBusy || Boolean(courseAction.impact?.active_jobs)} onClick={() => void submitCourseAction()}>{courseActionBusy ? '正在删除…' : '移入回收站'}</button></div>
          </section>
        </div>, document.body,
      )}
    </section>
  )
}
