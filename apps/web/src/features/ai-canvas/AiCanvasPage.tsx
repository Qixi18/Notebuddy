/**
 * AI 画布页面（阶段 2：前端逻辑 + 本地数据）。
 *
 * 功能：画布新建/自动存档/回溯/删除、深挖建节点、编辑标题标签、
 * 节点多轮对话与继承记忆、导入建议、导图修正（命名校验+对照+采纳）、
 * 笔记生成、节点拖拽/缩放/平移。数据全部在 localStorage，不接后端。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type WheelEvent, type ReactNode } from 'react'
import { useCanvasStore } from './useCanvasStore'
import { api } from '../../api'
import { CanvasMarkdown } from './CanvasMarkdown'
import { CanvasThinking } from './CanvasThinking'
import { loadLibrary, type LibraryItem } from './storage'
import { LABEL_COLORS, type CanvasNode, type NodeLabel, type SuggestTreeNode } from './types'
import { MindmapView } from './MindmapView'
import type { Mindmap, SourcePreview } from '../../api/aiCanvas'
import { withApiBase } from '../../api/apiBase'
import './ai-canvas.css'

const NODE_W = 236
const NODE_H = 34

/** 导入资料时 AI 层级建议的本地兜底（离线用） */
const IMPORT_SUGGESTIONS: SuggestTreeNode[] = [
  { title: '基本概念', label: { text: '概念', color: 'forest' }, children: [
    { title: '定义与性质', label: { text: '定义', color: 'sage' }, children: [] },
  ] },
  { title: '核心方法', label: { text: '方法', color: 'blue' }, children: [
    { title: '方法与步骤', label: { text: '方法', color: 'clay' }, children: [] },
  ] },
]

/** 把树展开成一行行（带深度），用于清晰展示层级 */
function flattenTree(nodes: SuggestTreeNode[], depth = 0): Array<{ node: SuggestTreeNode; depth: number }> {
  return nodes.flatMap((n) => [{ node: n, depth }, ...flattenTree(n.children ?? [], depth + 1)])
}

/** 预览一键生成画布的树：每个节点独占一行，按深度缩进 */
function PreviewNode({ node, depth }: { node: SuggestTreeNode; depth: number }) {
  const rows = flattenTree([node], depth)
  return <>{rows.map((r, i) => (
    <div key={i} className={`ac-preview-node${r.depth > 0 ? ' is-child' : ''}`} style={{ paddingLeft: r.depth * 22 }}>
      <span className="ac-preview-branch">{r.depth > 0 ? '└─' : '├─'}</span>
      <span className={`ac-node-label ac-node-label--${r.node.label?.color || 'sage'}`}>{r.node.label?.text || '概念'}</span>
      <span className="ac-preview-title">{r.node.title}</span>
    </div>
  ))}</>
}

/**
 * 右侧资料预览面板（memo 隔离）：拖动节点时父组件每帧重渲染，但预览内容不变，
 * memo 可避免 800+ 个 KaTeX 公式被反复解析——这是"打开资料后拖动卡顿"的主因。
 */
const SourcePreviewPanel = memo(function SourcePreviewPanel({ open, busy, preview, onToggle }: {
  open: boolean
  busy: boolean
  preview: SourcePreview | null
  onToggle: () => void
}) {
  return (
    <aside className={`ac-source-panel${open ? ' is-open' : ''}`}>
      <div className="ac-source-head">
        <span>◐ 资料预览</span>
        <button type="button" title={open ? '收起' : '展开'} onClick={onToggle}>{open ? '›' : '‹'}</button>
      </div>
      {open && (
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
      )}
    </aside>
  )
})

