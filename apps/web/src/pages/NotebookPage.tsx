import { SourceSplitHandle } from '../features/notebook-workspace/SourceSplitHandle'
import { trackReading } from '../features/workspace/studyTime'
import { recordRecentNotebook } from '../features/workspace/recentNotebooks'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { api } from '../api'
import { NotebookPicker } from '../features/notebook/NotebookPicker'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { useWorkspace } from '../components/AppLayout'
import type { NotebookGenerationOptions } from '../types'
import type { AIAction, NotebookEditorHandle, SelectionAnchor } from '../features/notebook-editor/NotebookEditor'
import { LearningOutlinePanel } from '../features/notebook-navigation/LearningOutlinePanel'
import { SmartMarginNotesLayer } from '../features/notebook-annotations/SmartMarginNotesLayer'
import {
  countText, docToMarkdown, excerptAroundSelection, extractOutline, normalizeDocument, type DocNode,
} from '../features/notebook-editor/document'
import { useDocumentReadingPosition } from '../features/notebook-editor/useDocumentReadingPosition'
import { useRegisterNotebookBridge, type NotebookBridgeValue } from '../features/notebook-editor/NotebookBridge'
import { DocumentSourcePreview } from '../features/notebook-editor/DocumentSourcePreview'
import { NotebookBlockSources } from '../features/notebook-editor/NotebookBlockSources'
import { NotebookActionsMenu } from '../features/notebook-editor/NotebookActionsMenu'
import { NotebookRevisionDialog } from '../features/notebook-editor/NotebookRevisionDialog'
import { readRevisionSelection, type RevisionSelection } from '../features/notebook-editor/revisionSelection'
import { historyOriginLabel, useHistoryDialog } from '../features/notebook-editor/historyDialog'
import { useNotebookIdentity } from '../features/notebook-workspace/hooks/useNotebookIdentity'
import { useNotebookDocument } from '../features/notebook-workspace/hooks/useNotebookDocument'
import { useNotebookGeneration } from '../features/notebook-workspace/hooks/useNotebookGeneration'
import { useNotebookResources } from '../features/notebook-workspace/hooks/useNotebookResources'
import { SourceUploadPanel } from '../features/notebook-workspace/SourceUploadPanel'
import { NotebookProcessingProgress } from '../features/notebook-workspace/NotebookProcessingProgress'
import { SourceUploadNotice, useSourceUploadReadiness } from '../features/notebook-workspace/SourceUploadReadiness'
import { NotebookGenerationModal, type GenerationModalMode } from '../features/notebook-workspace/NotebookGenerationModal'
import { NotebookEmptyState } from '../features/notebook-workspace/NotebookEmptyState'
import {
  IconPlus, IconSidebarCollapse, IconSidebarExpand, IconSparkles, IconSplitView,
} from '../features/notebook-workspace/NotebookIcons'
import './NotebookPage.css'

function fileTypeBadge(filename: string): string {
  const ext = filename.split('.').pop()?.toUpperCase() ?? 'DOC'
  return ext.slice(0, 4)
}

function isDocumentEmpty(doc: DocNode): boolean {
  const blocks = doc.content ?? []
  if (blocks.length === 0) return true
  if (blocks.length === 1 && blocks[0]?.type === 'paragraph') {
    return countText(doc) === 0
  }
  return false
}

const NotebookEditor = lazy(() => import('../features/notebook-editor/NotebookEditor').then(
  (module) => ({ default: module.NotebookEditor }),
))

