/**
 * AI 画布主页面（里程碑 1 重构版）：
 * - 分层架构：domain/* 纯函数 + TopicCard / EdgeLayer / Minimap / CanvasDock / SearchPopover / WorkspaceDrawer
 * - 核心能力：多画布与乐观锁同步、Undo/Redo、框选群拖与磁吸对齐、Fit View、自动布局、语义缩放、快速查找、右侧统一工作抽屉
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent,
} from 'react'
import { useCanvasStore } from './useCanvasStore'
import { api } from '../../api'
import { CanvasMarkdown } from './CanvasMarkdown'
import { loadLibrary, type LibraryItem } from './storage'
import { LABEL_COLORS, type CanvasNode, type NodeLabel, type SuggestTreeNode } from './types'
import { MindmapView } from './MindmapView'
import type { Mindmap, SourcePreview } from '../../api/aiCanvas'
import { withApiBase } from '../../api/apiBase'
import {
  getAncestors,
  getHiddenDescendantCount,
  getVisibleNodeIds,
  resolveArrowNav,
} from './domain/graph'
import {
  computeAutoLayout,
  DEFAULT_NODE_H,
  DEFAULT_NODE_W,
  findNonOverlappingSlot,
  type NodeSize,
} from './domain/layout'
import { computeSnap, type SnapGuide } from './domain/snap'
import {
  computeFitView,
  rectsIntersect,
  screenToWorld,
  unionRects,
  zoomAtPoint,
  type Rect,
  type ViewState,
} from './domain/viewport'
import { TopicCard } from './nodes/TopicCard'
import { EdgeLayer } from './stage/EdgeLayer'
import { Minimap } from './stage/Minimap'
import { CanvasDock } from './controls/CanvasDock'
import { SearchPopover } from './controls/SearchPopover'
import { WorkspaceDrawer } from './chat/WorkspaceDrawer'
import {
  IconBookOpen,
  IconCornerDownRight,
  IconFileText,
  IconHelp,
  IconLayers,
  IconNetwork,
  IconPlus,
  IconSparkles,
  IconX,
} from './components/Icons'
import './ai-canvas.css'

const IMPORT_SUGGESTIONS: SuggestTreeNode[] = [
  {
    title: '基本概念',
    label: { text: '概念', color: 'forest' },
    children: [{ title: '定义与性质', label: { text: '定义', color: 'sage' }, children: [] }],
  },
  {
    title: '核心方法',
    label: { text: '方法', color: 'blue' },
    children: [{ title: '方法与步骤', label: { text: '方法', color: 'clay' }, children: [] }],
  },
]

function flattenTree(nodes: SuggestTreeNode[], depth = 0): Array<{ node: SuggestTreeNode; depth: number }> {
  return nodes.flatMap((n) => [{ node: n, depth }, ...flattenTree(n.children ?? [], depth + 1)])
}

function PreviewNode({ node, depth }: { node: SuggestTreeNode; depth: number }) {
  const rows = flattenTree([node], depth)
  return (
    <>
      {rows.map((r, i) => (
        <div key={i} className={`ac-preview-node${r.depth > 0 ? ' is-child' : ''}`} style={{ paddingLeft: r.depth * 22 }}>
          <span className="ac-preview-branch">{r.depth > 0 ? '└─' : '├─'}</span>
          <span className={`ac-node-label ac-node-label--${r.node.label?.color || 'sage'}`}>{r.node.label?.text || '概念'}</span>
          <span className="ac-preview-title">{r.node.title}</span>
        </div>
      ))}
    </>
  )
}

/** 右侧资料预览面板（memo 隔离，拖动节点时公式不重解析） */
const SourcePreviewPanel = memo(function SourcePreviewPanel({
  open,
  busy,
  preview,
  onToggle,
}: {
  open: boolean
  busy: boolean
  preview: SourcePreview | null
  onToggle: () => void
}) {
  if (!open) return null
  return (
    <aside className="ac-source-panel is-open" onMouseDown={(e) => e.stopPropagation()}>
      <div className="ac-source-head">
        <span className="ac-source-head-title"><IconBookOpen size={14} /> 资料预览</span>
        <button type="button" title="收起资料预览" onClick={onToggle}><IconX size={15} /></button>
      </div>
      <div className="ac-source-body">
        {busy ? (
          <p className="ac-ai-busy">正在加载资料…</p>
        ) : !preview ? (
          <p className="ac-hint-muted">当前画布没有可预览的资料，或资料无权访问。</p>
        ) : (
          <>
            <div className="ac-source-title">{preview.title}</div>
            {preview.kind === 'material' ? (
              preview.contentUrl ? (
                <>
                  <iframe className="ac-source-frame" src={withApiBase(preview.contentUrl)} title={`原课件：${preview.title}`} />
                  <div className="ac-source-foot">
                    <a href={withApiBase(preview.contentUrl)} target="_blank" rel="noreferrer">在新窗口打开原文件</a>
                  </div>
                </>
              ) : (
                <>
                  <p className="ac-hint-muted">原文件不可用，显示解析文本：</p>
                  <div className="ac-note-rendered ac-source-text">
                    <CanvasMarkdown content={preview.parsedText || '（暂无解析内容）'} normalizeMath />
                  </div>
                </>
              )
            ) : (
              <div className="ac-source-md"><CanvasMarkdown content={preview.markdown || '（暂无正文）'} normalizeMath /></div>
            )}
          </>
        )}
      </div>
    </aside>
  )
})

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export function AiCanvasPage() {
  const {
    store,
    canvas,
    ancestors,
    addDeepNode,
    editNode,
    sendMessage,
    stopGeneration,
    retryLastMessage,
    isNodeRunning,
    importMaterial,
    addSuggestedNodes,
    buildFullTree,
    generateNote,
    fetchSuggestions,
    fetchMindmap,
    saveNote,
    saveMindmap,
    pullLibrary,
    syncStatus,
    syncConflict,
    retrySync,
    saveConflictAsCopy,
    reloadFromRemote,
    addCanvas,
    renameCanvas,
    switchCanvas,
    removeCanvas,
    setView,
    moveNodes,
    setInteracting,
    removeNodes,
    subtreeStats,
    setNodeDisplay,
    toggleAllNodesDisplay,
    toggleNodeCollapsed,
    undo,
    redo,
    canUndo,
    canRedo,
  } = useCanvasStore()

  // ---- 选区、抽屉与舞台 UI 状态 ----
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const primarySelected = selectedIds[selectedIds.length - 1] ?? null
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const [chatOpen, setChatOpen] = useState(false)
  const [drawerDocked, setDrawerDocked] = useState(true)
  const [drawerWidth, setDrawerWidth] = useState(420)
  const [chatPinned, setChatPinned] = useState(true)
  const [askSelection, setAskSelection] = useState<{ text: string; x: number; y: number } | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [renamingCanvas, setRenamingCanvas] = useState(false)
  const [canvasTitleDraft, setCanvasTitleDraft] = useState('')

  const [selectMode, setSelectMode] = useState(false)
  const [spacePressed, setSpacePressed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [minimapOpen, setMinimapOpen] = useState(false)
  const [viewHistory, setViewHistory] = useState<ViewState[]>([])
  const [animatingView, setAnimatingView] = useState(false)

  // 节点实测宽高缓存（ResizeObserver 驱动）
  const [nodeSizes, setNodeSizes] = useState<Record<string, NodeSize>>({})
  const nodeSizesRef = useRef(nodeSizes)
  nodeSizesRef.current = nodeSizes
  const onMeasureNode = useCallback((id: string, size: NodeSize) => {
    setNodeSizes((prev) => {
      const cur = prev[id]
      if (cur && Math.abs(cur.w - size.w) < 1 && Math.abs(cur.h - size.h) < 1) return prev
      return { ...prev, [id]: size }
    })
  }, [])

  // 舞台尺寸测量
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState({ w: 1200, h: 760 })
  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 拖动预览、框选矩形与吸附辅助线
  const [dragOffsets, setDragOffsets] = useState<Record<string, { x: number; y: number }> | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [marquee, setMarquee] = useState<Rect | null>(null)

  // 弹窗与业务状态
  const [deepParent, setDeepParent] = useState<string | null>(null)
  const [deepTitle, setDeepTitle] = useState('')
  const [deepQuestion, setDeepQuestion] = useState('')
  const [editId, setEditId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editLabelText, setEditLabelText] = useState('')
  const [editLabelColor, setEditLabelColor] = useState('forest')
  const [importOpen, setImportOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [mindmapOpen, setMindmapOpen] = useState(false)
  const [sourcePanelOpen, setSourcePanelOpen] = useState(false)
  const [sourcePreview, setSourcePreview] = useState<SourcePreview | null>(null)
  const [sourceBusy, setSourceBusy] = useState(false)
  const [summaryTab, setSummaryTab] = useState<'map' | 'note'>('map')
  const [toast, setToast] = useState<string>()
  const [library, setLibrary] = useState<LibraryItem[]>(loadLibrary)
  const [pickedLibraryId, setPickedLibraryId] = useState<string | null>(null)
  const [suggestRootId, setSuggestRootId] = useState<string | null>(null)
  const [importNames, setImportNames] = useState<string[]>(['', '', ''])
  const [suggestTree, setSuggestTree] = useState<SuggestTreeNode[] | null>(null)
  const [suggestBusy, setSuggestBusy] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [noteEditing, setNoteEditing] = useState(false)
  const [noteBusy, setNoteBusy] = useState(false)
  const [mindmap, setMindmap] = useState<Mindmap | null>(null)
  const [mindmapBusy, setMindmapBusy] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ kind: 'node' | 'canvas'; id: string; x: number; y: number } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: 'node' | 'canvas'
    ids: string[]
    nodeCount: number
    messageCount: number
    name: string
  } | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? undefined : t)), 2400)
  }, [])

  // 右侧资料预览与工作抽屉在窄屏下智能互斥，宽屏可并存
  const toggleSourcePanel = useCallback(() => {
    setSourcePanelOpen((prev) => {
      const next = !prev
      if (next && stageSize.w < 1180 && drawerDocked) setChatOpen(false)
      return next
    })
  }, [stageSize.w, drawerDocked])

  const openChat = useCallback((id: string) => {
    setSelectedIds([id])
    setChatPinned(true)
    setChatOpen(true)
    if (stageSize.w < 1180 && drawerDocked) setSourcePanelOpen(false)
  }, [stageSize.w, drawerDocked])

  // 平滑切换视口（仅用于 Fit View / 查找跳转 / 返回视图）
  const animateToView = useCallback((nextView: ViewState, recordHistory = false) => {
    if (recordHistory) setViewHistory((prev) => [...prev.slice(-12), canvas.view])
    setAnimatingView(true)
    setView(nextView)
    window.setTimeout(() => setAnimatingView(false), 280)
  }, [canvas.view, setView])

  const getRightInset = useCallback(() => {
    let right = 16
    if (chatOpen && drawerDocked) right += drawerWidth
    if (sourcePanelOpen) right += 360
    return right
  }, [chatOpen, drawerDocked, drawerWidth, sourcePanelOpen])

  const visibleIds = useMemo(() => getVisibleNodeIds(canvas.nodes), [canvas.nodes])

  /** 焦点路径聚光灯：选中节点的整条祖先链 + 自身 */
  const activePathIds = useMemo(() => {
    const set = new Set<string>()
    if (!primarySelected || !canvas.nodes[primarySelected]) return set
    set.add(primarySelected)
    for (const a of getAncestors(canvas.nodes, primarySelected)) set.add(a.id)
    for (const id of selectedIds) set.add(id)
    return set
  }, [primarySelected, selectedIds, canvas.nodes])

  const chain = useMemo(
    () => (primarySelected ? getAncestors(canvas.nodes, primarySelected) : []),
    [primarySelected, canvas.nodes],
  )

  const allCompact = useMemo(() => {
    const arr = Object.values(canvas.nodes)
    return arr.length > 0 && arr.every((n) => n.display === 'compact')
  }, [canvas.nodes])

  const view = canvas.view
  const mapZoomMode = view.scale < 0.65

  // 适应全部可见节点
  const fitAllNodes = useCallback(() => {
    const rects: Rect[] = []
    for (const n of Object.values(canvas.nodes)) {
      if (!visibleIds.has(n.id)) continue
      const s = nodeSizesRef.current[n.id] ?? { w: DEFAULT_NODE_W, h: n.display === 'compact' ? 68 : DEFAULT_NODE_H }
      rects.push({ x: n.x, y: n.y, w: s.w, h: s.h })
    }
    const next = computeFitView(rects, stageSize.w, stageSize.h, {
      top: 68,
      bottom: 84,
      left: 24,
      right: getRightInset(),
    })
    if (next) animateToView(next, true)
  }, [canvas.nodes, visibleIds, stageSize.w, stageSize.h, getRightInset, animateToView])

  // 聚焦单个节点（若祖先折叠则先展开）
  const focusNode = useCallback((nodeId: string, openDrawer = false) => {
    const n = canvas.nodes[nodeId]
    if (!n) return
    for (const a of getAncestors(canvas.nodes, nodeId)) {
      if (a.collapsed) toggleNodeCollapsed(a.id)
    }
    setSelectedIds([nodeId])
    if (openDrawer) openChat(nodeId)
    const s = nodeSizesRef.current[nodeId] ?? { w: DEFAULT_NODE_W, h: DEFAULT_NODE_H }
    const next = computeFitView(
      [{ x: n.x, y: n.y, w: s.w, h: s.h }],
      stageSize.w,
      stageSize.h,
      { top: 68, bottom: 84, left: 24, right: getRightInset() },
      80,
      1.05,
    )
    if (next) animateToView(next, true)
  }, [canvas.nodes, toggleNodeCollapsed, openChat, stageSize.w, stageSize.h, getRightInset, animateToView])

  const handleAutoLayout = useCallback(() => {
    const patches = computeAutoLayout(canvas.nodes, nodeSizesRef.current)
    if (!patches.length) {
      showToast('当前节点已处于整齐排布')
      return
    }
    moveNodes(patches, '一键整理布局')
    showToast(`已整理 ${patches.length} 个节点（Ctrl+Z 可撤销）`)
    setTimeout(() => fitAllNodes(), 40)
  }, [canvas.nodes, moveNodes, showToast, fitAllNodes])

  // 选中被删除时收敛状态
  useEffect(() => {
    setSelectedIds((prev) => {
      const filtered = prev.filter((id) => Boolean(canvas.nodes[id]))
      return filtered.length === prev.length ? prev : filtered
    })
  }, [canvas.nodes])

  useEffect(() => {
    if (!primarySelected || !canvas.nodes[primarySelected]) setChatOpen(false)
  }, [primarySelected, canvas.nodes])

  // 资料预览加载
  const rootSourceId = Object.values(canvas.nodes).find((n) => n.kind === 'root')?.sourceMaterialId
  useEffect(() => {
    if (!sourcePanelOpen || !rootSourceId) { setSourcePreview(null); return }
    let alive = true
    setSourceBusy(true)
    void api.getSourcePreview(rootSourceId)
      .then((p) => { if (alive) { setSourcePreview(p); setSourceBusy(false) } })
      .catch(() => { if (alive) { setSourcePreview(null); setSourceBusy(false) } })
    return () => { alive = false }
  }, [sourcePanelOpen, rootSourceId])

  useEffect(() => {
    let alive = true
    void pullLibrary().then((rows) => { if (alive && rows) setLibrary(rows) })
    return () => { alive = false }
  }, [pullLibrary])

  // 框选 AI 回答追问浮标
  const onAnswerMouseUp = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { setAskSelection(null); return }
    const text = sel.toString().trim()
    if (!text) { setAskSelection(null); return }
    const range = sel.getRangeAt(0)
    const anchor = range.commonAncestorContainer
    const el = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement
    if (!el?.closest('.ac-msg-md')) { setAskSelection(null); return }
    const rect = range.getBoundingClientRect()
    setAskSelection({ text, x: rect.left + rect.width / 2, y: rect.top })
  }, [])

  const askFollowUp = () => {
    if (!askSelection || !primarySelected) return
    const slot = findNonOverlappingSlot(canvas.nodes, primarySelected, nodeSizesRef.current)
    const id = addDeepNode(primarySelected, askSelection.text.slice(0, 28), '', askSelection.text, slot)
    setAskSelection(null)
    window.getSelection()?.removeAllRanges()
    openChat(id)
    showToast('已建立追问节点，可直接提问')
  }

  useEffect(() => {
    const dismiss = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.ac-ask-float')) setAskSelection(null)
    }
    const closeMenu = () => setContextMenu(null)
    document.addEventListener('mousedown', dismiss)
    document.addEventListener('click', closeMenu)
    return () => {
      document.removeEventListener('mousedown', dismiss)
      document.removeEventListener('click', closeMenu)
    }
  }, [])

  const hasOpenModal = Boolean(
    deepParent || editId || importOpen || suggestRootId || previewOpen || summaryOpen || confirmDelete || mindmapOpen || noteOpen || helpOpen,
  )

  // ---- 全局键盘快捷键（输入框、弹窗打开与中文输入法合成期间自动放行） ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || hasOpenModal) return
      if (e.code === 'Space' && !isTypingTarget(e.target)) {
        setSpacePressed(true)
      }
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearchOpen(true)
        return
      }
      if (isTypingTarget(e.target)) return

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) {
          const label = redo()
          if (label) showToast(`已重做：${label}`)
        } else {
          const label = undo()
          if (label) showToast(`已撤销：${label}`)
        }
        return
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        const label = redo()
        if (label) showToast(`已重做：${label}`)
        return
      }
      if (e.key === 'Escape') {
        if (contextMenu) { setContextMenu(null); return }
        if (searchOpen) { setSearchOpen(false); return }
        if (historyOpen) { setHistoryOpen(false); return }
        if (marquee) { setMarquee(null); return }
        if (selectedIds.length) { setSelectedIds([]); setChatOpen(false); return }
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const nextId = resolveArrowNav(canvas.nodes, primarySelected, e.key, visibleIds)
        if (nextId) setSelectedIds([nextId])
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length > 0 && !confirmDelete) {
        e.preventDefault()
        const stats = subtreeStats(selectedIds)
        const firstName = canvas.nodes[selectedIds[0]]?.title || '未命名节点'
        setConfirmDelete({
          kind: 'node',
          ids: selectedIds,
          nodeCount: stats.nodeCount,
          messageCount: stats.messageCount,
          name: selectedIds.length > 1 ? `${firstName} 等 ${selectedIds.length} 项` : firstName,
        })
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [
    undo,
    redo,
    showToast,
    contextMenu,
    searchOpen,
    historyOpen,
    marquee,
    selectedIds,
    primarySelected,
    canvas.nodes,
    visibleIds,
    confirmDelete,
    subtreeStats,
    hasOpenModal,
  ])

  // ---- 拖拽（单节点 / 多选群拖 + 磁吸对齐）、平移与矩形框选 ----
  const dragRef = useRef<{
    ids: string[]
    sx: number
    sy: number
    origins: Record<string, { x: number; y: number }>
    moved: boolean
  } | null>(null)
  const dragOffsetsRef = useRef<Record<string, { x: number; y: number }> | null>(null)
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const marqueeRef = useRef<{ sx: number; sy: number; append: boolean; baseIds: string[] } | null>(null)
  const justDraggedRef = useRef(false)

  const onNodeMouseDown = useCallback((e: ReactMouseEvent, node: CanvasNode) => {
    if (e.button !== 0 || spacePressed) return
    e.stopPropagation()
    const idsToDrag = selectedSet.has(node.id) ? selectedIds : [node.id]
    if (!selectedSet.has(node.id) && !e.shiftKey) {
      setSelectedIds([node.id])
    }
    const origins: Record<string, { x: number; y: number }> = {}
    for (const id of idsToDrag) {
      const n = canvas.nodes[id]
      if (n) origins[id] = { x: n.x, y: n.y }
    }
    setInteracting(true)
    dragRef.current = { ids: idsToDrag, sx: e.clientX, sy: e.clientY, origins, moved: false }
  }, [spacePressed, selectedSet, selectedIds, canvas.nodes, setInteracting])

  const onNodeClick = useCallback((e: ReactMouseEvent, node: CanvasNode) => {
    e.stopPropagation()
    if (justDraggedRef.current) {
      justDraggedRef.current = false
      return
    }
    if (e.shiftKey) {
      setSelectedIds((prev) => (prev.includes(node.id) ? prev.filter((x) => x !== node.id) : [...prev, node.id]))
    } else {
      setSelectedIds([node.id])
    }
  }, [])

  const onStageMouseDown = (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('.ac-node')) return
    setHistoryOpen(false)
    const stageEl = stageRef.current
    if (!stageEl) return
    const rect = stageEl.getBoundingClientRect()
    const useMarquee = (selectMode && !spacePressed) || (e.shiftKey && !spacePressed)

    setInteracting(true)
    if (useMarquee) {
      const lx = e.clientX - rect.left
      const ly = e.clientY - rect.top
      marqueeRef.current = { sx: lx, sy: ly, append: e.shiftKey, baseIds: selectedIds }
      setMarquee({ x: lx, y: ly, w: 0, h: 0 })
    } else {
      panRef.current = { sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y }
      if (chatOpen && !drawerDocked && !chatPinned) setChatOpen(false)
    }
  }

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (dragRef.current) {
        const d = dragRef.current
        const rawDx = (e.clientX - d.sx) / view.scale
        const rawDy = (e.clientY - d.sy) / view.scale
        if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) {
          d.moved = true
        }
        if (!d.moved) return

        let finalDx = rawDx
        let finalDy = rawDy
        let guides: SnapGuide[] = []

        // 吸附对齐（按住 Alt 临时关闭）
        if (!e.altKey) {
          const movingRects: Rect[] = []
          const dragSet = new Set(d.ids)
          for (const id of d.ids) {
            const orig = d.origins[id]
            const n = canvas.nodes[id]
            if (!orig || !n) continue
            const s = nodeSizesRef.current[id] ?? { w: DEFAULT_NODE_W, h: n.display === 'compact' ? 68 : DEFAULT_NODE_H }
            movingRects.push({ x: orig.x + rawDx, y: orig.y + rawDy, w: s.w, h: s.h })
          }
          const movingBounds = unionRects(movingRects)
          if (movingBounds) {
            const others: Rect[] = []
            for (const n of Object.values(canvas.nodes)) {
              if (dragSet.has(n.id) || !visibleIds.has(n.id)) continue
              const s = nodeSizesRef.current[n.id] ?? { w: DEFAULT_NODE_W, h: n.display === 'compact' ? 68 : DEFAULT_NODE_H }
              others.push({ x: n.x, y: n.y, w: s.w, h: s.h })
            }
            const snap = computeSnap(movingBounds, others, view.scale, 6)
            finalDx += snap.dx
            finalDy += snap.dy
            guides = snap.guides
          }
        }

        const nextOffsets: Record<string, { x: number; y: number }> = {}
        for (const id of d.ids) {
          const orig = d.origins[id]
          if (orig) nextOffsets[id] = { x: Math.round(orig.x + finalDx), y: Math.round(orig.y + finalDy) }
        }
        dragOffsetsRef.current = nextOffsets
        setDragOffsets(nextOffsets)
        setSnapGuides(guides)
      } else if (marqueeRef.current && stageRef.current) {
        const m = marqueeRef.current
        const rect = stageRef.current.getBoundingClientRect()
        const lx = e.clientX - rect.left
        const ly = e.clientY - rect.top
        const box: Rect = {
          x: Math.min(m.sx, lx),
          y: Math.min(m.sy, ly),
          w: Math.abs(lx - m.sx),
          h: Math.abs(ly - m.sy),
        }
        setMarquee(box)

        // 计算框选命中的可见节点
        const tl = screenToWorld(box.x, box.y, view)
        const br = screenToWorld(box.x + box.w, box.y + box.h, view)
        const worldBox: Rect = { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y }
        const hits: string[] = []
        for (const n of Object.values(canvas.nodes)) {
          if (!visibleIds.has(n.id)) continue
          const s = nodeSizesRef.current[n.id] ?? { w: DEFAULT_NODE_W, h: n.display === 'compact' ? 68 : DEFAULT_NODE_H }
          if (rectsIntersect(worldBox, { x: n.x, y: n.y, w: s.w, h: s.h })) hits.push(n.id)
        }
        setSelectedIds(m.append ? Array.from(new Set([...m.baseIds, ...hits])) : hits)
      } else if (panRef.current) {
        const p = panRef.current
        setView({ scale: view.scale, x: p.ox + e.clientX - p.sx, y: p.oy + e.clientY - p.sy })
      }
    }

    const up = () => {
      if (dragRef.current) {
        if (dragRef.current.moved && dragOffsetsRef.current) {
          justDraggedRef.current = true
          const patches = Object.entries(dragOffsetsRef.current).map(([id, pos]) => ({ id, x: pos.x, y: pos.y }))
          moveNodes(patches, patches.length > 1 ? `移动 ${patches.length} 个节点` : '移动节点')
        }
        dragRef.current = null
        dragOffsetsRef.current = null
        setDragOffsets(null)
        setSnapGuides([])
      }
      if (marqueeRef.current) {
        marqueeRef.current = null
        setMarquee(null)
      }
      panRef.current = null
      setInteracting(false)
    }

    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
    return () => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }
  }, [canvas.nodes, visibleIds, view, moveNodes, setView, setInteracting])

  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const nextScale = view.scale * (e.deltaY < 0 ? 1.1 : 0.9)
    setView(zoomAtPoint(view, mx, my, nextScale))
  }

  const zoomCenter = useCallback((factor: number) => {
    setView(zoomAtPoint(view, stageSize.w / 2, stageSize.h / 2, view.scale * factor))
  }, [view, stageSize.w, stageSize.h, setView])

  // ---- 业务操作回调 ----
  const openDeep = useCallback((parentId: string) => {
    setDeepParent(parentId)
    setDeepTitle('')
    setDeepQuestion('')
  }, [])
  const isRootParent = deepParent ? canvas.nodes[deepParent]?.kind === 'root' : false
  const confirmDeep = () => {
    if (!deepParent) return
    const slot = findNonOverlappingSlot(canvas.nodes, deepParent, nodeSizesRef.current)
    const id = addDeepNode(deepParent, deepTitle, deepQuestion, undefined, slot)
    setSelectedIds([id])
    setDeepParent(null)
    if (deepQuestion.trim()) {
      openChat(id)
      showToast('已创建节点并向 AI 发起提问')
    } else {
      showToast(deepTitle.trim() ? `已创建节点：${deepTitle.trim()}` : '已创建未命名节点')
    }
  }

  const openEdit = useCallback((id: string) => {
    const n = canvas.nodes[id]
    setEditId(id)
    setEditTitle(n?.title || '')
    setEditLabelText(n?.label?.text || '标签')
    setEditLabelColor(n?.label?.color || 'forest')
  }, [canvas.nodes])
  const confirmEdit = () => {
    if (!editId) return
    const label: NodeLabel = { text: editLabelText.trim() || '标签', color: editLabelColor }
    editNode(editId, editTitle, label)
    setEditId(null)
    showToast(`已保存：${editTitle.trim() || '未命名'}`)
  }

  const confirmImport = () => {
    const picked = library.find((item) => item.id === pickedLibraryId)
    if (!picked) { showToast('请先选择一个已有资料'); return }
    const meta = `${picked.kind === 'material' ? '已解析课件' : picked.kind === 'notebook' ? '已有笔记' : '导入资料'} · ${picked.meta}`
    const rootId = importMaterial(picked.title, meta, picked.id)
    setImportOpen(false)
    setPickedLibraryId(null)
    setSelectedIds([rootId])
    showToast(`已导入「${picked.title}」`)
  }

  const suggestions = suggestBusy ? [] : suggestTree ?? IMPORT_SUGGESTIONS
  const startSuggest = useCallback((rootId: string) => {
    setSuggestRootId(rootId)
    setImportNames([])
    setSuggestTree(null)
    setSuggestBusy(true)
    void fetchSuggestions(rootId).then((tree) => {
      const used = tree ?? IMPORT_SUGGESTIONS
      setSuggestTree(tree)
      setImportNames(used.map((n) => n.title))
      setSuggestBusy(false)
      if (!tree) showToast('AI 暂不可用，已提供示例结构')
    })
  }, [fetchSuggestions, showToast])

  const confirmSuggest = () => {
    if (!suggestRootId) return
    const titles = importNames.map((t) => t.trim()).filter(Boolean)
    if (!titles.length) { showToast('请至少保留一个标题'); return }
    const labels = suggestions.slice(0, titles.length).map((s) => s.label)
    addSuggestedNodes(suggestRootId, titles, labels)
    setSuggestRootId(null)
    setImportNames([])
    setSuggestTree(null)
    showToast(`已建立 ${titles.length} 个一级节点`)
  }

  const applyFullTree = () => {
    if (!suggestRootId) return
    buildFullTree(suggestRootId, suggestions)
    setPreviewOpen(false)
    setSuggestRootId(null)
    setImportNames([])
    setSuggestTree(null)
    showToast('已按 AI 结构生成整张画布（Ctrl+Z 可一键撤销）')
    setTimeout(() => fitAllNodes(), 60)
  }

  const doGenerateMindmap = () => {
    setMindmapBusy(true)
    void fetchMindmap().then((g) => { setMindmap(g); setMindmapBusy(false) })
  }
  const doGenerateNote = () => {
    setNoteBusy(true)
    setNoteEditing(false)
    void generateNote().then((t) => { setNoteText(t); setNoteBusy(false) })
  }
  const openSummary = (tab: 'map' | 'note') => {
    setSummaryTab(tab)
    setSummaryOpen(true)
    if (tab === 'map' && !mindmap && canvas.mindmap) setMindmap(canvas.mindmap)
    if (tab === 'note' && !noteText && canvas.note) setNoteText(canvas.note)
  }

  const requestDeleteNode = useCallback((id: string) => {
    const ids = selectedSet.has(id) && selectedIds.length > 1 ? selectedIds : [id]
    const stats = subtreeStats(ids)
    const first = canvas.nodes[ids[0]]
    setConfirmDelete({
      kind: 'node',
      ids,
      nodeCount: stats.nodeCount,
      messageCount: stats.messageCount,
      name: ids.length > 1 ? `${first?.title || '未命名节点'} 等 ${ids.length} 项` : (first?.title || '未命名节点'),
    })
  }, [selectedSet, selectedIds, subtreeStats, canvas.nodes])

  const executeDelete = () => {
    if (!confirmDelete) return
    if (confirmDelete.kind === 'node') {
      removeNodes(confirmDelete.ids)
      showToast(`已删除 ${confirmDelete.nodeCount} 个节点（按 Ctrl+Z 可撤销）`)
    } else {
      removeCanvas(confirmDelete.ids[0])
      showToast(`已删除画布「${confirmDelete.name}」`)
    }
    setConfirmDelete(null)
  }

  const toggleNodeDisplay = useCallback((id: string) => {
    const n = canvas.nodes[id]
    if (!n) return
    setNodeDisplay([id], n.display === 'compact' ? 'summary' : 'compact')
  }, [canvas.nodes, setNodeDisplay])

  const handleToggleCollapse = useCallback((id: string) => {
    toggleNodeCollapsed(id)
    // 若当前选中的后代被折叠，自动将焦点上移到该折叠节点
    if (primarySelected && primarySelected !== id) {
      const anc = getAncestors(canvas.nodes, primarySelected)
      if (anc.some((a) => a.id === id)) setSelectedIds([id])
    }
  }, [toggleNodeCollapsed, primarySelected, canvas.nodes])

  const nodeCount = Object.keys(canvas.nodes).length
  const syncIsWarning = /失败|未同步|云端不可用|冲突|不足/.test(syncStatus)
  const dockRightInset = (chatOpen && drawerDocked ? drawerWidth + 16 : 0) + (sourcePanelOpen ? 372 : 0)

  return (
    <div
      className={`ac-page${selectMode && !spacePressed ? ' is-select-mode' : ''}${spacePressed ? ' is-pan-mode' : ''}${chatOpen && drawerDocked ? ' has-docked-drawer' : ''}`}
      style={{ ['--ac-right-inset' as string]: `${dockRightInset}px` }}
    >
      {/* 顶栏：左侧极简定位胶囊 + 右侧低频全局入口 */}
      <div className="ac-topbar">
        <div className="ac-crumb">
          <button
            type="button"
            className={`ac-crumb-btn${historyOpen ? ' is-active' : ''}`}
            onClick={() => setHistoryOpen((v) => !v)}
            title="切换或新建画布"
          >
            <IconLayers size={14} />
            <span>画布</span>
          </button>

          <span className="ac-crumb-sep">/</span>

          {renamingCanvas ? (
            <input
              className="ac-canvas-title-input"
              value={canvasTitleDraft}
              autoFocus
              onChange={(e) => setCanvasTitleDraft(e.target.value)}
              onBlur={() => { renameCanvas(canvasTitleDraft); setRenamingCanvas(false) }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { renameCanvas(canvasTitleDraft); setRenamingCanvas(false) }
                if (e.key === 'Escape') setRenamingCanvas(false)
              }}
            />
          ) : (
            <button
              type="button"
              className="ac-canvas-title-btn"
              title="双击重命名画布"
              onDoubleClick={() => { setCanvasTitleDraft(canvas.title); setRenamingCanvas(true) }}
            >
              {canvas.title || '未命名画布'}
            </button>
          )}

          {chain.length > 0 && (
            <div className="ac-crumb-chain">
              {chain.slice(-2).map((n) => (
                <span key={n.id} className="ac-crumb-seg">
                  <span className="ac-crumb-sep">›</span>
                  <button type="button" className="ac-crumb-item" onClick={() => focusNode(n.id, true)}>
                    {n.title || '未命名'}
                  </button>
                </span>
              ))}
            </div>
          )}

          <span className={`ac-sync-pill${syncIsWarning ? ' is-warn' : ''}`} role="status" title={syncStatus}>
            <span className="ac-sync-dot" />
            <span className="ac-sync-text">{syncStatus}</span>
            {syncIsWarning && !syncConflict && (
              <button type="button" className="ac-sync-retry" onClick={retrySync}>重试</button>
            )}
          </span>
        </div>

        <div className="ac-toolbar">
          <button type="button" className="is-accent" onClick={() => setImportOpen(true)} title="从课程资料库导入">
            <IconPlus size={14} /><span>导入资料</span>
          </button>
          <button
            type="button"
            className={sourcePanelOpen ? 'is-active' : ''}
            onClick={toggleSourcePanel}
            disabled={!rootSourceId}
            title={rootSourceId ? '展开/收起资料预览' : '当前画布暂无关联资料'}
          >
            <IconBookOpen size={14} /><span>资料</span>
          </button>
          <span className="ac-toolbar-sep" />
          <button type="button" className="is-teal" onClick={() => openSummary('map')} title="生成知识导图或学习笔记">
            <IconSparkles size={14} /><span>总结</span>
          </button>
          <button type="button" className={canvas.mindmap ? 'is-accent-soft' : ''} onClick={() => setMindmapOpen(true)} title="查看已保存的知识导图">
            <IconNetwork size={14} /><span>导图</span>
          </button>
          <button type="button" className={canvas.note ? 'is-accent-soft' : ''} onClick={() => setNoteOpen(true)} title="查看已保存的学习笔记">
            <IconFileText size={14} /><span>笔记</span>
          </button>
          <button type="button" className="is-icon-only" onClick={() => setHelpOpen(true)} title="使用说明与快捷键">
            <IconHelp size={15} />
          </button>
        </div>
      </div>

      {/* 只读保护提示 / 版本冲突恢复横幅 */}
      {(canvas.readOnlyReason || syncConflict) && (
        <div className="ac-banner" role="alert">
          {canvas.readOnlyReason ? (
            <span>{canvas.readOnlyReason}</span>
          ) : (
            <>
              <span>当前画布已在其他窗口更新，为防止覆盖已暂停自动同步。</span>
              <div className="ac-banner-actions">
                <button type="button" onClick={saveConflictAsCopy}>另存为新画布</button>
                <button type="button" onClick={() => void reloadFromRemote()}>拉取远端最新版</button>
              </div>
            </>
          )}
        </div>
      )}

      {/* 画布历史切换浮层 */}
      {historyOpen && (
        <div className="ac-history-panel" onMouseDown={(e) => e.stopPropagation()}>
          <div className="ac-history-head">
            <span>画布历史 · 自动存档</span>
            <button type="button" onClick={() => { addCanvas(); setHistoryOpen(false); setSelectedIds([]); showToast('已新建画布') }}>
              <IconPlus size={12} /> 新建
            </button>
          </div>
          <div className="ac-history-list">
            {[...store.canvases].sort((a, b) => b.updatedAt - a.updatedAt).map((c) => (
              <div
                key={c.id}
                className={`ac-history-item${c.id === store.currentId ? ' is-active' : ''}`}
                onClick={() => { switchCanvas(c.id); setSelectedIds([]); setChatOpen(false); setHistoryOpen(false) }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setContextMenu({ kind: 'canvas', id: c.id, x: e.clientX, y: e.clientY }) }}
              >
                <span className="ac-history-icon">{c.id === store.currentId ? '●' : '○'}</span>
                <span className="ac-history-main">
                  <span className="ac-history-title">{c.title || '未命名画布'}</span>
                  <span className="ac-history-meta">
                    {Object.keys(c.nodes).length} 节点 · {new Date(c.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </span>
                {store.canvases.length > 1 && (
                  <button
                    type="button"
                    className="ac-history-del"
                    title="删除画布"
                    onClick={(e) => {
                      e.stopPropagation()
                      setConfirmDelete({
                        kind: 'canvas',
                        ids: [c.id],
                        nodeCount: Object.keys(c.nodes).length,
                        messageCount: Object.values(c.chats).reduce((acc, list) => acc + list.length, 0),
                        name: c.title || '未命名画布',
                      })
                    }}
                  >
                    <IconX size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 快速查找浮层 */}
      <SearchPopover
        open={searchOpen}
        nodes={canvas.nodes}
        chats={canvas.chats}
        canReturnView={viewHistory.length > 0}
        onSelectResult={(nid) => focusNode(nid, false)}
        onReturnView={() => {
          const prev = viewHistory[viewHistory.length - 1]
          if (!prev) return
          setViewHistory((list) => list.slice(0, -1))
          animateToView(prev, false)
        }}
        onClose={() => setSearchOpen(false)}
      />

      {/* 画布主舞台 */}
      <div
        ref={stageRef}
        className={`ac-stage${animatingView ? ' is-animating-view' : ''}`}
        onMouseDown={onStageMouseDown}
        onWheel={onWheel}
      >
        <EdgeLayer
          nodes={canvas.nodes}
          visibleIds={visibleIds}
          sizes={nodeSizes}
          dragOffsets={dragOffsets}
          view={view}
          activePathIds={activePathIds}
          hasFocusSelection={selectedIds.length > 0}
          snapGuides={snapGuides}
        />

        <div
          className="ac-world"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        >
          {Object.values(canvas.nodes).map((n) => {
            if (!visibleIds.has(n.id)) return null
            const pos = dragOffsets?.[n.id]
            const isSel = selectedSet.has(n.id)
            const isPath = activePathIds.has(n.id)
            return (
              <TopicCard
                key={n.id}
                node={n}
                x={pos ? pos.x : n.x}
                y={pos ? pos.y : n.y}
                messages={canvas.chats[n.id] ?? []}
                isSelected={isSel}
                isPrimarySelected={primarySelected === n.id}
                isPathActive={isPath}
                isDimmed={selectedIds.length > 0 && !isPath}
                isRunning={isNodeRunning(n.id)}
                isDragging={Boolean(pos)}
                hiddenCount={getHiddenDescendantCount(canvas.nodes, n.id)}
                mapZoomMode={mapZoomMode}
                onMeasure={onMeasureNode}
                onMouseDown={onNodeMouseDown}
                onClick={onNodeClick}
                onDoubleClick={(node) => openChat(node.id)}
                onContextMenu={(e, node) => setContextMenu({ kind: 'node', id: node.id, x: e.clientX, y: e.clientY })}
                onOpenChat={openChat}
                onOpenEdit={openEdit}
                onOpenDeep={openDeep}
                onStartSuggest={startSuggest}
                onToggleCollapse={handleToggleCollapse}
                onToggleDisplay={toggleNodeDisplay}
                onRequestDelete={requestDeleteNode}
              />
            )
          })}
        </div>

        {/* 矩形框选视觉层 */}
        {marquee && (
          <div
            className="ac-marquee"
            style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
          />
        )}

        {/* 空画布温润引导卡 */}
        {nodeCount === 0 && (
          <div className="ac-empty-guide" onMouseDown={(e) => e.stopPropagation()}>
            <div className="ac-empty-icon"><IconSparkles size={22} /></div>
            <h2>开启一张可追溯的 AI 学习画布</h2>
            <p>把复杂主题拆成清晰的概念树：每个节点独立深挖、自动继承前辈记忆，随时一键整理与沉淀复习笔记。</p>
            <div className="ac-empty-actions">
              <button type="button" className="is-primary" onClick={() => setImportOpen(true)}>
                <IconBookOpen size={15} /> 从课程资料库导入
              </button>
              <button
                type="button"
                className="is-ghost"
                onClick={() => {
                  const id = importMaterial('新学习主题', '自由探索起点')
                  setSelectedIds([id])
                  openChat(id)
                }}
              >
                <IconPlus size={15} /> 直接创建主题起点
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 底部居中浮动控制条（Canvas Dock） */}
      <CanvasDock
        scale={view.scale}
        canUndo={canUndo}
        canRedo={canRedo}
        allCompact={allCompact}
        selectMode={selectMode}
        searchOpen={searchOpen}
        minimapOpen={minimapOpen}
        selectedCount={selectedIds.length}
        onUndo={() => { const l = undo(); if (l) showToast(`已撤销：${l}`) }}
        onRedo={() => { const l = redo(); if (l) showToast(`已重做：${l}`) }}
        onToggleSelectMode={() => setSelectMode((v) => !v)}
        onZoomOut={() => zoomCenter(1 / 1.15)}
        onZoomReset={() => animateToView({ ...view, scale: 1 }, false)}
        onZoomIn={() => zoomCenter(1.15)}
        onFitView={fitAllNodes}
        onAutoLayout={handleAutoLayout}
        onToggleAllCompact={toggleAllNodesDisplay}
        onToggleSearch={() => setSearchOpen((v) => !v)}
        onToggleMinimap={() => setMinimapOpen((v) => !v)}
      />

      {/* 左下角可收起小地图 */}
      {minimapOpen && nodeCount > 0 && (
        <Minimap
          nodes={canvas.nodes}
          visibleIds={visibleIds}
          sizes={nodeSizes}
          selectedIds={selectedSet}
          view={view}
          stageSize={stageSize}
          onNavigate={setView}
        />
      )}

      {/* 框选 AI 回答后的追问浮标 */}
      {askSelection && (
        <button
          type="button"
          className="ac-ask-float"
          style={{ left: askSelection.x, top: askSelection.y }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={askFollowUp}
          title="用选中文字建立子节点并追问"
        >
          <IconCornerDownRight size={13} /> 追问这句话
        </button>
      )}

      {/* 右侧统一工作抽屉（整合节点对话 + 本次回答依据） */}
      <WorkspaceDrawer
        open={chatOpen}
        node={primarySelected ? canvas.nodes[primarySelected] ?? null : null}
        ancestors={chain}
        messages={primarySelected ? canvas.chats[primarySelected] ?? [] : []}
        isRunning={primarySelected ? isNodeRunning(primarySelected) : false}
        docked={drawerDocked}
        drawerWidth={drawerWidth}
        sourcePanelOpen={sourcePanelOpen}
        chatPinned={chatPinned}
        onToggleDocked={() => setDrawerDocked((v) => !v)}
        onChangeDrawerWidth={setDrawerWidth}
        onTogglePinned={() => setChatPinned((v) => !v)}
        onClose={() => setChatOpen(false)}
        onJumpToNode={(id) => focusNode(id, true)}
        onSendMessage={(text, images, thinking, files) => {
          if (primarySelected) void sendMessage(primarySelected, text, images, thinking, files)
        }}
        onStopGeneration={() => { if (primarySelected) stopGeneration(primarySelected) }}
        onRetryLast={(thinking) => { if (primarySelected) void retryLastMessage(primarySelected, thinking) }}
        onAnswerMouseUp={onAnswerMouseUp}
      />

      {/* 右侧资料预览面板（memo 隔离） */}
      <SourcePreviewPanel
        open={sourcePanelOpen}
        busy={sourceBusy}
        preview={sourcePreview}
        onToggle={toggleSourcePanel}
      />

      {/* ---- 业务弹窗集合 ---- */}
      {deepParent && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>{isRootParent ? '手动新建一级节点' : '新建深挖节点'}</h3>
            <p>从「{canvas.nodes[deepParent]?.title || '未命名'}」开启新对话 · AI 不参与命名</p>
            <p className="ac-modal-inherit">
              将自动继承 {[...ancestors(deepParent), canvas.nodes[deepParent]].length} 代前辈记忆
            </p>
            <label>给这个新节点命名（可留空）</label>
            <input value={deepTitle} onChange={(e) => setDeepTitle(e.target.value)} placeholder="例如：目标函数" autoFocus />
            <label>初始提问（可选，填写后将立即向 AI 发起真实问答）</label>
            <textarea value={deepQuestion} onChange={(e) => setDeepQuestion(e.target.value)} placeholder="例如：为什么目标函数要取最小值？" />
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setDeepParent(null)}>取消</button>
              <button type="button" className="is-primary" onClick={confirmDeep}>创建节点</button>
            </div>
          </div>
        </div>
      )}

      {editId && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>编辑节点</h3>
            <p>自定义节点标题、左上角徽标与颜色分类。</p>
            <label>标题</label>
            <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="给概念命名" autoFocus />
            <label>标签文字</label>
            <input value={editLabelText} onChange={(e) => setEditLabelText(e.target.value)} placeholder="例如：一级节点 / 重点 / 前置" />
            <label>标签颜色</label>
            <div className="ac-label-colors">
              {LABEL_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  title={c}
                  className={`ac-label-swatch ac-label-swatch--${c}${editLabelColor === c ? ' is-active' : ''}`}
                  onClick={() => setEditLabelColor(c)}
                />
              ))}
            </div>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setEditId(null)}>取消</button>
              <button type="button" className="is-primary" onClick={confirmEdit}>保存</button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>导入资料</h3>
            <p>选择课程课件或已有笔记作为起点，再手动建节点或请求 AI 提炼结构。</p>
            {library.length === 0 && <p role="status">还没有可导入的资料，请先在课程或笔记中添加资料。</p>}
            <div className="ac-library-list">
              {library.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`ac-library-item${pickedLibraryId === item.id ? ' is-picked' : ''}`}
                  onClick={() => setPickedLibraryId(item.id)}
                >
                  <span className="ac-lib-icon">{item.kind === 'material' ? '文' : item.kind === 'notebook' ? '笔' : '导'}</span>
                  <span className="ac-lib-main">
                    <span className="ac-lib-title">{/^lib-[mn]\d+$/.test(item.id) && '示例 · '}{item.title}</span>
                    <span className="ac-lib-meta">
                      {item.kind === 'material' ? '已解析课件' : item.kind === 'notebook' ? '已有笔记' : '导入资料'} · {item.meta}
                    </span>
                  </span>
                  <span className="ac-lib-check">{pickedLibraryId === item.id ? '✓' : ''}</span>
                </button>
              ))}
            </div>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setImportOpen(false)}>取消</button>
              <button type="button" className="is-primary" onClick={confirmImport}>导入为资料起点</button>
            </div>
          </div>
        </div>
      )}

      {suggestRootId && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>AI 辅助建立节点</h3>
            <p>
              资料：「{canvas.nodes[suggestRootId]?.title || '—'}」。
              {suggestBusy ? '正在分析资料结构…' : suggestTree ? '可直接修改下方建议标题。' : '当前为离线示例结构。'}
            </p>
            {suggestBusy && <p className="ac-ai-busy">AI 正在分析资料结构…</p>}
            {suggestions.map((s, i) => (
              <div key={i} className="ac-suggest">
                <div className="ac-suggest-row">
                  <span className={`ac-node-label ac-node-label--${s.label?.color || 'sage'}`}>{s.label?.text || '概念'}</span>
                  <input
                    value={importNames[i] ?? s.title}
                    onChange={(e) => setImportNames((prev) => { const next = [...prev]; next[i] = e.target.value; return next })}
                    placeholder="一级标题（留空则不建立）"
                  />
                </div>
                {(s.children?.length ?? 0) > 0 && (
                  <div className="ac-suggest-children">下级：{s.children?.map((c) => c.title).join(' · ')}</div>
                )}
              </div>
            ))}
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setSuggestRootId(null)}>取消</button>
              <button type="button" className="is-ghost" disabled={suggestBusy} onClick={() => setPreviewOpen(true)}>预览整张画布</button>
              <button type="button" className="is-primary" disabled={suggestBusy} onClick={confirmSuggest}>建立一级节点</button>
            </div>
          </div>
        </div>
      )}

      {previewOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>{suggestTree ? '预览 AI 生成的知识树' : '预览示例画布'}</h3>
            <p>确认应用后将一次性创建下方层级（支持 Ctrl+Z 撤销）。</p>
            <div className="ac-preview-tree">
              <div className="ac-preview-root">{canvas.nodes[suggestRootId ?? '']?.title || '资料'}</div>
              {suggestions.map((n, i) => <PreviewNode key={i} node={n} depth={1} />)}
            </div>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setPreviewOpen(false)}>返回修改</button>
              <button type="button" className="is-primary" onClick={applyFullTree}>应用并生成</button>
            </div>
          </div>
        </div>
      )}

      {summaryOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>结束总结</h3>
            <div className="ac-tabs">
              <button type="button" className={summaryTab === 'map' ? 'is-active' : ''} onClick={() => {
                setSummaryTab('map')
                if (!mindmap && canvas.mindmap) setMindmap(canvas.mindmap)
              }}>思维导图</button>
              <button type="button" className={summaryTab === 'note' ? 'is-active' : ''} onClick={() => {
                setSummaryTab('note')
                if (!noteText && canvas.note) setNoteText(canvas.note)
              }}>笔记生成</button>
            </div>
            {summaryTab === 'map' ? (
              mindmapBusy ? (
                <p className="ac-ai-busy">AI 正在综合课程资料、你的节点与对话，生成知识导图…</p>
              ) : mindmap ? (
                <>
                  <p className="ac-map-hint">AI 综合资料与对话生成的知识导图（不会覆盖主画布排布）。</p>
                  <MindmapView graph={mindmap} />
                  {canvas.mindmapUpdatedAt && <p className="ac-hint-muted">已保存于 {new Date(canvas.mindmapUpdatedAt).toLocaleString('zh-CN')}</p>}
                  <div className="ac-modal-actions">
                    <button type="button" className="is-ghost" onClick={doGenerateMindmap}>重新生成</button>
                    <button type="button" className="is-ghost" onClick={() => { saveMindmap(mindmap); showToast('导图已保存到当前画布') }}>保存到画布</button>
                    <button type="button" className="is-primary" onClick={() => setSummaryOpen(false)}>关闭</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="ac-map-hint">AI 将综合课程资料、节点与各节点对话，生成带关系类型与解释的知识导图。</p>
                  <div className="ac-modal-actions">
                    <button type="button" className="is-ghost" onClick={() => setSummaryOpen(false)}>取消</button>
                    <button type="button" className="is-primary" onClick={doGenerateMindmap}>确认生成导图</button>
                  </div>
                </>
              )
            ) : noteBusy ? (
              <p className="ac-ai-busy">AI 正在整理全部历史消息…</p>
            ) : noteText ? (
              <>
                <p>AI 整理的学习笔记，支持编辑后保存到当前画布：</p>
                {noteEditing ? (
                  <textarea className="ac-note-output" value={noteText} onChange={(e) => setNoteText(e.target.value)} />
                ) : (
                  <div className="ac-note-rendered"><CanvasMarkdown content={noteText} /></div>
                )}
                <div className="ac-modal-actions">
                  <button type="button" className="is-ghost" onClick={() => setNoteEditing((v) => !v)}>{noteEditing ? '预览' : '编辑'}</button>
                  <button type="button" className="is-ghost" onClick={doGenerateNote}>重新生成</button>
                  <button type="button" className="is-ghost" onClick={() => setSummaryOpen(false)}>关闭</button>
                  <button type="button" className="is-primary" onClick={() => { saveNote(noteText); setNoteEditing(false); setSummaryOpen(false); showToast('笔记已保存到当前画布') }}>保存到画布</button>
                </div>
              </>
            ) : (
              <>
                <p className="ac-map-hint">AI 将整理本画布全部历史消息，生成一份结构化学习笔记。</p>
                <div className="ac-modal-actions">
                  <button type="button" className="is-ghost" onClick={() => setSummaryOpen(false)}>取消</button>
                  <button type="button" className="is-primary" onClick={doGenerateNote}>确认生成笔记</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {contextMenu && (
        <div className="ac-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} onClick={(e) => e.stopPropagation()}>
          {contextMenu.kind === 'node' ? (
            <>
              <button type="button" onClick={() => { openChat(contextMenu.id); setContextMenu(null) }}>进入对话</button>
              <button type="button" onClick={() => { openDeep(contextMenu.id); setContextMenu(null) }}>新建子节点</button>
              <button type="button" onClick={() => { openEdit(contextMenu.id); setContextMenu(null) }}>编辑标题与标签</button>
              <button type="button" className="is-danger" onClick={() => { requestDeleteNode(contextMenu.id); setContextMenu(null) }}>删除节点及子树</button>
            </>
          ) : (
            <button
              type="button"
              className="is-danger"
              onClick={() => {
                const c = store.canvases.find((item) => item.id === contextMenu.id)
                setContextMenu(null)
                if (!c) return
                setConfirmDelete({
                  kind: 'canvas',
                  ids: [c.id],
                  nodeCount: Object.keys(c.nodes).length,
                  messageCount: Object.values(c.chats).reduce((acc, list) => acc + list.length, 0),
                  name: c.title || '未命名画布',
                })
              }}
            >
              删除画布
            </button>
          )}
        </div>
      )}

      {confirmDelete && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>确认删除{confirmDelete.kind === 'node' ? '节点' : '画布'}</h3>
            <p>
              {confirmDelete.kind === 'node' ? (
                <>将删除「{confirmDelete.name}」及所属子树，共 <b>{confirmDelete.nodeCount}</b> 个节点、<b>{confirmDelete.messageCount}</b> 条对话。删除后可按 <b>Ctrl+Z</b> 撤销恢复。</>
              ) : (
                <>将删除画布「{confirmDelete.name}」及其 <b>{confirmDelete.nodeCount}</b> 个节点与全部对话。删除整张画布不可撤销。</>
              )}
            </p>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setConfirmDelete(null)}>取消</button>
              <button type="button" className="is-danger" onClick={executeDelete}>确认删除</button>
            </div>
          </div>
        </div>
      )}

      {mindmapOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>知识导图 · {canvas.title}</h3>
            <p>{canvas.mindmapUpdatedAt ? `保存于 ${new Date(canvas.mindmapUpdatedAt).toLocaleString('zh-CN')}` : '还没有保存导图，点「总结」→「思维导图」可生成。'}</p>
            {canvas.mindmap ? <MindmapView graph={canvas.mindmap} /> : <div className="ac-name-warning">（暂无导图）</div>}
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setMindmapOpen(false)}>关闭</button>
              <button type="button" className="is-primary" onClick={() => { setMindmapOpen(false); openSummary('map') }}>在总结中打开</button>
            </div>
          </div>
        </div>
      )}

      {noteOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>总结笔记 · {canvas.title}</h3>
            <p>{canvas.noteUpdatedAt ? `保存于 ${new Date(canvas.noteUpdatedAt).toLocaleString('zh-CN')}` : '还没有保存笔记，点「总结」→「笔记生成」可整理。'}</p>
            {canvas.note ? <div className="ac-note-rendered ac-note-view"><CanvasMarkdown content={canvas.note} /></div> : <p className="ac-hint-muted">（暂无笔记）</p>}
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setNoteOpen(false)}>关闭</button>
              <button type="button" className="is-primary" onClick={() => { navigator.clipboard?.writeText(canvas.note || ''); showToast('笔记已复制') }}>复制笔记</button>
            </div>
          </div>
        </div>
      )}

      {helpOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide ac-help">
            <h3>AI 画布 · 使用说明与快捷键</h3>
            <div className="ac-help-section">
              <h4>画布导航与整理</h4>
              <ul>
                <li><b>平移与框选</b>：拖动空白处平移；按住 <b>Shift + 拖动</b> 或切换底部「框选」工具可批量框选并群拖节点；按住 <b>Alt</b> 拖动可临时关闭磁吸对齐。</li>
                <li><b>缩放与聚焦</b>：滚轮以光标为中心缩放；点击底部「适应全部（Fit View）」自动避开侧栏居中展示；缩小至 65% 以下自动切换为简洁铭牌态。</li>
                <li><b>撤销与重做</b>：<b>Ctrl/Cmd + Z</b> 撤销，<b>Ctrl/Cmd + Shift + Z</b> 重做，误删子树、移动节点、一键整理均可安全回退。</li>
                <li><b>快速查找与键盘</b>：<b>Ctrl/Cmd + F</b> 搜索本画布标题、标签与对话；方向键沿可见树跳转，<b>Enter</b> 打开对话，<b>Esc</b> 逐层退出。</li>
              </ul>
            </div>
            <div className="ac-help-section">
              <h4>节点对话与学习沉淀</h4>
              <ul>
                <li><b>右侧工作抽屉</b>：单击或双击节点进入右侧统一对话抽屉，支持拖拽左边缘调宽或一键切换为浮动窗口；顶部可展开查看并跳转「本次回答依据」。</li>
                <li><b>深挖与划词追问</b>：新建深挖节点填写初始问题后将立即向 AI 发起真实提问；在 AI 回答中划选任意句子可点击「追问这句话」建立聚焦子节点。</li>
                <li><b>画布重命名与防冲突</b>：双击左上角画布标题可就地重命名；多设备/多窗口并发编辑受版本号保护，冲突时可另存副本或拉取远端。</li>
              </ul>
            </div>
            <div className="ac-modal-actions">
              <button type="button" className="is-primary" onClick={() => setHelpOpen(false)}>知道了</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="ac-toast" role="status">{toast}</div>}
    </div>
  )
}

export function loadAiCanvasPage() {
  return import('./AiCanvasPage')
}