export function AiCanvasPage() {
  const {
    store, canvas, ancestors, unnamedConcepts,
    addDeepNode, editNode, sendMessage, importMaterial, addSuggestedNodes, buildFullTree,
    detectMisplacement, adoptMisplacement, buildNote, generateNote, fetchSuggestions, fetchHierarchy, fetchMindmap,
    saveNote, saveMindmap, reparentNode, pullLibrary, syncStatus, retrySync,
    addCanvas, switchCanvas, removeCanvas, setView, moveNode, setInteracting,
    removeNode, subtreeSize,
  } = useCanvasStore()

  const [selected, setSelected] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  /** 框选 AI 回答文字后的追问浮标：{ 选中文字, 屏幕位置 } */
  const [askSelection, setAskSelection] = useState<{ text: string; x: number; y: number } | null>(null)
  /** 对话卡片：钉住后点画布空白处不关闭；位置可拖动（null=用 CSS 默认位置） */
  const [chatPinned, setChatPinned] = useState(true)
  const [chatPos, setChatPos] = useState<{ x: number; y: number } | null>(null)
  /** 对话框尺寸，可拖右下角调整 */
  const [chatSize, setChatSize] = useState<{ w: number; h: number }>({ w: 400, h: 520 })
  /** 对话消息区字号（px），A−/A+ 或 Alt+滚轮调节 */
  const [chatFont, setChatFont] = useState(13)
  /** 是否开启深度思考（thinking），默认关；开启时回答更慢但可能更深入 */
  const [thinkingOn, setThinkingOn] = useState(false)
  const stepFont = (delta: number) => setChatFont((v) => Math.max(11, Math.min(22, v + delta)))
  /** 最大化：占满画布工作区（类似参考图里 WorkBuddy 对话框的大小） */
  const [chatMaximized, setChatMaximized] = useState(false)
  /** 最大化后拖动产生的位移（相对 fixed 基准位置） */
  const [chatMaxShift, setChatMaxShift] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [attachOpen, setAttachOpen] = useState(false)
  /** 待发送的图片（base64 data URL），随下一条消息发出 */
  const [pendingImages, setPendingImages] = useState<string[]>([])
  const [pendingFiles, setPendingFiles] = useState<Array<{ name: string; size: number }>>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  /** 选图 → 压缩到最长边 1400px / JPEG 0.82，控制 base64 体积 */
  const onPickImages = (files: FileList | null) => {
    if (!files?.length) return
    Array.from(files).filter((f) => f.type.startsWith('image/')).slice(0, 4).forEach((file) => {
      const img = new Image()
      const url = URL.createObjectURL(file)
      img.onload = () => {
        const max = 1400
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(img.width * scale)
        canvas.height = Math.round(img.height * scale)
        canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
        setPendingImages((prev) => [...prev, canvas.toDataURL('image/jpeg', 0.82)].slice(0, 4))
        URL.revokeObjectURL(url)
      }
      img.src = url
    })
  }
  /** 选文件 / 粘贴文件：只记录元数据（名+大小），内容解析留空 */
  const onPickFiles = (files: FileList | File[] | null) => {
    if (!files) return
    const all = Array.from(files)
    const images = all.filter((f) => f.type.startsWith('image/'))
    const metas = all.filter((f) => !f.type.startsWith('image/')).slice(0, 5)
      .map((f) => ({ name: f.name, size: f.size }))
    if (images.length) {
      const dt = new DataTransfer()
      images.forEach((f) => dt.items.add(f))
      onPickImages(dt.files)
    }
    if (metas.length) setPendingFiles((prev) => [...prev, ...metas].slice(0, 5))
  }
  /** 输入框粘贴：图片走压缩，文件走元数据 */
  const onComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items
    if (!items?.length) return
    const imageFiles: File[] = []
    const docFiles: File[] = []
    Array.from(items).forEach((item) => {
      if (item.kind !== 'file') return
      const file = item.getAsFile()
      if (!file) return
      if (file.type.startsWith('image/')) imageFiles.push(file)
      else docFiles.push(file)
    })
    if (!imageFiles.length && !docFiles.length) return
    e.preventDefault()  // 有附件时不把文件名塞进文本
    if (imageFiles.length) {
      const dt = new DataTransfer()
      imageFiles.forEach((f) => dt.items.add(f))
      onPickImages(dt.files)
    }
    if (docFiles.length) onPickFiles(docFiles)
  }
  /** 对话框顶部"继承的前辈记忆"区是否展开（默认收起） */
  const [inheritedOpen, setInheritedOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [deepParent, setDeepParent] = useState<string | null>(null)
  const [editId, setEditId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [mindmapOpen, setMindmapOpen] = useState(false)
  /** 右侧资料预览侧边栏 */
  const [sourcePanelOpen, setSourcePanelOpen] = useState(false)
  /** 拖动节点时的局部位置（不碰 store，松手才提交）：避免每帧重渲染整个应用 */
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null)
  /** 稳定的 toggle 引用：让 memo 的资料预览面板不会因为内联函数而失效 */
  const toggleSourcePanel = useCallback(() => setSourcePanelOpen((v) => !v), [])
  const [sourcePreview, setSourcePreview] = useState<SourcePreview | null>(null)
  const [sourceBusy, setSourceBusy] = useState(false)
  /** 导图弹窗里拖拽改父子：记录被拖节点 id */
  const [dragNodeId, setDragNodeId] = useState<string | null>(null)
  const [summaryTab, setSummaryTab] = useState<'map' | 'note'>('map')
  const [toast, setToast] = useState<string>()
  const [draft, setDraft] = useState('')

  const [deepTitle, setDeepTitle] = useState('')
  const [deepQuestion, setDeepQuestion] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editLabelText, setEditLabelText] = useState('')
  const [editLabelColor, setEditLabelColor] = useState('forest')
  const [importNames, setImportNames] = useState<string[]>(['', '', ''])
  /** 导入第一步：来源=从项目已有资料选 / 手动填；第二步：AI 辅助建节点的资料根 id */
  const [library, setLibrary] = useState<LibraryItem[]>(loadLibrary)
  const [pickedLibraryId, setPickedLibraryId] = useState<string | null>(null)
  const [suggestRootId, setSuggestRootId] = useState<string | null>(null)
  const [noteText, setNoteText] = useState('')
  const [noteEditing, setNoteEditing] = useState(false)
  const [noteBusy, setNoteBusy] = useState(false)
  /** AI 辅助建节点：后端返回的建议方向（含提示），null=用本地固定文案 */
  const [suggestTree, setSuggestTree] = useState<SuggestTreeNode[] | null>(null)
  /** 一键生成的预览：先展示树给用户看，确认后才真正建节点 */
  const [previewOpen, setPreviewOpen] = useState(false)
  /** 最终 AI 知识导图 */
  const [mindmap, setMindmap] = useState<Mindmap | null>(null)
  const [mindmapBusy, setMindmapBusy] = useState(false)
  const [suggestBusy, setSuggestBusy] = useState(false)
  /** 后端 AI 导图建议（打开导图 tab 时拉取），覆盖本地预置判断 */
  const [aiChange, setAiChange] = useState<{ id: string; to: string; toName: string; reason: string } | null>(null)
  /** 右键菜单：node=删节点，canvas=删画布 */
  const [contextMenu, setContextMenu] = useState<{ kind: 'node' | 'canvas'; id: string; x: number; y: number } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'node' | 'canvas'; id: string; count: number; name: string } | null>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? undefined : t)), 2200)
  }
  /** 打开节点对话：默认钉住 */
  const openChat = (id: string) => { setSelected(id); setChatPinned(true); setChatOpen(true) }

  /** 框选 AI 回答文字：只在 AI 消息正文（.ac-msg-md）内生效，记录选中文字与浮标位置 */
  const onAnswerMouseUp = () => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { setAskSelection(null); return }
    const text = sel.toString().trim()
    if (!text) { setAskSelection(null); return }
    const range = sel.getRangeAt(0)
    const anchor = range.commonAncestorContainer
    const el = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement
    // 必须完全落在 AI 回答正文里，避免框选用户自己的消息或别处文字
    if (!el?.closest('.ac-msg-md')) { setAskSelection(null); return }
    const rect = range.getBoundingClientRect()
    setAskSelection({ text, x: rect.left + rect.width / 2, y: rect.top })
  }
  /** 点击浮标"追问"：用选中文字命名建子节点，并打开新节点对话供用户提问 */
  const askFollowUp = () => {
    if (!askSelection || !selected) return
    const id = addDeepNode(selected, askSelection.text, '', askSelection.text)
    setAskSelection(null)
    window.getSelection()?.removeAllRanges()
    openChat(id)
    showToast('已建立节点，可直接提问')
  }
  /** 点击别处收起追问浮标（点浮标本身不收，交给 onClick 处理） */
  useEffect(() => {
    const dismiss = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.ac-ask-float')) setAskSelection(null)
    }
    document.addEventListener('mousedown', dismiss)
    return () => document.removeEventListener('mousedown', dismiss)
  }, [])

  useEffect(() => { if (!selected || !canvas.nodes[selected]) setChatOpen(false) }, [selected, canvas.nodes])

  /** 当前画布的资料根节点 id（用于右侧预览） */
  const rootSourceId = Object.values(canvas.nodes).find((n) => n.kind === 'root')?.sourceMaterialId
  /** 打开侧边栏时加载资料预览 */
  useEffect(() => {
    if (!sourcePanelOpen || !rootSourceId) { setSourcePreview(null); return }
    let alive = true
    setSourceBusy(true)
    void api.getSourcePreview(rootSourceId).then((p) => {
      if (alive) { setSourcePreview(p); setSourceBusy(false) }
    }).catch(() => { if (alive) { setSourcePreview(null); setSourceBusy(false) } })
    return () => { alive = false }
  }, [sourcePanelOpen, rootSourceId])

  // 点击任意处关闭右键菜单
  useEffect(() => {
    const close = () => setContextMenu(null)
    document.addEventListener('click', close)
    document.addEventListener('contextmenu', close)
    return () => { document.removeEventListener('click', close); document.removeEventListener('contextmenu', close) }
  }, [])

  const view = canvas.view
  const edges = useMemo(() => Object.values(canvas.nodes)
    .filter((n) => n.parent && canvas.nodes[n.parent])
    .map((n) => {
      // 拖动中的节点用局部位置，连线实时跟随
      const posOf = (id: string, fallback: CanvasNode) =>
        dragPos && dragPos.id === id ? dragPos : fallback
      const np = posOf(n.id, n)
      const p = posOf(n.parent as string, canvas.nodes[n.parent as string])
      const x1 = (p.x + NODE_W) * view.scale + view.x
      const y1 = (p.y + NODE_H) * view.scale + view.y
      const x2 = np.x * view.scale + view.x
      const y2 = (np.y + NODE_H) * view.scale + view.y
      const mx = (x1 + x2) / 2
      return { id: n.id, d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}` }
    }), [canvas.nodes, view, dragPos])

  const chain = useMemo(() => {
    const out: CanvasNode[] = []
    let cur = selected ? canvas.nodes[selected]?.parent : null
    while (cur && canvas.nodes[cur]) { out.unshift(canvas.nodes[cur]); cur = canvas.nodes[cur].parent }
    return out
  }, [selected, canvas.nodes])

  const inherited = selected ? ancestors(selected).map((n) => `${n.title || '（未命名）'} · ${n.summary}`) : []
  const misplacement = useMemo(() => detectMisplacement(), [detectMisplacement, canvas])
  const unnamed = unnamedConcepts()

  // ---- 拖拽 / 平移 ----
  const dragRef = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number } | null>(null)
  const dragPosRef = useRef<{ id: string; x: number; y: number } | null>(null)
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const chatDragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  /** resize 方向：n/s/e/w 单边，se 右下角；记录起始鼠标与起始尺寸/位置 */
  const chatResizeRef = useRef<{ dir: 'n' | 's' | 'e' | 'w' | 'se'; sx: number; sy: number; ow: number; oh: number; ox: number; oy: number } | null>(null)

  const onNodeMouseDown = (e: ReactMouseEvent, node: CanvasNode) => {
    if (e.button !== 0) return
    e.stopPropagation()
    setInteracting(true)
    dragPosRef.current = { id: node.id, x: node.x, y: node.y }
    dragRef.current = { id: node.id, sx: e.clientX, sy: e.clientY, ox: node.x, oy: node.y }
  }
  const onStageMouseDown = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest('.ac-node')) return
    setInteracting(true)
    panRef.current = { sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y }
    setHistoryOpen(false)
    setAttachOpen(false)
    // 未钉住时，点画布空白处关闭当前节点会话
    if (chatOpen && !chatPinned) setChatOpen(false)
  }
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (chatResizeRef.current) {
        const r = chatResizeRef.current
        const dx = e.clientX - r.sx, dy = e.clientY - r.sy
        let w = r.ow, h = r.oh, nx = r.ox, ny = r.oy
        if (r.dir === 'e' || r.dir === 'se') w = Math.max(320, Math.min(760, r.ow + dx))
        if (r.dir === 's' || r.dir === 'se') h = Math.max(260, Math.min(900, r.oh + dy))
        if (r.dir === 'w') { w = Math.max(320, Math.min(760, r.ow - dx)); nx = r.ox + (r.ow - w) }
        if (r.dir === 'n') { h = Math.max(260, Math.min(900, r.oh - dy)); ny = r.oy + (r.oh - h) }
        setChatSize({ w, h })
        if (r.dir === 'w' || r.dir === 'n') setChatPos({ x: nx, y: ny })
      } else if (chatDragRef.current) {
        const d = chatDragRef.current
        if (chatMaximized) {
          setChatMaxShift({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy })
        } else {
          setChatPos({ x: Math.max(0, d.ox + e.clientX - d.sx), y: Math.max(0, d.oy + e.clientY - d.sy) })
        }
      } else if (dragRef.current) {
        const d = dragRef.current
        // 拖动只更新局部 state（节点+边实时跟随），不碰 store；松手才一次性提交
        const p = { id: d.id, x: d.ox + (e.clientX - d.sx) / view.scale, y: d.oy + (e.clientY - d.sy) / view.scale }
        dragPosRef.current = p
        setDragPos(p)
      } else if (panRef.current) {
        const p = panRef.current
        setView({ scale: view.scale, x: p.ox + e.clientX - p.sx, y: p.oy + e.clientY - p.sy })
      }
    }
    const up = () => {
      // 松手：把拖动结果一次性提交到 store（仅一次 commit）
      const p = dragPosRef.current
      if (p && dragRef.current) moveNode(p.id, p.x, p.y)
      dragPosRef.current = null
      setDragPos(null)
      dragRef.current = null; panRef.current = null; chatDragRef.current = null; chatResizeRef.current = null
      setInteracting(false)
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
    return () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up) }
  }, [moveNode, setView, view.scale, chatMaximized, setInteracting])

  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const next = Math.min(2, Math.max(0.35, view.scale * (e.deltaY < 0 ? 1.1 : 0.9)))
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const mx = e.clientX - rect.left, my = e.clientY - rect.top
    setView({ scale: next, x: mx - (mx - view.x) * (next / view.scale), y: my - (my - view.y) * (next / view.scale) })
  }
  const zoom = (factor: number) => setView({ ...view, scale: Math.min(2, Math.max(0.35, view.scale * factor)) })

  // ---- 操作 ----
  const openDeep = (parentId: string) => { setDeepParent(parentId); setDeepTitle(''); setDeepQuestion('') }
  const isRootParent = deepParent ? canvas.nodes[deepParent]?.kind === 'root' : false
  const confirmDeep = () => {
    if (!deepParent) return
    const id = addDeepNode(deepParent, deepTitle, deepQuestion)
    setSelected(id); setDeepParent(null)
    showToast(deepTitle.trim() ? `已创建节点：${deepTitle.trim()}` : '已创建未命名节点')
  }
  const openEdit = (id: string) => {
    const n = canvas.nodes[id]
    setEditId(id); setEditTitle(n?.title || '')
    setEditLabelText(n?.label?.text || '标签'); setEditLabelColor(n?.label?.color || 'forest')
  }
  const confirmEdit = () => {
    if (!editId) return
    const label: NodeLabel = { text: editLabelText.trim() || '标签', color: editLabelColor }
    editNode(editId, editTitle, label)
    setEditId(null); showToast(`已保存：${editTitle.trim() || '未命名'} · 标签「${label.text}」`)
  }
  const submitChat = () => {
    if (!selected || (!draft.trim() && !pendingImages.length && !pendingFiles.length)) return
    const images = pendingImages.length ? [...pendingImages] : undefined
    const files = pendingFiles.length ? [...pendingFiles] : undefined
    const text = draft.trim() || (images?.length ? '请描述这张图片' : '请查看这些文件')
    sendMessage(selected, text, images, thinkingOn, files)
    setDraft(''); setPendingImages([]); setPendingFiles([])
  }
  /** 导入第一步：确定资料名（来源=项目已有资料 / 手动），只建资料根节点 */
  const confirmImport = () => {
    const picked = library.find((item) => item.id === pickedLibraryId)
    if (!picked) { showToast('请先选择一个已有资料'); return }
    const title = picked.title
    const sourceId = picked.id  // m-/n- 前缀，后端据此读真实解析内容
    const meta = `${picked.kind === 'material' ? '已解析课件' : picked.kind === 'notebook' ? '已有笔记' : '导入资料'} · ${picked.meta}`
    const rootId = importMaterial(title, meta, sourceId)
    setImportOpen(false); setPickedLibraryId(null)
    setSelected(rootId)
    showToast(`已导入「${title}」，可点节点上的「手动建节点」或「AI 辅助建立节点」`)
  }
  /** 导入第二步：AI 给建议方向，用户命名才建一级节点 */
  /** 后台拉取真实资料库；失败保留本地 mock */
  useEffect(() => {
    let alive = true
    void pullLibrary().then((rows) => { if (alive && rows) setLibrary(rows) })
    return () => { alive = false }
  }, [])

  const suggestions = suggestBusy ? [] : suggestTree ?? IMPORT_SUGGESTIONS
  /** 推荐路径：用输入框里（AI 预填、用户可改）的标题建一级节点 */
  const confirmSuggest = () => {
    if (!suggestRootId) return
    const titles = importNames.map((t) => t.trim()).filter(Boolean)
    if (!titles.length) { showToast('请至少保留一个标题'); return }
    const labels = suggestions.slice(0, titles.length).map((s) => s.label)
    addSuggestedNodes(suggestRootId, titles, labels)
    setSuggestRootId(null); setImportNames([]); setSuggestTree(null)
    showToast(`已按确认的标题建立 ${titles.length} 个一级节点，可继续深挖下级`)
  }
  /** 一键路径第一步：打开预览，让用户先看 AI 要建的整棵树 */
  const confirmFullTree = () => {
    if (!suggestRootId) return
    setPreviewOpen(true)
  }
  /** 一键路径第二步：预览后确认应用 */
  const applyFullTree = () => {
    if (!suggestRootId) return
    buildFullTree(suggestRootId, suggestions)
    setPreviewOpen(false)
    setSuggestRootId(null); setImportNames([]); setSuggestTree(null)
    showToast('已按 AI 结构生成整张画布，可再调整命名与层级')
  }
  /** 生成知识导图（用户确认后才调用） */
  const doGenerateMindmap = () => {
    setMindmapBusy(true)
    void fetchMindmap().then((g) => { setMindmap(g); setMindmapBusy(false) })
  }
  /** 生成笔记（用户确认后才调用） */
  const doGenerateNote = () => {
    setNoteBusy(true); setNoteEditing(false)
    void generateNote().then((t) => { setNoteText(t); setNoteBusy(false) })
  }
  /** 打开总结：只展示界面，不调用 AI；已保存的内容用于回看 */
  const openSummary = (tab: 'map' | 'note') => {
    setSummaryTab(tab)
    setSummaryOpen(true)
    if (tab === 'map' && !mindmap && canvas.mindmap) setMindmap(canvas.mindmap)
    if (tab === 'note' && !noteText && canvas.note) setNoteText(canvas.note)
  }
  /** 点「AI 辅助建立节点」：取层级树，一级标题直接预填进输入框 */
  const startSuggest = (rootId: string) => {
    setSuggestRootId(rootId); setImportNames([]); setSuggestTree(null); setSuggestBusy(true)
    void fetchSuggestions(rootId).then((tree) => {
      const used = tree ?? IMPORT_SUGGESTIONS
      setSuggestTree(tree)
      setImportNames(used.map((n) => n.title))  // AI 标题直接填进输入框
      setSuggestBusy(false)
      if (!tree) showToast('AI 暂不可用，已用本地建议')
    })
  }
  const confirmAdopt = () => {
    if (unnamed.length) { showToast('请先给所有概念命名'); return }
    if (aiChange) {
      const ok = reparentNode(aiChange.id, aiChange.to)
      setSummaryOpen(false)
      showToast(ok ? '已采纳 AI 建议' : '该调整无法应用')
      return
    }
    if (!misplacement) { showToast('没有需要采纳的调整'); return }
    adoptMisplacement(misplacement); setSummaryOpen(false); showToast('已采纳 AI 建议')
  }

  const askDeleteNode = (id: string, x: number, y: number) => {
    setContextMenu({ kind: 'node', id, x, y })
  }
  const openDeleteConfirm = () => {
    if (!contextMenu) return
    const { kind, id } = contextMenu
    setContextMenu(null)
    if (kind === 'node') {
      const n = canvas.nodes[id]
      if (!n) return
      setConfirmDelete({ kind, id, count: subtreeSize(id), name: n.title || '未命名节点' })
    } else {
      const c = store.canvases.find((item) => item.id === id)
      if (!c) return
      setConfirmDelete({ kind, id, count: Object.keys(c.nodes).length, name: c.title || '未命名画布' })
    }
  }
  const executeDelete = () => {
    if (!confirmDelete) return
    if (confirmDelete.kind === 'node') {
      // 删除前判断选中节点是否在被删子树内
      const subtree = new Set<string>()
      const walk = (nid: string) => {
        const n = canvas.nodes[nid]
        if (!n) return
        subtree.add(nid)
        n.children.forEach(walk)
      }
      walk(confirmDelete.id)
      if (selected && subtree.has(selected)) setSelected(null)
      removeNode(confirmDelete.id)
      showToast(`已删除「${confirmDelete.name}」及其子树`)
    } else {
      removeCanvas(confirmDelete.id)
      showToast(`已删除画布「${confirmDelete.name}」`)
    }
    setConfirmDelete(null)
  }

  const renderTree = (parentId: string | null, indent: number, highlightId?: string): string => {
    const kids = parentId
      ? canvas.nodes[parentId]?.children ?? []
      : Object.values(canvas.nodes).filter((n) => !n.parent).map((n) => n.id)
    return kids.map((id) => {
      const n = canvas.nodes[id]
      if (!n) return ''
      const changed = id === highlightId
      return `<div class="tree-line${changed ? ' changed' : ''}">${indent ? '　'.repeat(indent) + '└ ' : ''}${n.title || '（未命名）'}</div>`
        + renderTree(id, indent + 1, highlightId)
    }).join('')
  }

  /** 可拖拽改层级：拖动节点 A 放到节点 B 上 => A 成为 B 的子节点；放到"根层"区 => A 升为顶层 */
  const renderDraggableTree = (parentId: string | null, indent: number): ReactNode => {
    const kids = parentId
      ? canvas.nodes[parentId]?.children ?? []
      : Object.values(canvas.nodes).filter((n) => !n.parent).map((n) => n.id)
    return kids.map((id) => {
      const n = canvas.nodes[id]
      if (!n) return null
      return (
        <div key={id}>
          <div className={`ac-tree-node${dragNodeId === id ? ' is-dragging' : ''}`}
            style={{ paddingLeft: indent * 16 }}
            draggable
            onDragStart={() => setDragNodeId(id)}
            onDragEnd={() => setDragNodeId(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              if (dragNodeId && dragNodeId !== id) {
                const ok = reparentNode(dragNodeId, id)
                showToast(ok ? `已把「${canvas.nodes[dragNodeId]?.title}」移到「${n.title}」下` : '不能把节点移到自己或自己的后代下')
              }
              setDragNodeId(null)
            }}
            title="拖到另一个节点上，成为它的子节点">
            <span className="ac-tree-grip">⠿</span>
            <span className={`ac-tree-tag ac-node-label--${n.label?.color || 'forest'}`}>{n.label?.text || '标签'}</span>
            <span className="ac-tree-title">{n.title || '（未命名）'}</span>
          </div>
          {renderDraggableTree(id, indent + 1)}
        </div>
      )
    })
  }

  return (
    <div className="ac-page">
      <div className="ac-topbar">
        <div className="ac-crumb">
          <span className="ac-sync-status" role="status">
            {syncStatus}
            {/失败|未同步|云端不可用|保留当前编辑/.test(syncStatus) &&
              <button type="button" className="ac-crumb-item" onClick={retrySync}>重试保存</button>}
          </span>
          <span>当前位置：</span>
          {chain.length === 0 ? <strong>根目录 · {canvas.title}</strong> : chain.map((n, i) => (
            <span key={n.id}>
              {i > 0 && <span className="ac-crumb-sep">›</span>}
              <button type="button" className="ac-crumb-item" onClick={() => openChat(n.id)}>{n.title}</button>
            </span>
          ))}
        </div>
        <div className="ac-toolbar">
          <button type="button" onClick={() => setHistoryOpen((v) => !v)} title="画布历史">◫ 画布</button>
          <button type="button" className="is-accent" onClick={() => setImportOpen(true)} title="导入资料">＋ 导入资料</button>
          <button type="button" className="is-teal" onClick={() => openSummary('map')} title="结束总结">◇ 总结</button>
          <span className="ac-toolbar-sep" />
          <button type="button" onClick={() => zoom(1 / 1.15)} title="缩小">−</button>
          <span className="ac-zoom">{Math.round(view.scale * 100)}%</span>
          <button type="button" onClick={() => zoom(1.15)} title="放大">+</button>
          <button type="button" onClick={() => { setView({ x: 0, y: 0, scale: 1 }); setSelected(null); setChatOpen(false) }}>重置</button>
          <span className="ac-toolbar-sep" />
          <button type="button" className={sourcePanelOpen ? 'is-active' : ''} onClick={() => setSourcePanelOpen((v) => !v)} title={rootSourceId ? '展开/收起资料预览' : '当前画布没有导入资料'} disabled={!rootSourceId}>◐ 资料</button>
          <button type="button" className={canvas.mindmap ? 'is-accent' : ''} onClick={() => setMindmapOpen(true)} title="查看知识导图">◈ 导图</button>
          <button type="button" className={canvas.note ? 'is-accent' : ''} onClick={() => setNoteOpen(true)} title="查看总结笔记">▤ 笔记</button>
          <button type="button" className="is-help" onClick={() => setHelpOpen(true)} title="使用说明">? 使用说明</button>
        </div>
      </div>

      {historyOpen && (
        <div className="ac-history-panel">
          <div className="ac-history-head">
            <span>画布历史 · 自动存档</span>
            <button type="button" onClick={() => { addCanvas(); setHistoryOpen(false); setSelected(null); showToast('已新建画布，原画布已自动存档') }}>＋ 新建画布</button>
          </div>
          {[...store.canvases].sort((a, b) => b.updatedAt - a.updatedAt).map((c) => (
            <div key={c.id} className={`ac-history-item${c.id === store.currentId ? ' is-active' : ''}`}
              onClick={() => { switchCanvas(c.id); setSelected(null); setChatOpen(false); showToast(`已打开画布：${c.title}`) }}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setContextMenu({ kind: 'canvas', id: c.id, x: e.clientX, y: e.clientY }) }}>
              <span className="ac-history-icon">{c.id === store.currentId ? '●' : '○'}</span>
              <span className="ac-history-main">
                <span className="ac-history-title">{c.title || '未命名画布'}</span>
                <span className="ac-history-meta">{Object.keys(c.nodes).length} 个节点 · {new Date(c.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              </span>
              {store.canvases.length > 1 && (
                <button type="button" className="ac-history-del" title="删除画布"
                  onClick={(e) => { e.stopPropagation(); setConfirmDelete({ kind: 'canvas', id: c.id, count: Object.keys(c.nodes).length, name: c.title || '未命名画布' }) }}>×</button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="ac-stage" onMouseDown={onStageMouseDown} onWheel={onWheel}>
        <svg className="ac-edges" aria-hidden="true">
          {edges.map((e) => <path key={e.id} d={e.d} className={selected === e.id ? 'is-active' : ''} />)}
        </svg>
        <div className="ac-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          {Object.values(canvas.nodes).map((n) => {
            return (
              <div key={n.id}
                className={`ac-node ac-node-${n.kind}${selected === n.id ? ' is-selected' : ''}`}
                style={{ left: dragPos?.id === n.id ? dragPos.x : n.x, top: dragPos?.id === n.id ? dragPos.y : n.y }}
                tabIndex={0}
                role="group"
                aria-label={n.title || '未命名节点'}
                onKeyDown={event => {
                  if (event.target !== event.currentTarget || event.key !== 'Enter') return
                  event.preventDefault()
                  setSelected(n.id)
                  openChat(n.id)
                }}
                onMouseDown={(e) => onNodeMouseDown(e, n)}
                onClick={() => setSelected(n.id)}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); askDeleteNode(n.id, e.clientX, e.clientY) }}
              >
                <div className="ac-node-head">
                  <span className={`ac-node-label ac-node-label--${n.label?.color || 'forest'}`}>{n.label?.text || '标签'}</span>
                  <span className={`ac-node-title${n.title ? '' : ' is-unnamed'}`}>{n.title || '（未命名）'}</span>
                </div>
                <div className="ac-node-body">{n.summary}</div>
                <div className="ac-node-foot">
                  <button type="button" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); openChat(n.id) }}>进入对话</button>
                  <button type="button" className="is-ghost" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); openEdit(n.id) }}>编辑</button>
                  {/* 祖宗也能生孩子：根节点手动建一级节点；非根节点手动深挖子节点 */}
                  <button type="button" className="is-ghost" onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); openDeep(n.id) }}>{n.kind === 'root' ? '手动建节点' : '深挖'}</button>
                  {n.kind === 'root' && n.children.length === 0 && (
                    <button type="button" className="is-ai" onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); startSuggest(n.id) }}>AI 辅助建立节点</button>
                  )}
                  <span className="ac-node-count">{n.children.length} 子</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* 框选 AI 回答文字后的追问浮标 */}
      {askSelection && (
        <button type="button" className="ac-ask-float"
          style={{ left: askSelection.x, top: askSelection.y }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={askFollowUp}
          title="用选中文字建立子节点并追问">
          ↳ 追问这句话
        </button>
      )}

      {/* 右侧资料预览侧边栏：memo 隔离，拖动节点时公式不重解析 */}
      <SourcePreviewPanel
        open={sourcePanelOpen}
        busy={sourceBusy}
        preview={sourcePreview}
        onToggle={toggleSourcePanel}
      />

      {chatOpen && selected && canvas.nodes[selected] && (
        <div className={`ac-chat-panel${chatMaximized ? ' is-maximized' : ''}`}
          style={{
            ...(chatMaximized
              ? { transform: `translate(${chatMaxShift.x}px, ${chatMaxShift.y}px)` }
              : { width: chatSize.w, height: chatSize.h, ...(chatPos ? { left: chatPos.x, top: chatPos.y, right: 'auto' } : {}) }),
            ['--ac-chat-font' as string]: `${chatFont}px`,
          }}>
          {/* 顶部工具条：钉可锁定；按住此栏拖动对话框；其余按钮留空位 */}
          <div className="ac-chat-bar"
            onMouseDown={(e) => {
              if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
              if (chatMaximized) {
                chatDragRef.current = { sx: e.clientX, sy: e.clientY, ox: chatMaxShift.x, oy: chatMaxShift.y }
              } else {
                const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
                chatDragRef.current = { sx: e.clientX, sy: e.clientY, ox: chatPos?.x ?? rect.left, oy: chatPos?.y ?? rect.top }
              }
              e.stopPropagation()
            }}>
            <button type="button" className={`ac-pin${chatPinned ? ' is-pinned' : ''}`} title={chatPinned ? '取消钉住' : '钉住对话框'}
              onClick={() => setChatPinned((v) => !v)}>⌖</button>
            <span className="ac-chat-bar-sep" />
            <button type="button" className="ac-bar-icon" title="新对话" onClick={() => showToast('后续阶段')}>⊞</button>
            <button type="button" className="ac-bar-icon" title="更多" onClick={() => showToast('后续阶段')}>⋯</button>
            <span className="ac-chat-bar-title">{canvas.nodes[selected].title || '（未命名）'}</span>
            <span className="ac-font-tools" title="字体大小（也可 Alt+滚轮调节）">
              <button type="button" className="ac-bar-icon" title="缩小字体" onClick={() => stepFont(-1)}>A−</button>
              <span className="ac-font-size">{chatFont}</span>
              <button type="button" className="ac-bar-icon" title="放大字体" onClick={() => stepFont(1)}>A+</button>
            </span>
            <button type="button" className="ac-bar-icon" title={chatMaximized ? '还原' : '最大化'}
              onClick={() => { setChatMaximized((v) => !v); setChatMaxShift({ x: 0, y: 0 }) }}>{chatMaximized ? '❐' : '□'}</button>
            <button type="button" className="ac-bar-icon" title="关闭" onClick={() => { setChatOpen(false); setChatPinned(false); setChatMaximized(false); setChatMaxShift({ x: 0, y: 0 }) }}>×</button>
          </div>
          {inherited.length > 0 && (
            <div className={`ac-inherited${inheritedOpen ? ' is-open' : ''}`}>
              <button type="button" className="ac-inherited-toggle" onClick={() => setInheritedOpen((v) => !v)}>
                <span className={`ac-inherited-arrow${inheritedOpen ? ' is-open' : ''}`}>▸</span>
                本节点继承的全部前辈记忆（{inherited.length} 代）· 新对话自动携带
              </button>
              {inheritedOpen && (
                <div className="ac-inherited-list">
                  {inherited.map((line, i) => <div key={i}><b>{i + 1}.</b> {line}</div>)}
                </div>
              )}
            </div>
          )}
          <div className="ac-chat-msgs"
            onWheel={(e) => {
              if (!e.altKey) return   // 仅 Alt+滚轮调字号，普通滚轮照常滚动，ctrl+滚轮留给浏览器
              e.preventDefault(); e.stopPropagation()
              stepFont(e.deltaY < 0 ? 1 : -1)
            }}>
            {(canvas.chats[selected] ?? []).map((m, i) => (
              <div key={i} className={`ac-msg ac-msg-${m.who}`}>
                <span>{m.who === 'me' ? '我' : `AI · ${canvas.nodes[selected].title || '未命名'}`}</span>
                {m.who === 'me' ? <div className="ac-msg-text">{m.text}</div> : (
                  <>
                    {m.thinking && <CanvasThinking thinking={m.thinking} live={!!m.streaming} />}
                    <div className="ac-msg-md" onMouseUp={onAnswerMouseUp}>
                      <CanvasMarkdown content={m.text} />
                      {m.streaming && <span className="ac-stream-cursor" aria-label="生成中" />}
                    </div>
                  </>
                )}
                {m.images && m.images.length > 0 && (
                  <div className="ac-msg-images">
                    {m.images.map((src, j) => <img key={j} src={src} alt={`附件图片 ${j + 1}`} onClick={() => window.open(src)} title="点击放大" />)}
                  </div>
                )}
                {m.files && m.files.length > 0 && (
                  <div className="ac-msg-files">
                    {m.files.map((f, j) => <span key={j} className="ac-msg-file">📎 {f.name} <small>{(f.size / 1024).toFixed(0)} KB · 暂不解析内容</small></span>)}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="ac-composer">
            <input ref={fileInputRef} type="file" accept="image/*" multiple hidden
              onChange={(e) => { onPickImages(e.target.files); e.target.value = '' }} />
            <input ref={docInputRef} type="file" multiple hidden
              onChange={(e) => { onPickFiles(e.target.files); e.target.value = '' }} />
            {pendingFiles.length > 0 && (
              <div className="ac-pending-files">
                {pendingFiles.map((f, i) => (
                  <span key={i} className="ac-pending-file">
                    📎 {f.name} <small>{(f.size / 1024).toFixed(0)} KB</small>
                    <button type="button" title="移除" onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}>×</button>
                  </span>
                ))}
              </div>
            )}
            {pendingImages.length > 0 && (
              <div className="ac-pending-images">
                {pendingImages.map((src, i) => (
                  <span key={i} className="ac-pending-img">
                    <img src={src} alt={`待发送图片 ${i + 1}`} />
                    <button type="button" title="移除" onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))}>×</button>
                  </span>
                ))}
              </div>
            )}
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)}
              onPaste={onComposerPaste}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) { e.preventDefault(); submitChat() } }}
              placeholder={pendingImages.length || pendingFiles.length ? '对附件补充说明…（Enter 发送，也可直接粘贴图片/文件）' : '发消息或粘贴图片/文件…（Enter 发送，Shift+Enter 换行）'} rows={2} />
            <div className="ac-composer-foot">
              <div className="ac-attach-wrap">
                <button type="button" className="ac-attach" title="添加" onClick={() => setAttachOpen((v) => !v)}>＋</button>
                {attachOpen && (
                  <div className="ac-attach-menu" onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={() => { setAttachOpen(false); fileInputRef.current?.click() }}>上传图片</button>
                    <button type="button" onClick={() => { setAttachOpen(false); docInputRef.current?.click() }}>上传文件</button>
                  </div>
                )}
              </div>
              <button type="button" className={`ac-think-toggle${thinkingOn ? ' is-on' : ''}`}
                title={thinkingOn ? '深度思考：已开启（点按关闭）' : '深度思考：已关闭（点按开启）'}
                onClick={() => setThinkingOn((v) => !v)}>思</button>
              <button type="button" className="ac-send" onClick={submitChat}>发送</button>
            </div>
          </div>
          {/* 四边 + 右下角拖拽调整对话框大小（最大化时不可用） */}
          {!chatMaximized && (['n', 's', 'e', 'w', 'se'] as const).map((dir) => (
            <div key={dir} className={`ac-resize ac-resize-${dir}`} title="拖动调整大小"
              onMouseDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault(); e.stopPropagation()
                const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
                chatResizeRef.current = {
                  dir, sx: e.clientX, sy: e.clientY,
                  ow: chatSize.w, oh: chatSize.h,
                  ox: chatPos?.x ?? rect.left, oy: chatPos?.y ?? rect.top,
                }
              }} />
          ))}
        </div>
      )}

      {/* 新建深挖节点：AI 零参与，用户命名 */}
      {deepParent && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>{isRootParent ? '手动新建一级节点' : '新建深挖节点'}</h3>
            <p>从「{canvas.nodes[deepParent]?.title}」开启新对话 · AI 不参与命名</p>
            <p className="ac-modal-inherit">将继承全部 {[...ancestors(deepParent), canvas.nodes[deepParent]].length} 代前辈记忆</p>
            <label>给这个新节点命名（你自己定，可留空）</label>
            <input value={deepTitle} onChange={(e) => setDeepTitle(e.target.value)} placeholder="例如：目标函数" />
            <label>你想在这段新对话里问的问题（可选）</label>
            <textarea value={deepQuestion} onChange={(e) => setDeepQuestion(e.target.value)} placeholder="例如：为什么目标函数要取最小值？" />
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setDeepParent(null)}>取消</button>
              <button type="button" className="is-primary" onClick={confirmDeep}>创建节点</button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑标题 / 标签 */}
      {editId && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>编辑节点</h3>
            <p>标题与左上角标签都由你设置。清空标题可演示"未命名"状态。</p>
            <label>标题</label>
            <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="给概念命名" />
            <label>标签文字（左上角徽章，默认如"一级节点"）</label>
            <input value={editLabelText} onChange={(e) => setEditLabelText(e.target.value)} placeholder="例如：一级节点 / 重点 / 前置" />
            <label>标签颜色</label>
            <div className="ac-label-colors">
              {LABEL_COLORS.map((c) => (
                <button type="button" key={c} title={c}
                  className={`ac-label-swatch ac-label-swatch--${c}${editLabelColor === c ? ' is-active' : ''}`}
                  onClick={() => setEditLabelColor(c)} />
              ))}
            </div>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setEditId(null)}>取消</button>
              <button type="button" className="is-primary" onClick={confirmEdit}>保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 导入资料第一步：两个来源选项，只建资料根节点 */}
      {importOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>导入资料</h3>
            <p>选择资料后先建立起点，再手动添加节点或请求 AI 建议。</p>
            {library.length === 0 && <p role="status">还没有可导入的资料，请先在笔记中添加资料。</p>}
            <div className="ac-library-list">
                {library.map((item) => (
                  <button type="button" key={item.id}
                    className={`ac-library-item${pickedLibraryId === item.id ? ' is-picked' : ''}`}
                    onClick={() => setPickedLibraryId(item.id)}>
                    <span className="ac-lib-icon">{item.kind === 'material' ? '文' : item.kind === 'notebook' ? '笔' : '导'}</span>
                    <span className="ac-lib-main">
                      <span className="ac-lib-title">{/^lib-[mn]\d+$/.test(item.id) && '示例 · '}{item.title}</span>
                      <span className="ac-lib-meta">{item.kind === 'material' ? '已解析课件' : item.kind === 'notebook' ? '已有笔记' : '导入资料'} · {item.meta}</span>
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

      {/* 导入资料第二步：AI 提炼层级树，标题预填进输入框，用户可改 */}
      {suggestRootId && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>AI 辅助建立节点</h3>
            <p>资料：「{canvas.nodes[suggestRootId]?.title || '—'}」。{suggestBusy ? '正在准备建议。' : suggestTree ? '可直接修改下方建议标题。' : '暂时无法获取资料分析结果。以下为示例结构，未根据资料生成。'}</p>
            {suggestBusy && <p className="ac-ai-busy">AI 正在分析资料结构…</p>}
            {suggestions.map((s, i) => (
              <div key={i} className="ac-suggest">
                <div className="ac-suggest-row">
                  <span className={`ac-node-label ac-node-label--${s.label?.color || 'sage'}`}>{s.label?.text || '概念'}</span>
                  <input value={importNames[i] ?? s.title}
                    onChange={(e) => setImportNames((prev) => {
                      const next = [...prev]; next[i] = e.target.value; return next
                    })}
                    placeholder="一级标题（留空则不建立）" />
                </div>
                {(s.children?.length ?? 0) > 0 && (
                  <div className="ac-suggest-children">下级：{s.children?.map((c) => c.title).join(' · ')}</div>
                )}
              </div>
            ))}
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setSuggestRootId(null)}>取消</button>
              <button type="button" className="is-ghost" title="先预览整张画布，确认后再应用" disabled={suggestBusy} onClick={confirmFullTree}>预览整张画布</button>
              <button type="button" className="is-primary" disabled={suggestBusy} onClick={confirmSuggest}>按这些标题建一级节点</button>
            </div>
            <p className="ac-hint-muted">提示：自己一步步深挖、亲自命名，通常比一键生成更贴合你的理解。</p>
          </div>
        </div>
      )}

      {/* 一键生成·预览：先看 AI 要建的整棵树，确认后才应用 */}
      {previewOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>{suggestTree ? '预览 AI 生成的画布' : '预览示例画布'}</h3>
            <p>点「应用」后，才会按下方层级创建节点。</p>
            <div className="ac-preview-tree">
              <div className="ac-preview-root">◈ {canvas.nodes[suggestRootId ?? '']?.title || '资料'}</div>
              {suggestions.map((n, i) => (
                <PreviewNode key={i} node={n} depth={1} />
              ))}
            </div>
            <p className="ac-hint-muted">建议：自己一步步深挖、亲自命名，通常比一键生成更贴合你的理解。</p>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setPreviewOpen(false)}>返回修改</button>
              <button type="button" className="is-primary" onClick={applyFullTree}>应用，生成整张画布</button>
            </div>
          </div>
        </div>
      )}

      {/* 结束总结：导图 / 笔记 */}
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
                <p className="ac-ai-busy">AI 正在综合课程资料、你的节点与各节点对话，生成知识导图…</p>
              ) : mindmap ? (
                <>
                  <p className="ac-map-hint">AI 综合了课程资料{canvas.nodes[Object.keys(canvas.nodes).find((id) => canvas.nodes[id].kind === 'root') ?? '']?.title || ''}、你建的节点与各节点对话重新生成这张导图——你建的层级只作为参考，关系不限父子。</p>
                  <MindmapView graph={mindmap} />
                  {canvas.mindmapUpdatedAt && <p className="ac-hint-muted">已保存于 {new Date(canvas.mindmapUpdatedAt).toLocaleString('zh-CN')}</p>}
                  <div className="ac-modal-actions">
                    <button type="button" className="is-ghost" onClick={doGenerateMindmap}>重新生成</button>
                    <button type="button" className="is-ghost" onClick={() => { if (mindmap) { saveMindmap(mindmap); showToast('导图已保存到当前画布') } }}>保存到画布</button>
                    <button type="button" className="is-primary" onClick={() => setSummaryOpen(false)}>关闭</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="ac-map-hint">AI 将综合课程资料、你建的节点与各节点对话，生成一张知识导图（含关系类型与解释）。</p>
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
                <p>AI 根据全部历史消息整理的笔记，保存到当前画布可随时查看：</p>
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
                <p className="ac-map-hint">AI 将整理本画布全部历史消息，生成一份结构化笔记。</p>
                <div className="ac-modal-actions">
                  <button type="button" className="is-ghost" onClick={() => setSummaryOpen(false)}>取消</button>
                  <button type="button" className="is-primary" onClick={doGenerateNote}>确认生成笔记</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 右键菜单：只有删除 */}
      {contextMenu && (
        <div className="ac-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={openDeleteConfirm}>删除{contextMenu.kind === 'node' ? '节点' : '画布'}</button>
        </div>
      )}

      {/* 删除二次确认 */}
      {confirmDelete && (
        <div className="ac-modal-mask">
          <div className="ac-modal">
            <h3>确认删除{confirmDelete.kind === 'node' ? '节点' : '画布'}</h3>
            <p>
              {confirmDelete.kind === 'node'
                ? <>将删除「{confirmDelete.name}」及其整棵子树，共 <b>{confirmDelete.count}</b> 个节点（含各自的对话记录）。此操作不可撤销。</>
                : <>将删除画布「{confirmDelete.name}」及其 <b>{confirmDelete.count}</b> 个节点与全部对话。此操作不可撤销。</>}
            </p>
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setConfirmDelete(null)}>取消</button>
              <button type="button" className="is-danger" onClick={executeDelete}>确认删除</button>
            </div>
          </div>
        </div>
      )}

      {/* 查看已存知识导图 */}
      {mindmapOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>知识导图 · {canvas.title}</h3>
            <p>{canvas.mindmapUpdatedAt ? `保存于 ${new Date(canvas.mindmapUpdatedAt).toLocaleString('zh-CN')} · 存于当前画布` : '还没有保存导图，点「◇ 总结」→「思维导图」可生成并保存。'}</p>
            {canvas.mindmap ? (
              <MindmapView graph={canvas.mindmap} />
            ) : (
              <div className="ac-name-warning">（暂无导图）</div>
            )}
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setMindmapOpen(false)}>关闭</button>
              <button type="button" className="is-primary" onClick={() => { setMindmapOpen(false); setSummaryTab('map'); setSummaryOpen(true) }}>在总结中打开</button>
            </div>
          </div>
        </div>
      )}

      {/* 查看已存总结笔记 */}
      {noteOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide">
            <h3>总结笔记 · {canvas.title}</h3>
            <p>{canvas.noteUpdatedAt ? `保存于 ${new Date(canvas.noteUpdatedAt).toLocaleString('zh-CN')} · 存于当前画布` : '还没有保存笔记，点「◇ 总结」→「笔记生成」可整理并保存。'}</p>
            {canvas.note ? (
              <div className="ac-note-rendered ac-note-view"><CanvasMarkdown content={canvas.note} /></div>
            ) : (
              <p className="ac-hint-muted">（暂无笔记）</p>
            )}
            <div className="ac-modal-actions">
              <button type="button" className="is-ghost" onClick={() => setNoteOpen(false)}>关闭</button>
              <button type="button" className="is-primary" onClick={() => { navigator.clipboard?.writeText(canvas.note || ''); showToast('笔记已复制') }}>复制笔记</button>
            </div>
          </div>
        </div>
      )}

      {/* 使用说明：面向终端用户 */}
      {helpOpen && (
        <div className="ac-modal-mask">
          <div className="ac-modal is-wide ac-help">
            <h3>AI 画布 · 使用说明</h3>
            <p>把学习过程拆成一棵概念树：每个节点保留自己的对话，遇到不懂的内容时可以继续向下深挖，完成后再回到上层。</p>

            <div className="ac-help-section">
              <h4>从资料开始</h4>
              <ol>
                <li>点顶部「＋ 导入资料」，从列表选择已有课件或 Notebook，再点「导入为资料起点」。导入只建立根节点，不会自动创建整棵树。</li>
                <li>选中根节点后，可点「手动建节点」自己命名一级概念，也可点「AI 辅助建立节点」获取结构建议。</li>
                <li>AI 建议可以编辑一级标题后逐个创建；也可以点「预览整张画布」，检查完整层级后再确认应用。</li>
                <li>导入真实资料后，点顶部「◐ 资料」可预览课件原文件或解析文本，也可查看 Notebook 正文。</li>
              </ol>
            </div>

            <div className="ac-help-section">
              <h4>节点与学习对话</h4>
              <ul>
                <li>每个节点都有独立对话。点「进入对话」开始提问；节点标题和标签由你设置，点「编辑」可修改标题、标签文字和颜色。</li>
                <li>点根节点的「手动建节点」创建一级节点；点其他节点的「深挖」创建子节点。节点层级由创建时选定的父节点决定，拖动画布上的节点只会调整位置。</li>
                <li>子节点提问时会携带祖先节点沉淀的记忆与近期对话。首次提问尽量写清概念名称和问题背景。</li>
                <li>新建节点窗口里的可选问题会作为初始示例显示；要让 AI 实际回答，请进入该节点对话并发送问题。</li>
                <li>选中 AI 回答中的一段文字后，点「↳ 追问这句话」可用它创建子节点；之后的提问会围绕所选内容展开。</li>
              </ul>
            </div>

            <div className="ac-help-section">
              <h4>总结与回看</h4>
              <ul>
                <li>点「◇ 总结」选择「笔记生成」或「思维导图」。笔记生成后可预览、编辑或重新生成；确认后点「保存到画布」。</li>
                <li>知识导图展示概念、关系类型和总览。点击节点可查看解释及相关关系；拖动节点可调整当前图面上的位置。</li>
                <li>生成结果需要点「保存到画布」才会保留。顶部「◈ 导图」和「▤ 笔记」用于查看已保存内容；笔记查看页还可复制正文。</li>
              </ul>
            </div>

            <div className="ac-help-section">
              <h4>操作速查</h4>
              <ul>
                <li><b>画布</b>：「◫ 画布」里可新建、切换或删除画布；右键画布历史项可打开删除菜单。删除节点会连同整个子树及其对话一起删除，并需确认。</li>
                <li><b>视图</b>：拖动节点调整位置；拖动空白处平移；滚轮缩放；工具栏「＋」「−」缩放，「重置」恢复默认视图。</li>
                <li><b>对话框</b>：默认钉住，点图钉取消钉住；拖顶部栏移动，拖边缘或右下角调整大小；方框按钮最大化或还原。</li>
                <li><b>文字与发送</b>：「A− / A+」调整字号，也可按住 Alt 滚动鼠标滚轮；Enter 发送，Shift+Enter 换行。</li>
                <li><b>思考模式</b>：点「思」切换；开启后生成时间可能更长，思考内容可在回答中展开查看。</li>
              </ul>
            </div>

            <div className="ac-help-section">
              <h4>附件与资料范围</h4>
              <ul>
                <li>可粘贴或上传图片，图片会压缩后随问题发送；一次最多发送 4 张。</li>
                <li>普通文件目前只显示文件名和大小，不会读取文件内容或发送给 AI。需要基于课件学习时，请从资料库导入已解析的课件。</li>
                <li>资料库暂不可用或没有真实条目时，列表可能显示演示资料；演示资料不含真实课件或笔记内容。</li>
              </ul>
            </div>

            <div className="ac-help-section">
              <h4>保存与可用状态</h4>
              <ul>
                <li>画布操作会自动保存到当前浏览器。登录后会尝试同步到服务端；离线时保留本地数据。</li>
                <li>本地画布存在浏览器缓存中。未同步的修改优先保留在本机。不同设备上的更改不会自动合并。切换账号前请先确认重要内容已同步。</li>
                <li>AI 问答、真实资料建议和知识导图需要登录及可用的模型服务。部分功能不可用时会退回本地示例或简化笔记；知识导图没有离线生成能力。</li>
                <li>对话框中的「新对话」和「更多」目前尚未开放。</li>
              </ul>
            </div>

            <div className="ac-modal-actions">
              <button type="button" className="is-primary" onClick={() => setHelpOpen(false)}>知道了</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="ac-toast">{toast}</div>}
    </div>
  )
}

export function loadAiCanvasPage() {
  return import('./AiCanvasPage')
}
