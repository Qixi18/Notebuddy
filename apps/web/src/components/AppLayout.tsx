import { MistakeBook } from '../features/assistant/MistakeBook'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'

import type {
  Course,
  Job,
  KnowledgeGraph,
  Material,
  Page,
  UploadResponse,
} from '../types'
import type { ConversationState } from '../features/conversation/useConversation'
import { NotebookBridgeProvider } from '../features/notebook-editor/NotebookBridge'
import { ConfirmDialog } from './ConfirmDialog'
import { NotebookNavigationGuard } from '../features/notebook-workspace/NotebookNavigationGuard'
import { useAssistantDockController } from '../features/assistant/useAssistantDockController'
import { readStorage, writeStorage } from '../utils/safeStorage'
import type { SidebarNavId } from '../features/navigation/sidebarNav'
import { AppSidebar } from './AppSidebar'
import { AccountPage } from '../features/auth/AuthPages'
import { preloadForSidebarNav } from '../features/navigation/routePreload'

const AssistantDock = lazy(() => import('../features/assistant/AssistantDock').then((module) => ({ default: module.AssistantDock })))

export type Feature = 'notes' | 'materials' | 'assistant'

export type WorkspaceContextValue = {
  courses: Course[]
  courseId?: string
  /** 悬浮答疑的课程及笔记范围。完整答疑页仍以路由课程为准。 */
  conversationCourseId?: string
  assistantNotebookId: string | null
  selectedAssistantNotebook?: { id: string; title: string }
  selectAssistantCourse: (id: string) => void
  selectAssistantNotebook: (notebook: { id: string; title: string } | undefined, courseId?: string) => void
  course?: Course
  coursesLoading: boolean
  courseContentLoading: boolean
  materials: Material[]
  selectedMaterialId?: string
  setSelectedMaterialId: (id: string | undefined) => void
  pages: Page[]
  selectedPageNumber?: number
  setSelectedPageNumber: (page: number | undefined) => void
  openMaterialSource: (materialId: string, page: number | undefined) => void
  graph: KnowledgeGraph
  job?: Job
  /** 答疑的唯一状态源：首页「问 AI」、答疑页、悬浮答疑坞共用同一份会话 */
  conversation: ConversationState
  busy: boolean
  documentDirty: boolean
  setDocumentDirty: (dirty: boolean) => void
  error?: string
  setError: (message: string | undefined) => void
  createCourse: (name: string) => Promise<Course>
  uploadMaterial: (file: File, lectureTitle: string, notebookId: string, topicTitle?: string, allowDuplicate?: boolean, batchId?: string) => Promise<UploadResponse>
  retryMaterial: (materialId: string) => Promise<void>
  reparseMaterial: (materialId: string) => Promise<void>
  refreshCourses: () => Promise<void>
  refreshCurrentMaterials: () => Promise<void>
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

export function WorkspaceProvider({
  value,
  children,
}: {
  value: WorkspaceContextValue
  children: ReactNode
}) {
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return value
}

const featureLabels: Record<Feature, string> = {
  notes: '笔记',
  materials: '课程资料',
  assistant: 'AI 答疑',
}

const featureDescriptions: Record<Feature, string> = {
  notes: '整理与编辑课程笔记',
  materials: '上传课件并检查解析结果',
  assistant: '基于当前课程资料提问',
}

export function featurePath(courseId: string, feature: Feature): string {
  if (feature === 'notes') return `/courses/${courseId}/notebook`
  if (feature === 'materials') return `/courses/${courseId}`
  return `/courses/${courseId}/${feature}`
}

export function AppLayout() {
  const { courseId, courses, conversationCourseId, error, setError, documentDirty, setDocumentDirty } = useWorkspace()
  const navigate = useNavigate()
  const location = useLocation()
  const accountRoute = /^\/account\/?$/i.test(location.pathname)
  const isHome = location.pathname === '/' || accountRoute
  const isForest = location.pathname === '/forest'
  const isAssistantPage = location.pathname.endsWith('/assistant')
  const isRecyclePage = location.pathname === '/recycle'
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readStorage('notebuddy.sidebar-collapsed') === 'true')
  const readingRoute = /^\/(courses\/[^/]+\/notebooks\/[^/]+|notebooks\/unbound\/[^/]+)\/?$/.test(location.pathname)
  const [readingOverride, setReadingOverride] = useState<{ path: string; collapsed: boolean }>()
  const collapsed = readingRoute ? (readingOverride?.path === location.pathname ? readingOverride.collapsed : true) : sidebarCollapsed
  function changeSidebar(value: boolean) {
    if (readingRoute) setReadingOverride({ path: location.pathname, collapsed: value })
    else { setSidebarCollapsed(value); writeStorage('notebuddy.sidebar-collapsed', String(value)) }
  }
  useEffect(() => { setReadingOverride(undefined) }, [location.pathname])
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  useEffect(() => { setMobileNavOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!mobileNavOpen) return
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileNavOpen(false) }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [mobileNavOpen])
  const [accountOpen, setAccountOpen] = useState(false)
  const [accountInitialSection, setAccountInitialSection] = useState<'menu' | 'settings'>('menu')
  const accountDraft = useRef({ dirty: false, saving: false })
  const updateAccountDraft = useCallback((dirty: boolean, saving: boolean) => { accountDraft.current = { dirty, saving } }, [])
  const accountVisible = accountOpen || accountRoute
  useEffect(() => {
    if (!accountVisible) return
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // A nested account dialog (AI provider editor/chooser) owns Escape until it closes itself.
      if (document.querySelector('[data-account-inner-dialog]')) return
      closeAccount()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [accountVisible, accountRoute, navigate])
  function closeAccount() {
    if (accountDraft.current.saving) return
    if (accountDraft.current.dirty && !window.confirm('设置尚未保存，确定放弃修改吗？')) return
    accountDraft.current = { dirty: false, saving: false }
    setAccountOpen(false)
    if (accountRoute) navigate('/', { replace: true })
  }
  const [reviewCourse, setReviewCourse] = useState<string>()
  const [reviewOpen, setReviewOpen] = useState(false)
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail || conversationCourseId || courses[0]?.id
      if (courses.some(c => c.id === id)) { setReviewCourse(id); setReviewOpen(true) }
      else navigate('/courses')
    }
    window.addEventListener('notebuddy:open-review', open)
    return () => window.removeEventListener('notebuddy:open-review', open)
  }, [conversationCourseId, courses, navigate])
  const [assistantNoCourseConfirm, setAssistantNoCourseConfirm] = useState(false)
  const [question,setQuestion]=useState('')
  const dock = useAssistantDockController()
  useEffect(() => {
    const open = (event:Event) => {
      const text=(event as CustomEvent).detail
      setQuestion(typeof text==='string'?text:'')
      dock.setOpen(true)
    }
    window.addEventListener('notebuddy:open-assistant', open)
    return () => window.removeEventListener('notebuddy:open-assistant', open)
  }, [dock.setOpen])
  const wakeButton = useRef<HTMLButtonElement>(null)
  /* 答疑页本身就是完整助手，此处再挂一个紧凑抽屉纯属重复；回收站只做恢复/彻底删除，
     桌宠拿不到该页的课程或笔记上下文，故这两页不提供悬浮球与抽屉。
     其余页面（含首页、知识森林）全局常驻；此处只控制显示，不改 dock.open，离开后原样恢复。 */
  const dockSupported = !isAssistantPage && !isRecyclePage
  const showAssistantDock = dockSupported && dock.open

  function closeAssistantDock() {
    dock.setOpen(false)
    requestAnimationFrame(() => wakeButton.current?.focus({ preventScroll: true }))
  }

  function navigateToPage(path: string) {
    if (location.pathname !== path || location.search || location.hash) navigate(path)
  }

  function handleNav(id: SidebarNavId) {
    switch (id) {
      case 'review': window.dispatchEvent(new CustomEvent('notebuddy:open-review')); return
      case 'home': navigateToPage('/'); return
      // 新建是命令而不是页面：跳课程页并让页面打开新建课程弹窗，不留在侧边栏高亮。
      case 'create': navigate('/courses', { state: { openCreateCourse: true } }); return
      case 'courses': navigateToPage('/courses'); return
      case 'forest': navigateToPage('/forest'); return
      case 'recycle': navigateToPage('/recycle'); return
      case 'ai-canvas': navigateToPage('/ai-canvas'); return
      case 'assistant': {
        // 与悬浮坞同一课程落点（URL 课程 → 最近访问 → 第一门）：跳到与 dock 会话
        // 相同的课程，否则 useConversation 会因课程参数变化重置、中止进行中的流。
        const target = conversationCourseId ?? courses[0]?.id
        if (target) navigateToPage(featurePath(target, 'assistant'))
        else setAssistantNoCourseConfirm(true)
        return
      }
      case 'account': setAccountInitialSection('menu'); setAccountOpen(true); return
    }
  }

  return (
    <NotebookBridgeProvider>
    <div
      className={`app-shell ${mobileNavOpen ? ' mobile-nav-open' : ''} ${readingRoute ? ' reading-shell' : ''} app-shell-garden${isHome ? ' app-shell-home' : isForest ? ' app-shell-forest' : ''}${showAssistantDock ? ' app-shell-with-assistant' : ''}${collapsed ? ' app-shell-sidebar-collapsed' : ''}${dock.resizing ? ' app-shell-dock-resizing' : ''}`}
      /* 抽屉宽度只在这一处写进 CSS 变量，网格第三列引用它，拖拽即改一格变量 */
      style={{ '--dock-w': `${dock.width}px` } as CSSProperties}
    >
      <button className="mobile-nav-trigger" type="button" aria-label={mobileNavOpen ? '关闭导航' : '打开导航'} aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen(v => !v)}>☰</button>
      {mobileNavOpen && <button className="mobile-nav-backdrop" aria-label="关闭导航" onClick={() => setMobileNavOpen(false)} />}
      <AppSidebar collapsed={collapsed} onCollapsedChange={changeSidebar}
        onNavigate={id => { setMobileNavOpen(false); handleNav(id) }}
        onPrefetch={preloadForSidebarNav}
        onCreateCourse={() => navigate('/courses', { state: { openCreateCourse: true } })}
        onCreateNote={() => navigate('/courses', { state: { openCreateNote: true } })} />

      <main className={`app-main${isHome ? ' app-main-home' : isForest ? ' app-main-forest' : ''}`}>
        {error && (
          <div className="global-alert" role="alert">
            <span>{error}</span>
            <button onClick={() => setError(undefined)} aria-label="关闭提示">×</button>
          </div>
        )}
        <Outlet context={() => { setAccountInitialSection('settings'); setAccountOpen(true) }} />
      </main>
      {showAssistantDock && <Suspense fallback={null}><AssistantDock
        width={dock.width}
        onWidthChange={dock.setWidth}
        onClose={()=>{setQuestion('');closeAssistantDock()}}
        onResizeStateChange={dock.setResizing}
        draftCache={dock.drafts} question={question} onQuestionUsed={()=>setQuestion('')}
        notebookAction={dock.notebookAction}
        onNotebookActionConsumed={dock.clearNotebookAction}
      /></Suspense>}
      {dockSupported && !readingRoute && !dock.open && <button
        ref={wakeButton}
        className="assistant-fab"
        type="button"
        onClick={() => dock.setOpen(true)}
        aria-label="打开课程学习助手"
      >
        <img className="assistant-fab-icon" src="/assets/pet/wake-portrait.png" alt="" width="54" height="54" draggable={false} />
        <span className="assistant-fab-label" aria-hidden="true">唤醒桌宠</span>
      </button>}
      {reviewOpen && <div className="workspace-review-host">

        <MistakeBook key={reviewCourse} open courseId={reviewCourse} courseName={courses.find(c => c.id === reviewCourse)?.name}
          coursePicker={<label className="workspace-review-course">课程 <select value={reviewCourse} onChange={e => setReviewCourse(e.target.value)}>{courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
          onClose={() => setReviewOpen(false)}
          onExplain={prompt => { setReviewOpen(false); if (reviewCourse) navigate(featurePath(reviewCourse, 'assistant'), { state: { initialDraft: prompt } }) }}
          onRetry={prompt => { setReviewOpen(false); if (reviewCourse) navigate(featurePath(reviewCourse, 'assistant'), { state: { initialDraft: prompt } }) }} />
      </div>}
      {accountVisible && <div className={`account-popup-backdrop${accountRoute ? ' is-route' : ''}`} onClick={(event) => { if (event.target === event.currentTarget) closeAccount() }} role="presentation"><AccountPage initialSection={accountRoute ? (new URLSearchParams(location.search).get('section') === 'security' ? 'security' : 'profile') : accountInitialSection} onClose={closeAccount} onDraftStateChange={updateAccountDraft} /></div>}
      {assistantNoCourseConfirm && <ConfirmDialog
        eyebrow="AI 答疑"
        title="暂无课程"
        description="答疑需要先有一门课程。前往课程页面创建课程后，即可使用 AI 答疑。"
        confirmLabel="前往课程"
        cancelLabel="暂不"
        onConfirm={() => { setAssistantNoCourseConfirm(false); navigateToPage('/courses') }}
        onCancel={() => setAssistantNoCourseConfirm(false)}
      />}
      <NotebookNavigationGuard dirty={documentDirty} onDiscard={() => setDocumentDirty(false)} />
    </div>
    </NotebookBridgeProvider>
  )
}

export { featureLabels, featureDescriptions }