function serverDate(value: string): Date {
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`)
}

function clock(value?: string): string {
  if (!value) return ''
  const date = serverDate(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

export function NotebookPage() {
  const { courseId, notebookId } = useParams<{ courseId: string; notebookId: string }>()
  return <NotebookPageBody key={`${courseId ?? ''}:${notebookId ?? ''}`} />
}

/**
 * Notebook Workspace 的组合层。
 *
 * 正文、资料资源、上传/生成三条业务线分别由 `useNotebookDocument`、
 * `useNotebookResources`、`useNotebookGeneration` 承载；本文件只负责路由身份、
 * 深链与选区、以及把三者的结果拼成页面。它不再直接编排模型调用或资料事务。
 */
function NotebookPageBody() {
  const { isUnbound, isDirect, courseId, notebookId, api: notebookApi } = useNotebookIdentity()
  const navigate = useNavigate()
  const { pathname, state: navigationState } = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const sceneReturn = navigationState?.sceneReturn
  let back = courseId ? { path: `/courses/${courseId}`, title: '课程详情' } : { path: '/courses?view=notes', title: '全部笔记' }
  if (typeof sceneReturn === 'string' && /^\/courses\?/.test(sceneReturn)) back = { path: sceneReturn, title: '全部笔记' }
  if (sceneReturn === '/') back = { path: '/', title: '首页' }
  else if (typeof sceneReturn === 'string' && /^\/forest(?:\?|$)/.test(sceneReturn)) back = { path: sceneReturn, title: '森林' }
  const linkedSectionId = searchParams.get('section')
  const linkedChapterId = searchParams.get('chapter')
  const linkedAssetId = searchParams.get('asset')
  const linkedRunId = searchParams.get('run') ?? undefined
  const uploadRequested = searchParams.get('upload') === '1'
  const linkedAssetPage = Number(searchParams.get('page') || 1)
  const openSettings = useOutletContext<(() => void) | null>()
  const { status: uploadReadiness, check: checkUploadReadiness } = useSourceUploadReadiness()
  const { course, courses, materials, busy, documentDirty, uploadMaterial, refreshCurrentMaterials, setDocumentDirty } = useWorkspace()
  const [noteCourseIds, setNoteCourseIds] = useState<string[]>([])
  useEffect(() => {
    if (!notebookId || typeof api.getNotebookSummaryById !== 'function') return
    let active = true
    void api.getNotebookSummaryById(notebookId)
      .then((summary) => { if (active) setNoteCourseIds(summary.course_ids ?? (summary.course_id ? [summary.course_id] : [])) })
      .catch(() => undefined)
    return () => { active = false }
  }, [notebookId])
  const linkedCourses = useMemo(
    () => noteCourseIds.map((id) => courses.find((item) => item.id === id)).filter((item): item is NonNullable<typeof item> => Boolean(item)),
    [courses, noteCourseIds],
  )

  /* 仅属于页面外壳的 UI 状态（面板开合、提示条、弹窗） */
  const [notice, setNotice] = useState<string>()
  const [actionFeedback, setActionFeedback] = useState<{ message: string; manualLink?: string }>()
  const [resourcesOpen, setResourcesOpen] = useState(true)
  const resourcesRef = useRef<HTMLElement>(null)
  const resourcesToggle = useRef<HTMLButtonElement>(null)
  const [directoryOpen, setDirectoryOpen] = useState(true)
  const [sidebarFocus, setSidebarFocus] = useState<'all' | 'directory' | 'materials'>('directory')
  const [leftPanelCollapsed, setLeftPanelCollapsed] = useState(() => Boolean(searchParams.get('asset')) || (window.matchMedia?.('(max-width: 760px)').matches ?? false))
  const [activeBlockId, setActiveBlockId] = useState<string>()
  const [sourceBlockId, setSourceBlockId] = useState<string>()
  const [sourcePreviewMode, setSourcePreviewMode] = useState<'split' | 'modal'>('split')
  const [revisionTarget, setRevisionTarget] = useState<{ selection: RevisionSelection; document: ProseMirrorNode } | 'pending'>()
  const [pendingRevisionCount, setPendingRevisionCount] = useState(0)
  const [selection, setSelection] = useState<SelectionAnchor | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [generationModal, setGenerationModal] = useState<{ mode: GenerationModalMode; files?: File[] } | null>(null)
  const [emptyDismissed, setEmptyDismissed] = useState(false)
  const [canvasDragOver, setCanvasDragOver] = useState(false)
  const [syncingProtected, setSyncingProtected] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const sourceImageInput = useRef<HTMLInputElement>(null)
  const editorRef = useRef<NotebookEditorHandle>(null)
  const canvasRef = useRef<HTMLElement>(null)

  const doc = useNotebookDocument({
    notebookId, courseId, direct: isDirect, notebookApi, editorRef, onNotice: setNotice,
  })
  const resources = useNotebookResources({
    notebookId, courseId, isUnbound, loaded: doc.loaded, materials,
    refreshCurrentMaterials, notebookApi, editorRef, onNotice: setNotice,
  })
  const generation = useNotebookGeneration({
    notebookId, courseId, isUnbound, loaded: doc.loaded, bookMaterials: resources.bookMaterials,
    refreshCurrentMaterials, uploadMaterial: uploadMaterial as never,
    reloadOutline: doc.reloadOutline, onRefresh: doc.refreshNotebookAfterUpload,
    refreshIfNewer: doc.refreshIfNewer, onNotice: setNotice,
  })

  const {
    outline, title, setTitle, content, setContent, loaded, editorReady, setEditorReady,
    loadError, documentWarning, titleError, setTitleError, titleSaving, lastTitleSavedAt,
    draftFound, conflictPreview, setConflictPreview, editVersion, setEditVersion,
    save, dirty, editorReadyRef, handleChange, insertAI, adoptDocument, renameTitle,
    refreshNotebookAfterUpload, restoreDraft, discardDraft, showServerVersion, useServerVersion,
  } = doc
  const {
    bookMaterials, sourceImages, linkedDocumentAssets, totalSourceCount, assetResources, assetResourcesLoaded,
    materialRemoval, setMaterialRemoval, materialActionError, setMaterialActionError,
    materialBusyId, assetUploadError, setAssetUploadError, imageError, setImageError,
    assetRemoval, setAssetRemoval, deletedBookMaterials, detachedAssetResources,
    prepareMaterialRemoval, confirmMaterialRemoval, restoreBookMaterial, runMaterialOperation,
    unlinkSourceAsset, restoreNotebookAsset, insertSourceAsset, uploadImage,
  } = resources
  const {
    uploadBatch, uploadBatchId, setUploadBatchId, generationJob, setGenerationJob,
    generationBusy, generationError, setGenerationError, uploadProgress, setUploadProgress,
    uploadError, allowDuplicateUploads, setAllowDuplicateUploads,
    pendingReadCount, generationStatusCoveredByToast, uploadFilesWithOptions, startManualGeneration,
    handleUploadMaterial: runUploadMaterial,
    retryUploadProgress: runRetryUploadProgress, retryGenerationJob, cancelGenerationJob,
  } = generation

  const handleUploadMaterial = (event: ChangeEvent<HTMLInputElement>) => {
    void runUploadMaterial(event).then(() => setResourcesOpen(true))
  }

  const retryUploadProgress = async (localPdf = false) => {
    const outcome = await runRetryUploadProgress(localPdf)
    if (outcome === 'pick-file') setGenerationModal({ mode: 'upload' })
  }

  const refreshPendingRevisions = useCallback(async () => {
    if (!notebookId || typeof api.listNotebookEditSuggestions !== 'function') return
    try {
      const rows = await api.listNotebookEditSuggestions(notebookId)
      if (Array.isArray(rows)) {
        const count = rows.filter((row) =>
          row.status === 'pending' && row.operations.some((item) => item.op === 'replace_selection'),
        ).length
        setPendingRevisionCount(count)
      }
    } catch {
      // Non-blocking badge fetch; ignore silently if endpoint unavailable.
    }
  }, [notebookId])

  useEffect(() => {
    if (!loaded || !notebookId) return
    void refreshPendingRevisions()
  }, [loaded, notebookId, refreshPendingRevisions])

  /* 点击外部关闭资料项原生 details 操作菜单 */
  useEffect(() => {
    const dismissMaterialMenus = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      document.querySelectorAll<HTMLDetailsElement>('.notebook-document-material-actions[open]').forEach((menu) => {
        if (!target || !menu.contains(target)) menu.open = false
      })
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      document.querySelectorAll<HTMLDetailsElement>('.notebook-document-material-actions[open]').forEach((menu) => {
        menu.open = false
      })
    }
    document.addEventListener('mousedown', dismissMaterialMenus)
    window.addEventListener('keydown', onEscape)
    return () => {
      document.removeEventListener('mousedown', dismissMaterialMenus)
      window.removeEventListener('keydown', onEscape)
    }
  }, [])

  function openSelectionRevision() {
    const editor = editorRef.current?.editor
    const target = editor ? readRevisionSelection(editor) : undefined
    if (target && editor) setRevisionTarget({ selection: target, document: editor.state.doc })
    else setNotice('请选择同一段落、列表项或单元格中的文字，也可以点选一个独立公式。')
  }

  async function handleUploadSourceImage(event: ChangeEvent<HTMLInputElement>) {
    const result = await resources.handleUploadSourceImage(event)
    if (!result) return
    if (result.upload_batch_id) setUploadBatchId(result.upload_batch_id)
    setResourcesOpen(true)
  }

  async function removeNotebookAsset() {
    await resources.removeNotebookAsset(() => { if (linkedAssetId) closeAssetPreview() })
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(docToMarkdown(content))
      setNotice('本地草稿已复制为 Markdown。')
    } catch {
      setNotice('复制失败，请手动选择正文复制。')
    }
  }

  const headings = useMemo(() => extractOutline(content), [content])
  const linkedBlockId = useMemo(() => {
    const requestedId = linkedSectionId || linkedChapterId
    if (!requestedId) return
    if (content.content?.some((block) => block.attrs?.blockId === requestedId)) return requestedId
    if (linkedSectionId) return
    const legacyChapter = outline?.chapters.find((chapter) => chapter.id === linkedChapterId)
    return headings.find((heading) => heading.level === 1 && heading.text === legacyChapter?.title)?.id
  }, [content, headings, linkedChapterId, linkedSectionId, outline?.chapters])

  useDocumentReadingPosition({
    courseId, notebookId, editorRef, ready: loaded && editorReady,
    explicitLink: Boolean(linkedSectionId || linkedChapterId),
    onRestore: setActiveBlockId,
  })

  /* 未保存状态同步给全局布局：离开页面/切换课程时要能提醒 */
  useEffect(() => {
    setDocumentDirty(Boolean(loaded && dirty))
  }, [dirty, loaded, setDocumentDirty])
  useEffect(() => () => setDocumentDirty(false), [setDocumentDirty])

  /* 等待编辑器挂载后再按正式正文的块 ID 定位。 */
  useEffect(() => {
    if (!editorReady || !linkedBlockId || !editorRef.current) return
    editorRef.current.focusBlock(linkedBlockId, 'top')
    setActiveBlockId(linkedBlockId)
  }, [editorReady, linkedBlockId, linkedChapterId, linkedSectionId])

  useEffect(() => {
    if (!actionFeedback || actionFeedback.manualLink) return
    const timeout = window.setTimeout(() => setActionFeedback(undefined), 5000)
    return () => window.clearTimeout(timeout)
  }, [actionFeedback])

  useEffect(() => {
    if (!loaded || !assetResourcesLoaded || searchParams.get('synth') !== '1') return
    setGenerationModal({ mode: 'existing' })
    const next = new URLSearchParams(searchParams)
    next.delete('synth')
    setSearchParams(next, {replace:true, state:navigationState})
  }, [loaded,assetResourcesLoaded,searchParams,setSearchParams,navigationState])

  /* 从课程页「创建并上传」或「上传课程资料」进入时，自动打开上传与生成工作台。 */
  useEffect(() => {
    if (!uploadRequested || !loaded) return
    if (!isUnbound) void checkUploadReadiness()
    setGenerationModal({ mode: 'upload' })
    const next = new URLSearchParams(searchParams)
    next.delete('upload')
    setSearchParams(next, { replace: true, state: navigationState })
  }, [checkUploadReadiness, isUnbound, loaded, navigationState, searchParams, setSearchParams, uploadRequested])

  /* 正文滚动时自动联动高亮左侧目录当前章节（scroll-spy，兼容桌面端 canvas 与移动端 window 滚动）。 */
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !editorReady || headings.length === 0) return
    let frame = 0
    const updateActiveHeading = () => {
      frame = 0
      const editorDom = editorRef.current?.editor?.view?.dom
      if (!editorDom) return
      const isMobileScroll = window.innerWidth <= 760
      const referenceTop = isMobileScroll ? 0 : canvas.getBoundingClientRect().top
      let currentId: string | undefined
      for (const heading of headings) {
        const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(heading.id)
          : heading.id.replace(/["\\]/g, '\\$&')
        const element = editorDom.querySelector<HTMLElement>(`[data-block-id="${escapedId}"]`)
        if (!element) continue
        const top = element.getBoundingClientRect().top - referenceTop
        if (top <= 110) currentId = heading.id
        else break
      }
      if (currentId) setActiveBlockId((previous) => (previous === currentId ? previous : currentId))
    }
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(updateActiveHeading)
    }
    canvas.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      canvas.removeEventListener('scroll', onScroll)
      window.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [editorReady, headings])

  /* 支持 #block=<blockId> 精确锚点跳转 */
  useEffect(() => {
    if (!editorReady) return
    const hash = window.location.hash
    if (hash.startsWith('#block=')) {
      const targetId = decodeURIComponent(hash.slice('#block='.length))
      if (targetId) {
        editorRef.current?.focusBlock(targetId, 'top')
        setActiveBlockId(targetId)
      }
    }
  }, [editorReady, notebookId])

  const closeAssetPreview = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('asset'); next.delete('page'); next.delete('run')
    setSearchParams(next, { replace: true, state: navigationState })
  }

  const openFirstSourcePreview = () => {
    if (linkedAssetId) {
      closeAssetPreview()
      return
    }
    const firstAssetId = bookMaterials.find((item) => item.asset_id)?.asset_id
      ?? assetResources.find((item) => item.role === 'source_material')?.id
    if (!firstAssetId) {
      showNotebookResources()
      return
    }
    const next = new URLSearchParams(searchParams)
    next.set('asset', firstAssetId)
    next.delete('run')
    next.set('page', '1')
    setSourcePreviewMode('split')
    setSearchParams(next, { replace: true, state: navigationState })
  }

  async function saveAndLoadGeneratedContent() {
    if (syncingProtected) return
    setSyncingProtected(true)
    try {
      const saved = await save.saveNow()
      if (!saved) return
      const outcome = await doc.refreshIfNewer()
      if (outcome === 'updated') {
        void doc.reloadOutline().catch(() => undefined)
        setUploadProgress(null)
        setNotice('已保存你的修改并载入最新生成的笔记内容。')
      } else if (outcome === 'unchanged') {
        setUploadProgress(null)
        setNotice('已保存当前修改，正文已是最新版本。')
      } else {
        setNotice('已保存修改，但载入最新正文失败，请刷新页面核对。')
      }
    } finally {
      setSyncingProtected(false)
    }
  }

  async function handleModalSubmitUpload(
    files: File[],
    options: NotebookGenerationOptions & { allowDuplicate: boolean },
  ) {
    if (!files.length) { await resources.refreshAssetResources(); setResourcesOpen(true); return true }
    const ok = await uploadFilesWithOptions(files, options)
    if (ok) setResourcesOpen(true)
    return ok
  }

  async function handleModalSubmitExisting(
    assetIds: string[],
    options: Pick<NotebookGenerationOptions, 'style' | 'custom_instruction' | 'source_configs' | 'organization_mode' | 'include_blocks'>,
    fileNames: string[],
  ) {
    return startManualGeneration(assetIds, options, fileNames)
  }

  function handleCanvasDrop(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setCanvasDragOver(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length) setGenerationModal({ mode: 'upload', files: dropped })
  }

  const bridgeValue = useMemo<NotebookBridgeValue | null>(() => notebookId && loaded ? {
    courseId: isUnbound ? null : courseId,
    notebookId,
    title,
    revision: save.revision,
    editVersion,
    excerpt: excerptAroundSelection(content, selection?.text),
    selection,
    insertAI,
    isDirty: save.isDirty,
    adoptDocument,
  } : null, [adoptDocument, content, courseId, editVersion, insertAI, isUnbound, loaded, notebookId, save.isDirty, save.revision, selection, title])
  useRegisterNotebookBridge(bridgeValue)

  const wordCount = useMemo(() => countText(content), [content])

  function exportMarkdown() {
    const blob = new Blob([docToMarkdown(content)], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${title.trim() || '笔记'}.md`
    anchor.click()
    URL.revokeObjectURL(url)
    setNotice('已导出 Markdown。')
  }

  async function exportPdf() {
    const documentSnapshot = editorRef.current?.editor?.state.doc
    if (!documentSnapshot) return
    const win = window.open('', '_blank')
    if (!win) { setActionFeedback({ message: '浏览器阻止了打印窗口，请允许弹窗后重试。' }); return }
    try {
      win.opener = null
      win.document.body.textContent = '正在准备 PDF…'
      setActionFeedback({ message: '在打印窗口选择「另存为 PDF」。' })
      const { printNotebook } = await import('../features/notebook-editor/printNotebook')
      if (!win.closed) await printNotebook(win, documentSnapshot, title, document)
    } catch {
      win.close()
      setActionFeedback({ message: '无法打开 PDF 打印预览，请重试。' })
    }
  }

  async function copyNotebookLink() {
    const url = new URL(pathname, window.location.origin).href
    try {
      await navigator.clipboard.writeText(url)
      setActionFeedback({ message: '笔记链接已复制，可粘贴后打开这篇笔记。' })
    } catch {
      setActionFeedback({ message: '剪贴板不可用，请手动复制这篇笔记的链接。', manualLink: url })
    }
  }

  function showNotebookResources() {
    setLeftPanelCollapsed(false)
    setSidebarFocus((current) => (current === 'directory' ? 'all' : current))
    setResourcesOpen(true)
    const count = totalSourceCount
    setActionFeedback({ message: count ? `已展开本篇资料，共 ${count} 项。` : '这篇笔记还没有上传原始资料。' })
    requestAnimationFrame(() => {
      resourcesRef.current?.scrollIntoView?.({ block: 'start', inline: 'nearest' })
      resourcesToggle.current?.focus({ preventScroll: true })
    })
  }

  function openAssistant(action: AIAction) {
    window.dispatchEvent(new CustomEvent('notebuddy:open-assistant', {
      detail: { courseId: isUnbound ? null : courseId, notebookId, action, selection, revision: save.revision, title },
    }))
  }

  const [sourceTab, setSourceTab] = useState<'source' | 'note'>('source')
  const [viewMode, setViewMode] = useState<'edit' | 'read'>('edit')
  const [reviewMode, setReviewMode] = useState(false)
  const [annotationBlock, setAnnotationBlock] = useState<string>()
  const [marginNotesOpen, setMarginNotesOpen] = useState(false)
  const previousDirectory = useRef<boolean | undefined>(undefined)
  const activeLinkedAsset = linkedAssetId && assetResourcesLoaded && notebookId
    ? assetResources.find((item) => item.id === linkedAssetId && item.role === 'source_material')
    : undefined
  const showSplitSourcePreview = Boolean(linkedAssetId && assetResourcesLoaded && notebookId && activeLinkedAsset && sourcePreviewMode === 'split')
  const showModalSourcePreview = Boolean(linkedAssetId && assetResourcesLoaded && notebookId && (!activeLinkedAsset || sourcePreviewMode === 'modal'))

  useEffect(() => {
    if (loaded && editorReady && notebookId) {
      recordRecentNotebook(notebookId, courseId)
      if (courseId && typeof api.visitCourse === 'function') void api.visitCourse(courseId).catch(() => undefined)
      return trackReading()
    }
  }, [loaded, editorReady, notebookId, courseId])

  useEffect(() => {
    if (showSplitSourcePreview) {
      if (previousDirectory.current === undefined) previousDirectory.current = leftPanelCollapsed
      setLeftPanelCollapsed(true)
    } else if (previousDirectory.current !== undefined) {
      setLeftPanelCollapsed(previousDirectory.current)
      previousDirectory.current = undefined
    }
  }, [showSplitSourcePreview])

  if (!notebookId) return <section className="route-state-card" role="alert">笔记地址无效。</section>
  if (loadError) return <section className="route-state-card" role="alert"><h1>无法打开笔记</h1><p>{loadError}</p><Link className="primary-button link-button" to={back.path}>返回{back.title}</Link></section>

  const titleDirty = title !== (outline?.title ?? '')
  const displaySaveState = save.state === 'conflict' ? 'conflict'
    : save.state === 'error' || titleError ? 'error'
      : save.state === 'saving' || titleSaving ? 'saving'
        : save.state === 'unsaved' || titleDirty ? 'unsaved' : 'saved'
  const lastEditedAt = [save.lastSavedAt, lastTitleSavedAt]
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => serverDate(right).getTime() - serverDate(left).getTime())[0]
  const saveLabel = displaySaveState === 'conflict' ? '有冲突'
    : displaySaveState === 'error' ? titleError ? '名称保存失败' : '保存失败'
      : displaySaveState === 'saving' ? titleSaving ? '名称保存中…' : '保存中…'
        : displaySaveState === 'unsaved' ? titleDirty ? '名称待保存' : '待保存'
          : `已保存${lastEditedAt ? ` ${clock(lastEditedAt)}` : ''}`

  const sourceMaterialCount = totalSourceCount
  const showEmptyLaunchpad = loaded && !emptyDismissed && isDocumentEmpty(content) && !uploadProgress && !['pending', 'processing'].includes(generationJob?.status ?? '')
  const hasReadySources = bookMaterials.some((item) => item.status === 'completed' && Boolean(item.asset_id))
    || assetResources.some((item) => item.role === 'source_material' && item.state === 'ready')

  return <div className="notebook-document-page">
    <header className="notebook-document-topbar">
      <Link className="notebook-document-back" to={back.path} aria-label={`返回${back.title}`}>← <span>{back.title}</span></Link>
      <span className="notebook-document-top-separator" aria-hidden="true" />
      {courseId ? (
        <NotebookPicker courseName={course?.name ?? '课程'} courseId={courseId} currentId={notebookId}
          onSelect={id => navigate(`/courses/${encodeURIComponent(courseId)}/notebooks/${encodeURIComponent(id)}`, {
            state: navigationState,
          })} />
      ) : linkedCourses.length > 0 ? (
        <span className="notebook-document-top-course" title={linkedCourses.map((item) => item.name).join('、')}>
          {linkedCourses.slice(0, 2).map((item, idx) => (
            <span key={item.id}>
              {idx > 0 && ' · '}
              <Link to={`/courses/${encodeURIComponent(item.id)}`} style={{ color: 'inherit', textDecoration: 'none' }}>{item.name}</Link>
            </span>
          ))}
          {linkedCourses.length > 2 && ` +${linkedCourses.length - 2}`}
        </span>
      ) : <span className="notebook-document-top-course">未分类</span>}
      <span className="notebook-document-top-chevron" aria-hidden="true">›</span>
      <strong className="notebook-document-top-title" title={outline?.title}>{outline?.title ?? '正在读取笔记…'}</strong>

      <div className="notebook-document-top-actions">
        <button type="button" className="notebook-document-top-pill" aria-expanded={!leftPanelCollapsed} onClick={() => {
          if (leftPanelCollapsed && (canvasRef.current?.parentElement?.clientWidth ?? window.innerWidth) < 1080) setMarginNotesOpen(false)
          setLeftPanelCollapsed(v => !v)
        }}>目录</button>
        <div className="notebook-mode-switch" role="group" aria-label="阅读与编辑模式">
          {(['read', 'edit', 'review'] as const).map(mode => {
            const selected = mode === (reviewMode ? 'review' : viewMode)
            return <button key={mode} type="button" aria-pressed={selected}
              className={'notebook-document-top-pill' + (selected ? ' is-active' : '')}
              title={mode === 'review' ? '折叠证明和解答，点阅读或编辑退出复习' : undefined}
              onClick={() => {
                const next = mode === 'review'
                setViewMode(mode === 'edit' ? 'edit' : 'read')
                if (reviewMode !== next) {
                  setReviewMode(next)
                  window.dispatchEvent(new CustomEvent('notebuddy:review-mode', {detail:{active:next}}))
                }
              }}>{mode === 'read' ? '阅读' : mode === 'edit' ? '编辑' : '复习'}</button>
          })}
        </div>
        {showSplitSourcePreview && <button type="button" className="notebook-document-top-pill source-mobile-toggle" onClick={() => setSourceTab(v => v === 'source' ? 'note' : 'source')}>{sourceTab === 'source' ? '查看笔记' : '查看原文'}</button>}
        {!showSplitSourcePreview && (
          <button
            type="button"
            className={`notebook-document-top-pill${marginNotesOpen ? ' is-active' : ''}`}
            aria-pressed={marginNotesOpen}
            onClick={() => {
              if (!marginNotesOpen && (canvasRef.current?.parentElement?.clientWidth ?? window.innerWidth) < 1080) setLeftPanelCollapsed(true)
              setMarginNotesOpen(v => !v)
            }}
          >旁注</button>
        )}
        <button type="button" className="notebook-document-top-pill" onClick={() => window.dispatchEvent(new CustomEvent('notebuddy:open-assistant'))}>问助教</button>
        <span className={`notebook-document-save-status notebook-document-save-${displaySaveState}`} role="status" aria-live="polite">
          <span aria-hidden="true" />{saveLabel}
        </span>
        {sourceMaterialCount > 0 && (
          <button
            type="button"
            className={`notebook-document-top-pill${linkedAssetId ? ' is-active' : ''}`}
            onClick={openFirstSourcePreview}
            title={linkedAssetId ? '关闭资料对照面板' : '分屏对照原始资料'}
          >
            <IconSplitView /> 资料对照
          </button>
        )}
        {pendingRevisionCount > 0 && (
          <button
            type="button"
            className="notebook-document-top-pill is-highlight"
            onClick={() => setRevisionTarget('pending')}
            title={`有 ${pendingRevisionCount} 条待审 AI 修订`}
          >
            待审修订 <span className="notebook-document-badge">{pendingRevisionCount}</span>
          </button>
        )}
        <div className="notebook-document-history-actions" role="group" aria-label="撤销与重做">
          <button type="button" disabled={viewMode !== 'edit'} onClick={() => editorRef.current?.undo()} title="撤销（Ctrl+Z）" aria-label="撤销">↶</button>
          <button type="button" disabled={viewMode !== 'edit'} onClick={() => editorRef.current?.redo()} title="重做（Ctrl+Shift+Z）" aria-label="重做">↷</button>
        </div>
        <NotebookActionsMenu key={notebookId} actions={[
          { label: '立即保存', group: '文档', shortcut: 'Ctrl+S', run: () => void save.saveNow() },
          { label: '历史版本', group: '文档', run: () => setHistoryOpen(true) },
          { label: 'AI 修订', group: 'AI 与溯源', run: openSelectionRevision, disabled: !editorReady },
          { label: '待审修订', group: 'AI 与溯源', run: () => setRevisionTarget('pending') },
          { label: '导出 Markdown', group: '导出与分享', run: exportMarkdown },
          { label: '导出 PDF', group: '导出与分享', run: exportPdf, disabled: !editorReady },
          { label: '复制笔记链接', group: '导出与分享', run: copyNotebookLink },
          { label: '查看此段来源', group: '来源与资料', disabled: !editorReady, run: () => {
            const blockId = editorRef.current?.getCurrentBlockId()
            if (blockId) setSourceBlockId(blockId)
            else setNotice('请先在正文点选要核对的段落。')
          } },
          { label: '查看本篇资料', group: '来源与资料', run: showNotebookResources },
        ]} />
      </div>
      {actionFeedback && <div className="notebook-document-action-toast" role="status">
        <div>{actionFeedback.message}
          {actionFeedback.manualLink && <input readOnly value={actionFeedback.manualLink} aria-label="笔记链接"
            onFocus={(event) => event.currentTarget.select()} />}
        </div>
        <button type="button" aria-label="关闭操作提示" onClick={() => setActionFeedback(undefined)}>×</button>
      </div>}
    </header>

    {(notice || save.error || draftFound || documentWarning || imageError) && (
      <div className="notebook-document-alerts">
        {notice && <div className="notebook-document-notice" role="status"><span>{notice}</span><button type="button" onClick={() => setNotice(undefined)} aria-label="关闭提示">×</button></div>}
        {save.error && <div className="notebook-document-banner is-error" role="alert">
          <span>{save.error}</span>
          {save.state === 'conflict'
            ? <div><button type="button" onClick={() => save.setConflictOpen(true)}>处理冲突</button><button type="button" onClick={() => void showServerVersion()}>查看服务器版本</button><button type="button" onClick={() => void copyDraft()}>复制本地草稿</button></div>
            : <button type="button" onClick={() => save.retry()}>重试保存</button>}
        </div>}
        {draftFound && <div className="notebook-document-banner" role="status">
          <span>发现 {clock(draftFound.updatedAt)} 的本地草稿，与服务器版本不同。</span>
          <div><button type="button" onClick={restoreDraft}>恢复草稿</button><button type="button" onClick={() => void discardDraft()}>忽略</button></div>
        </div>}
        {documentWarning && <div className="notebook-document-banner" role="alert">{documentWarning}</div>}
        {imageError && <div className="notebook-document-banner is-error" role="alert"><span>{imageError}</span><button type="button" onClick={() => setImageError(undefined)}>关闭</button></div>}
      </div>
    )}

    <div className={`notebook-document-workspace${marginNotesOpen && !showSplitSourcePreview ? ' has-margin-notes' : ''}${leftPanelCollapsed ? ' is-left-panel-collapsed' : ''}${showSplitSourcePreview ? ' has-source-split' : ''}${sourceTab === 'note' ? ' source-show-note' : ''}`}>
      <aside className="notebook-document-sidebar" aria-label="资料与目录">
        <div className="notebook-document-sidebar-heading">
          <span>资料与目录</span>
          <button type="button" aria-label={leftPanelCollapsed ? '展开资料与目录' : '收起资料与目录'} aria-expanded={!leftPanelCollapsed} onClick={() => setLeftPanelCollapsed((value) => !value)}>
            {leftPanelCollapsed ? <IconSidebarExpand /> : <IconSidebarCollapse />}
          </button>
        </div>
        <div className="notebook-sidebar-filter" role="group" aria-label="侧栏视图切换">
          <button type="button" className={sidebarFocus === 'all' ? 'is-active' : ''} onClick={() => { setSidebarFocus('all'); setDirectoryOpen(true); setResourcesOpen(true) }}>全部</button>
          <button type="button" className={sidebarFocus === 'directory' ? 'is-active' : ''} onClick={() => { setSidebarFocus('directory'); setDirectoryOpen(true) }}>目录{headings.length ? ` ${headings.length}` : ''}</button>
          <button type="button" className={sidebarFocus === 'materials' ? 'is-active' : ''} onClick={() => { setSidebarFocus('materials'); setResourcesOpen(true) }}>资料{sourceMaterialCount ? ` ${sourceMaterialCount}` : ''}</button>
        </div>

        <section className={`notebook-document-sidebar-section notebook-document-sidebar-directory${sidebarFocus === 'materials' ? ' is-hidden-by-filter' : ''}${sidebarFocus === 'directory' ? ' is-expanded-focus' : ''}`}>
          <button className="notebook-document-section-toggle" type="button" aria-expanded={directoryOpen} onClick={() => setDirectoryOpen((value) => !value)}>
            <strong>笔记目录</strong><small>{headings.length ? `${headings.length} 个标题` : '随标题更新'}</small><span className={`notebook-document-section-chevron${directoryOpen ? ' is-open' : ''}`} aria-hidden="true">›</span>
          </button>
          {directoryOpen && <nav className="notebook-document-section-body" aria-label="笔记目录">
            <LearningOutlinePanel
              content={content}
              activeBlockId={activeBlockId}
              onJump={(blockId) => {
                editorRef.current?.focusBlock(blockId, 'top')
                setActiveBlockId(blockId)
                setAnnotationBlock(blockId)
                if (window.innerWidth <= 760) setLeftPanelCollapsed(true)
              }}
            />
          </nav>}
        </section>

        <div className="nb-source-tools" hidden={!isUnbound && sidebarFocus !== 'materials'}>
        {isUnbound ? <SourceUploadPanel progressOnly={sidebarFocus !== 'materials'} notebookId={notebookId} onOpenSettings={openSettings ?? undefined}
          onDocumentUpdated={() => void refreshNotebookAfterUpload('unbound-upload')} /> : <div className={`notebook-sidebar-upload-card${wordCount > 0 ? ' has-content' : ''}`}>
        <input ref={fileInput} className="notebook-document-file-input" type="file" accept=".pptx,.pdf,.docx" multiple onChange={(event) => void handleUploadMaterial(event)} aria-label="选择课程资料" />
        <input ref={sourceImageInput} className="notebook-document-file-input" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(event) => void handleUploadSourceImage(event)} aria-label="选择原始图片资料" />

        {pendingReadCount > 0 && !uploadProgress && <NotebookProcessingProgress phase="parsing" batch={uploadBatch} />}
        <button className="notebook-document-upload" type="button" disabled={busy || uploadReadiness === 'checking'}
          onClick={() => setGenerationModal({ mode: 'upload' })}>
          <IconPlus width={16} height={16} />{uploadProgress?.phase === 'uploading' ? '上传中…' : '上传资料'}
        </button>
        {hasReadySources && (
          <button type="button" className="notebook-sidebar-mini-btn is-full" disabled={busy || generationBusy}
            title="基于本篇已解析资料重新或补充生成笔记"
            onClick={() => setGenerationModal({ mode: 'existing' })}>
            <IconSparkles /><span>生成笔记</span>
          </button>
        )}
        <SourceUploadNotice compact status={uploadReadiness} onOpenSettings={openSettings ?? undefined} />
        <details className="notebook-upload-advanced">
          <summary>高级上传选项</summary>
          <label className="notebook-document-duplicate-option">
            <input type="checkbox" checked={allowDuplicateUploads}
              onChange={(event) => setAllowDuplicateUploads(event.target.checked)} />
            相同文件也作为新资料导入
          </label>
        </details>
        </div>}
        </div>

        {uploadError && <p className="notebook-document-sidebar-error" role="alert">{uploadError}</p>}
        {assetUploadError && <p className="notebook-document-sidebar-error" role="alert">{assetUploadError}</p>}
        {generationError && <p className="notebook-document-sidebar-error" role="alert">{generationError}</p>}
        {!generationStatusCoveredByToast && generationJob && ['pending', 'processing', 'cancel_requested'].includes(generationJob.status) && <p className="notebook-document-sidebar-empty" role="status">{generationJob.status === 'pending' ? '等待 AI 补充正文…' : generationJob.status === 'cancel_requested' ? '正在取消…' : 'AI 正在补充正文…'}</p>}
        {!isUnbound && !generationStatusCoveredByToast && generationJob && ['pending', 'processing'].includes(generationJob.status) && <>
          {!uploadProgress && <NotebookProcessingProgress phase="generating" generationJob={generationJob} />}
          <button className="notebook-document-import" type="button" disabled={generationBusy}
            onClick={() => void cancelGenerationJob()}>取消生成</button>
        </>}
        {!generationStatusCoveredByToast && generationJob?.status === 'failed' && <button className="notebook-document-import" type="button" disabled={generationBusy} onClick={() => void retryGenerationJob()}>重试 AI 整理</button>}
        {!generationStatusCoveredByToast && generationJob?.status === 'completed' && <p className="notebook-document-sidebar-empty" role="status">AI 补充内容已写入正式正文</p>}

        <section ref={resourcesRef} className={`notebook-document-sidebar-section notebook-document-materials-section${sidebarFocus === 'directory' ? ' is-hidden-by-filter' : ''}`}>
          <button ref={resourcesToggle} className="notebook-document-section-toggle" type="button" aria-expanded={resourcesOpen} onClick={() => setResourcesOpen((value) => !value)}>
            <strong>本篇资料</strong>
            {sourceMaterialCount > 0 && <small aria-hidden="true">{sourceMaterialCount}</small>}
            <span className={`notebook-document-section-chevron${resourcesOpen ? ' is-open' : ''}`} aria-hidden="true">›</span>
          </button>
          {resourcesOpen && <div className="notebook-document-section-body">
            {materialActionError && <p className="notebook-document-sidebar-error" role="alert">{materialActionError}</p>}
            {(bookMaterials.length > 0 || linkedDocumentAssets.length > 0) ? <ul className="notebook-document-material-list">{bookMaterials.map((material) => <li className="notebook-document-material-row" key={material.id}>
              <Link className={`notebook-document-material${linkedAssetId && linkedAssetId === material.asset_id ? ' is-active' : ''}`}
                to={courseId
                  ? `/courses/${courseId}/notebooks/${notebookId}${material.asset_id ? `?asset=${encodeURIComponent(material.asset_id)}` : ''}`
                  : `/notebooks/${notebookId}${material.asset_id ? `?asset=${encodeURIComponent(material.asset_id)}` : ''}`} title={material.original_filename}>
                <span className="notebook-document-file-icon" aria-hidden="true">{fileTypeBadge(material.original_filename)}</span>
                <span><strong>{material.original_filename}</strong><small className={`is-${material.status}`}>{material.status === 'completed' ? '已整理' : material.status === 'failed' ? `处理失败${material.document_warning ? ` · ${material.document_warning}` : ''}` : '正在整理'}</small></span>
              </Link>
              <details className="notebook-document-material-actions"><summary aria-label={`管理${material.original_filename}`}>⋯</summary>
                <div className="notebook-document-material-popover">
                  {['pending', 'processing'].includes(material.status) && material.asset_id && <button type="button" onClick={() => {
                    void api.cancelAssetProcessing(material.asset_id!).then(() => refreshCurrentMaterials()).catch(cause => setMaterialActionError(String(cause)))
                  }}>取消读取</button>}
                  {material.status === 'completed' && material.asset_id && (
                    <button type="button" disabled={generationBusy} onClick={() => setGenerationModal({ mode: 'existing' })}>
                      基于此资料生成笔记
                    </button>
                  )}
                  <button type="button" disabled={Boolean(materialBusyId)} onClick={() => void prepareMaterialRemoval(material)}>移除资料</button>
                  {material.status === 'failed'
                    ? <button type="button" disabled={Boolean(materialBusyId)} onClick={() => void runMaterialOperation(material.id, 'retry')}>用 DeepSeek 重试</button>
                    : <button type="button" disabled={Boolean(materialBusyId)} onClick={() => void runMaterialOperation(material.id, 'reparse')}>用 DeepSeek 重新读取</button>}
                </div>
              </details>
            </li>)}{linkedDocumentAssets.map((asset) => <li className="notebook-document-material-row" key={asset.id}>
              <Link className={`notebook-document-material${linkedAssetId === asset.id ? ' is-active' : ''}`}
                to={courseId
                  ? `/courses/${courseId}/notebooks/${notebookId}?asset=${encodeURIComponent(asset.id)}`
                  : `/notebooks/${notebookId}?asset=${encodeURIComponent(asset.id)}`} title={asset.original_name}>
                <span className="notebook-document-file-icon" aria-hidden="true">{fileTypeBadge(asset.original_name)}</span>
                <span><strong>{asset.original_name}</strong><small className="is-completed">{asset.state === 'ready' ? '已关联资料' : asset.state}</small></span>
              </Link>
              <details className="notebook-document-material-actions"><summary aria-label={`管理${asset.original_name}`}>⋯</summary>
                <div className="notebook-document-material-popover">
                  <button type="button" disabled={generationBusy} onClick={() => setGenerationModal({ mode: 'existing' })}>
                    基于此资料生成笔记
                  </button>
                  <button type="button" disabled={Boolean(materialBusyId)} onClick={() => void unlinkSourceAsset(asset)}>解除本篇关联</button>
                </div>
              </details>
            </li>)}</ul> : <p className="notebook-document-sidebar-empty">尚未上传资料</p>}
            {sourceImages.length > 0 && <div className="notebook-document-image-resources" aria-label="图片资源">
              <strong>图片资源</strong>
              {sourceImages.map((asset) => <div className="notebook-document-image-resource" key={asset.id}>
                <Link
                  className={`notebook-document-image-link${linkedAssetId === asset.id ? ' is-active' : ''}`}
                  to={courseId
                    ? `/courses/${courseId}/notebooks/${notebookId}?asset=${encodeURIComponent(asset.id)}`
                    : `/notebooks/${notebookId}?asset=${encodeURIComponent(asset.id)}`}
                  title={`预览 ${asset.original_name}`}
                >{asset.original_name}</Link>
                <button type="button" disabled={Boolean(materialBusyId)}
                  onClick={() => void insertSourceAsset(asset)}>插入正文</button>
                <button type="button" disabled={Boolean(materialBusyId)}
                  aria-label={`移除${asset.original_name}`}
                  onClick={() => setAssetRemoval(asset)}>移除</button>
              </div>)}
            </div>}
            {deletedBookMaterials.length > 0 && <details className="notebook-document-deleted-materials">
              <summary>可恢复资料 · {deletedBookMaterials.length}</summary>
              {deletedBookMaterials.map((material) => <div key={material.id}>
                <span>{material.original_filename}</span><button type="button" disabled={Boolean(materialBusyId)}
                  onClick={() => void restoreBookMaterial(material.id)}>{materialBusyId === material.id ? '恢复中…' : '恢复'}</button>
              </div>)}
            </details>}
            {detachedAssetResources.length > 0 && <details className="notebook-document-detached-assets">
              <summary>可恢复资源 · {detachedAssetResources.length}</summary>
              {detachedAssetResources.map((asset) => <div key={asset.id}>
                <span>{asset.original_name}</span>
                <button type="button" disabled={Boolean(materialBusyId)}
                  onClick={() => void restoreNotebookAsset(asset)}>
                  {materialBusyId === asset.id ? '恢复中…' : '恢复'}
                </button>
              </div>)}
            </details>}
          </div>}
        </section>
      </aside>

      <main
        ref={canvasRef}
        onClickCapture={event => {
          const block = (event.target as Element).closest<HTMLElement>('.nb-prosemirror > [data-block-id]')
          if (block?.dataset.blockId) setAnnotationBlock(block.dataset.blockId)
        }}
        className={`notebook-document-canvas${canvasDragOver ? ' is-dragover' : ''}`}
        aria-label="笔记正文"
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setCanvasDragOver(true)
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          setCanvasDragOver(false)
        }}
        onDrop={handleCanvasDrop}
      >
        {uploadProgress && <aside className={`notebook-document-progress-bar is-${uploadProgress.phase}`} role="status" aria-live="polite">
          <span className="notebook-document-progress-indicator" aria-hidden="true">{['complete', 'complete-protected'].includes(uploadProgress.phase) ? '✓' : uploadProgress.phase === 'failed' ? '!' : ''}</span>
          <div className="notebook-document-progress-copy">
            <div className="notebook-document-progress-headline">
              <strong>{uploadProgress.phase === 'uploading' ? '正在上传资料'
                : uploadProgress.phase === 'parsing' ? '正在解析资料'
                  : uploadProgress.phase === 'generating' ? '正在生成学习笔记'
                    : uploadProgress.phase === 'refreshing' ? '正在载入笔记正文'
                      : uploadProgress.phase === 'complete'
                        ? (uploadProgress.summary?.autoGenerate === false ? '资料已就绪' : '学习笔记已更新')
                        : uploadProgress.phase === 'complete-protected' ? '学习笔记已生成，已保留你的本地修改'
                        : uploadProgress.errorKind === 'parse' ? '资料解析未完成'
                          : uploadProgress.errorKind === 'generation' ? '学习笔记生成失败'
                            : uploadProgress.errorKind === 'refresh' ? '正文载入失败' : '资料上传失败'}</strong>
              {!['complete', 'complete-protected'].includes(uploadProgress.phase) && <ol className="notebook-document-progress-steps" aria-label="处理步骤">
                <li className={uploadProgress.phase === 'uploading' ? 'is-current' : 'is-complete'}>上传</li>
                <li className={uploadProgress.phase === 'parsing' || (uploadProgress.phase === 'failed' && uploadProgress.errorKind === 'parse') ? 'is-current' : ['generating', 'refreshing', 'complete'].includes(uploadProgress.phase) || (uploadProgress.phase === 'failed' && uploadProgress.errorKind !== 'parse' && uploadProgress.errorKind !== 'upload') ? 'is-complete' : ''}>解析</li>
                {uploadProgress.autoGenerate !== false && (
                  <li className={uploadProgress.phase === 'generating' || (uploadProgress.phase === 'failed' && uploadProgress.errorKind === 'generation') ? 'is-current' : ['refreshing', 'complete'].includes(uploadProgress.phase) || (uploadProgress.phase === 'failed' && uploadProgress.errorKind === 'refresh') ? 'is-complete' : ''}>生成笔记</li>
                )}
              </ol>}
            </div>
            <span>{uploadProgress.message ?? (uploadProgress.phase === 'uploading'
              ? `${uploadProgress.fileNames.length} 份资料正在上传。`
              : uploadProgress.phase === 'parsing'
                ? uploadProgress.fileNames.length === 1
                  ? `${uploadProgress.fileNames[0]} · ${uploadProgress.autoGenerate === false ? '解析完成后将保存在本篇资料。' : '解析完成后自动生成学习笔记。'}`
                  : uploadProgress.autoGenerate === false ? '等待资料解析完成。' : '等待资料解析完成，随后自动生成笔记。'
                : uploadProgress.phase === 'generating' ? '解析已完成，正在按学习结构整理并审读内容。'
                  : uploadProgress.phase === 'refreshing' ? '生成已完成，正在同步最新正文。'
                    : uploadProgress.phase === 'complete' ? '最新学习内容已写入正文。' : '请重试失败项。')}</span>
            {uploadProgress.summary && uploadProgress.phase === 'complete' && uploadProgress.summary.autoGenerate && (
              (uploadProgress.summary.newCount || uploadProgress.summary.extendCount || uploadProgress.summary.skipCount) ? (
                <div className="notebook-document-progress-summary">
                  {Boolean(uploadProgress.summary.newCount) && <span>新增 {uploadProgress.summary.newCount} 节</span>}
                  {Boolean(uploadProgress.summary.extendCount) && <span>补充 {uploadProgress.summary.extendCount} 节</span>}
                  {Boolean(uploadProgress.summary.skipCount) && <span>跳过已覆盖 {uploadProgress.summary.skipCount} 节</span>}
                </div>
              ) : null
            )}
            {uploadProgress.phase !== 'complete' && uploadProgress.phase !== 'complete-protected' && uploadProgress.phase !== 'failed'
              && <NotebookProcessingProgress phase={uploadProgress.phase}
                batch={uploadBatch?.id === uploadProgress.batchId ? uploadBatch : undefined} generationJob={generationJob} />}
          </div>
          <div className="notebook-document-progress-actions">
            {uploadProgress.phase === 'generating' && generationJob && ['pending', 'processing'].includes(generationJob.status) && (
              <button className="notebook-document-progress-secondary" type="button" disabled={generationBusy} onClick={() => void cancelGenerationJob()}>
                取消生成
              </button>
            )}
            {uploadProgress.phase === 'complete' && uploadProgress.summary?.firstNewBlockId && (
              <button
                className="notebook-document-progress-retry"
                type="button"
                onClick={() => {
                  const targetBlock = uploadProgress.summary?.firstNewBlockId
                  if (targetBlock) {
                    editorRef.current?.focusBlock(targetBlock, 'top', true)
                    setActiveBlockId(targetBlock)
                  }
                }}
              >
                定位到新增内容
              </button>
            )}
            {uploadProgress.phase === 'complete-protected' && (
              <button
                className="notebook-document-progress-retry"
                type="button"
                disabled={syncingProtected}
                onClick={() => void saveAndLoadGeneratedContent()}
              >
                {syncingProtected ? '同步中…' : '保存并载入新笔记'}
              </button>
            )}
            {uploadProgress.phase === 'failed' && uploadProgress.needsSettings && openSettings && (
              <button className="notebook-document-progress-secondary" type="button" onClick={openSettings}>
                设置 AI
              </button>
            )}
            {uploadProgress.phase === 'failed' && uploadProgress.batchId === uploadBatch?.id &&
              uploadBatch?.inputs.some(input => input.status === 'parse_failed' && input.can_retry_local_pdf) &&
              <button type="button" className="notebook-document-progress-retry" disabled={generationBusy} onClick={() => void retryUploadProgress(true)}>本地重试 PDF</button>}
            {uploadProgress.phase === 'failed' && <button className="notebook-document-progress-retry" type="button" disabled={generationBusy} onClick={() => void retryUploadProgress()}>
              {generationBusy ? '重试中…' : uploadProgress.errorKind === 'upload' ? '重新选择文件' : uploadProgress.errorKind === 'refresh' ? '重试载入' : '重试失败项'}
            </button>}
          </div>
          <button className="notebook-document-progress-close" type="button" aria-label="关闭处理提示；任务会继续" title="关闭提示，任务会继续" onClick={() => setUploadProgress(null)}>×</button>
        </aside>}

        {!loaded ? <div className="notebook-document-loading" role="status">正在读取笔记正文…</div> : <article className="notebook-document-paper">
          <input className="notebook-document-title" readOnly={viewMode === 'read'} value={title} onChange={(event) => { setTitle(event.target.value); setTitleError(undefined) }} onBlur={() => void renameTitle()} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} aria-label="笔记名称" maxLength={200} />
          <div className="notebook-document-meta">
            <span>{isDirect ? '全部笔记' : isUnbound ? '未分类' : course?.name ?? '课程'} · {sourceMaterialCount} 份资料 · 约 {wordCount.toLocaleString('zh-CN')} 字</span>
            {lastEditedAt && <span title={serverDate(lastEditedAt).toLocaleString('zh-CN')}>最后编辑 {clock(lastEditedAt)}</span>}
          </div>
          {titleError && <p className="notebook-document-error" role="alert">{titleError}</p>}
          {showEmptyLaunchpad && (
            <NotebookEmptyState
              hasExistingSources={hasReadySources}
              onOpenUploadModal={() => setGenerationModal({ mode: 'upload' })}
              onOpenExistingGenerate={() => setGenerationModal({ mode: 'existing' })}
              onDropFiles={(files) => setGenerationModal({ mode: 'upload', files })}
              onStartWriting={() => {
                setEmptyDismissed(true)
                editorRef.current?.focus()
              }}
            />
          )}
          <Suspense fallback={<div className="notebook-document-loading" role="status">正在打开编辑器…</div>}>
          <NotebookEditor
            ref={editorRef}
            initialContent={content}
            editable={viewMode === 'edit' && !revisionTarget}
            onChange={(nextDoc) => {
              if (!emptyDismissed) setEmptyDismissed(true)
              handleChange(nextDoc)
            }}
            onSelectionChange={setSelection}
            onRequestAI={(action) => openAssistant(action)}
            onRequestRevision={openSelectionRevision}
            onViewBlockSources={(blockId) => setSourceBlockId(blockId)}
            onUploadImage={uploadImage}
            onSaveShortcut={() => void save.saveNow()}
            onReady={(editor) => {
              editorReadyRef.current = true
              setEditorReady(true)
              // 草稿可能在编辑器初始化前恢复，此时仍须保留原保存基准。
              if (!save.isDirty()) {
                save.reset(editor.getJSON() as DocNode, save.revision, save.lastSavedAt)
              }
            }}
          />
          </Suspense>
        </article>}
      </main>

      {!showSplitSourcePreview && marginNotesOpen && notebookId && (
        <SmartMarginNotesLayer
          notebookId={notebookId}
          visible={marginNotesOpen}
          key={notebookId}
          onClose={() => setMarginNotesOpen(false)}
          activeBlockId={annotationBlock ?? editorRef.current?.getCurrentBlockId() ?? activeBlockId}
          onJumpToBlock={(blockId) => {
            if (canvasRef.current?.parentElement && canvasRef.current.parentElement.clientWidth < 1080) setMarginNotesOpen(false)
            editorRef.current?.focusBlock(blockId, 'top')
            setActiveBlockId(blockId)
          }}
        />
      )}

      {showSplitSourcePreview && <SourceSplitHandle />}
      {showSplitSourcePreview && activeLinkedAsset && (
        <DocumentSourcePreview
          key={`${activeLinkedAsset.id}:${linkedRunId ?? ''}:${linkedAssetPage}`}
          assetId={activeLinkedAsset.id}
          notebookId={notebookId}
          materialId={bookMaterials.find((item) => item.asset_id === activeLinkedAsset.id)?.id}
          initialRunId={linkedRunId}
          initialPage={Number.isInteger(linkedAssetPage) && linkedAssetPage > 0 ? linkedAssetPage : 1}
          fileName={activeLinkedAsset.original_name}
          mimeType={activeLinkedAsset.mime_type}
          originalUrl={activeLinkedAsset.content_url}
          mode="split"
          onToggleMode={() => setSourcePreviewMode('modal')}
          onClose={closeAssetPreview}
        />
      )}

      {generationModal && (
        <NotebookGenerationModal
          notebookId={notebookId}
          initialSelection={navigationState?.sourceIds}
          canApply={() => !draftFound && !save.isDirty()}
          onApplied={result => { if (!save.isDirty()) adoptDocument(result.content,result.revision,result.updated_at,editVersion) }}
          initialMode={generationModal.mode}
          initialFiles={generationModal.files}
          materials={bookMaterials}
          assetResources={assetResources}
          busy={busy || generationBusy}
          allowDuplicateDefault={allowDuplicateUploads}
          onOpenSettings={openSettings ?? undefined}
          onSubmitUpload={handleModalSubmitUpload}
          onSubmitExisting={handleModalSubmitExisting}
          onClose={() => setGenerationModal(null)}
        />
      )}

      {revisionTarget && <NotebookRevisionDialog notebookId={notebookId}
        target={revisionTarget === 'pending' ? undefined : revisionTarget.selection}
        revision={save.revision} isDirty={() => Boolean(draftFound) || save.isDirty()}
        prepare={async () => {
          if (revisionTarget === 'pending') return null
          const stillSelectedDocument = () => editorRef.current?.editor?.state.doc.eq(revisionTarget.document)
          if (!stillSelectedDocument()) return null
          if (draftFound || (save.isDirty() && !await save.saveNow()) || save.isDirty()) return null
          return stillSelectedDocument() ? save.getRevision() : null
        }}
        onApplied={(latest) => {
          const adopted = save.getRevision() === latest.revision - 1 &&
            adoptDocument(latest.content, latest.revision, latest.updated_at, editVersion)
          setNotice(adopted
            ? '修订已应用。可在「历史版本」恢复到修改前。'
            : '修订已保存。当前页面版本有变化，请重新打开笔记核对。')
          if (adopted) void doc.reloadOutline().catch(() => undefined)
          void refreshPendingRevisions()
        }}
        onClose={() => { setRevisionTarget(undefined); void refreshPendingRevisions() }} />}
      {sourceBlockId && <NotebookBlockSources key={sourceBlockId} notebookId={notebookId} blockId={sourceBlockId}
        onClose={() => setSourceBlockId(undefined)} onOpenPage={(assetId, runId, pageNumber) => {
          setSourceBlockId(undefined)
          setSourcePreviewMode('split')
          const next = new URLSearchParams(searchParams)
          next.set('asset', assetId)
          next.set('run', runId)
          next.set('page', String(pageNumber))
          setSearchParams(next, { replace: true, state: navigationState })
        }} />}
      {showModalSourcePreview && (() => {
        const asset = activeLinkedAsset
        const materialId = bookMaterials.find((item) => item.asset_id === asset?.id)?.id
        return asset ? <DocumentSourcePreview key={`${asset.id}:${linkedRunId ?? ''}:${linkedAssetPage}`}
          assetId={asset.id} notebookId={notebookId} materialId={materialId} initialRunId={linkedRunId}
          initialPage={Number.isInteger(linkedAssetPage) && linkedAssetPage > 0 ? linkedAssetPage : 1}
          fileName={asset.original_name} mimeType={asset.mime_type} originalUrl={asset.content_url}
          mode="modal" onToggleMode={() => setSourcePreviewMode('split')} onClose={closeAssetPreview} />
          : <div className="document-source-backdrop" role="presentation"><section className="document-source-dialog" role="alertdialog" aria-modal="true" aria-label="资料不可用">
            <p>这份资料不属于当前 Notebook 或已不可用。</p><button type="button" onClick={closeAssetPreview}>关闭</button>
          </section></div>
      })()}
      {materialRemoval && <ConfirmDialog
        eyebrow="Notebook 资料管理"
        title={`移除“${bookMaterials.find((item) => item.id === materialRemoval.id)?.original_filename ?? '这份资料'}”？`}
        description="资料会从当前 Notebook 隐藏，并进入可恢复资料列表。受保护的用户笔记不会被删除。"
        confirmLabel="确认移除资料" cancelLabel="保留资料" tone="danger"
        pending={Boolean(materialBusyId)} pendingLabel="正在移除…" error={materialActionError}
        onConfirm={() => void confirmMaterialRemoval()} onCancel={() => setMaterialRemoval(undefined)}>
        <div className="deletion-impact" aria-label="移除影响范围">
          <span><strong>{materialRemoval.impact.pages}</strong><small>个页面</small></span>
          <span><strong>{materialRemoval.impact.source_refs}</strong><small>条来源</small></span>
          <span><strong>{materialRemoval.impact.user_notes_protected}</strong><small>条受保护笔记</small></span>
        </div>
      </ConfirmDialog>}
      {assetRemoval && <ConfirmDialog
        eyebrow="Notebook 资源管理"
        title={`从本篇移除“${assetRemoval.original_name}”？`}
        description="此操作解除资源与当前 Notebook 的关联。源文件不会立即物理删除；正文附件或历史版本仍引用时会继续保留。"
        confirmLabel="确认移除" cancelLabel="保留资源" tone="danger"
        pending={Boolean(materialBusyId)} pendingLabel="正在移除…" error={materialActionError}
        onConfirm={() => void removeNotebookAsset()} onCancel={() => setAssetRemoval(undefined)} />}
    </div>

    {save.conflictOpen && <div className="nb-modal-backdrop" role="dialog" aria-modal="true" aria-label="保存冲突">
      <div className="nb-modal">
        <h2>这篇笔记已在别处更新</h2>
        <p>你的本地修改仍然保留。请选择要保留的版本，系统不会自动覆盖任何一方。</p>
        <ul className="notebook-document-conflict-list">
          <li>服务器版本：revision {save.revision}</li>
          <li>本地草稿：{wordCount} 字</li>
        </ul>
        <div className="nb-modal-actions is-stacked">
          <button type="button" onClick={() => void showServerVersion()}>查看服务器版本</button>
          <button type="button" onClick={() => void copyDraft()}>复制本地草稿</button>
          <button type="button" onClick={() => save.keepLocalDraft()}>保留本地草稿，暂停自动保存</button>
          <button type="button" className="is-danger" onClick={() => void save.overwriteServer()}>用本地版本覆盖服务器</button>
          <button type="button" className="primary-button" onClick={() => save.setConflictOpen(false)}>继续编辑</button>
        </div>
      </div>
    </div>}

    {conflictPreview && <div className="nb-modal-backdrop" role="dialog" aria-modal="true" aria-label="服务器版本预览">
      <div className="nb-modal is-wide">
        <h2>服务器上的最新版本</h2>
        <pre className="notebook-document-conflict-preview">{docToMarkdown(conflictPreview.content).slice(0, 12_000)}</pre>
        <div className="nb-modal-actions">
          <button type="button" onClick={() => setConflictPreview(null)}>返回</button>
          <button type="button" className="primary-button" onClick={useServerVersion}>用服务器版本替换编辑器</button>
        </div>
      </div>
    </div>}

    {historyOpen && <NotebookHistoryPanel
      notebookApi={notebookApi}
      notebookId={notebookId}
      beforeRestore={async () => {
        if (save.isDirty() && !await save.saveNow()) return null
        return save.isDirty() ? null : save.getRevision()
      }}
      onClose={() => setHistoryOpen(false)}
      onRestored={(document, revision, updatedAt) => {
        const normalized = normalizeDocument(document)
        editorRef.current?.replaceContent(normalized)
        setContent(normalized)
        setEditVersion((value) => value + 1)
        save.reset(normalized, revision, updatedAt)
        setHistoryOpen(false)
        setNotice('已恢复到选中的历史版本，并生成新的修订。')
      }}
    />}
  </div>
}

function NotebookHistoryPanel({ notebookApi, notebookId, beforeRestore, onClose, onRestored }: {
  notebookApi: ReturnType<typeof useNotebookIdentity>['api']
  notebookId: string
  beforeRestore: () => Promise<number | null>
  onClose: () => void
  onRestored: (content: DocNode, revision: number, updatedAt: string) => void
}) {
  const [items, setItems] = useState<Array<{ revision: number; origin: string; created_at: string }>>([])
  const [preview, setPreview] = useState<DocNode | null>(null)
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const dialogRef = useHistoryDialog(onClose, busy)

  useEffect(() => {
    let active = true
    void notebookApi.listRevisions().then((rows) => {
      if (active) setItems(rows)
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '历史版本读取失败')
    })
    return () => { active = false }
  }, [notebookApi, notebookId])

  async function loadPreview(revision: number) {
    if (busy) return
    setBusy(true)
    setSelectedRevision(revision)
    try {
      const snapshot = await notebookApi.getRevision(revision)
      setPreview(snapshot.content)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '版本内容读取失败')
    } finally { setBusy(false) }
  }

  async function restore() {
    if (selectedRevision === null || busy) return
    if (!window.confirm(`恢复 revision ${selectedRevision}？已保存的当前版本会保留在历史中，恢复操作会生成新修订。`)) return
    setBusy(true)
    try {
      const expectedRevision = await beforeRestore()
      if (expectedRevision === null) {
        setError('当前正文尚未保存，请先完成保存或处理冲突，再恢复历史版本。')
        return
      }
      const restored = await notebookApi.restoreRevision(selectedRevision, expectedRevision)
      onRestored(restored.content, restored.revision, restored.updated_at)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复失败')
    } finally { setBusy(false) }
  }

  return <div ref={dialogRef} className="nb-modal-backdrop" role="dialog" aria-modal="true" aria-label="历史版本" aria-busy={busy} tabIndex={-1}>
    <div className="nb-modal is-wide">
      <div className="nb-modal-head"><h2>历史版本</h2><button type="button" onClick={onClose} disabled={busy} aria-label="关闭">×</button></div>
      {error && <p className="notebook-document-error" role="alert">{error}</p>}
      <div className="notebook-document-history">
        <div className="notebook-document-history-list">
          {items.length ? items.map((item) => <button key={item.revision} type="button" disabled={busy} aria-pressed={selectedRevision === item.revision} className={selectedRevision === item.revision ? 'is-active' : ''} onClick={() => void loadPreview(item.revision)}>
            <strong>revision {item.revision}</strong>
            <span>{serverDate(item.created_at).toLocaleString('zh-CN')}</span>
            <small>{historyOriginLabel(item.origin)}</small>
          </button>) : <p className="notebook-document-sidebar-empty">还没有历史快照。</p>}
        </div>
        <div className="notebook-document-history-preview">
          {preview ? <pre>{docToMarkdown(preview).slice(0, 20_000)}</pre> : <p>选择左侧版本查看内容。</p>}
        </div>
      </div>
      <div className="nb-modal-actions">
        <button type="button" onClick={onClose} disabled={busy}>关闭</button>
        <button type="button" className="primary-button" disabled={selectedRevision === null || busy} onClick={() => void restore()}>恢复到此版本（生成新修订）</button>
      </div>
    </div>
  </div>
}
