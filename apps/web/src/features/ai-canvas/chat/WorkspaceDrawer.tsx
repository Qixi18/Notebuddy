/**
 * 批次 03 + 视觉规范 1：右侧统一可调宽工作抽屉（WorkspaceDrawer）。
 * - 默认停靠画布右侧，支持拖拽左边缘调宽（340px–720px），避免与资料预览栏和画布打架；
 * - 支持一键切换为浮动窗模式（可拖动、四边调尺寸）或最大化模式；
 * - 整合「本次回答依据（祖先记忆与划词焦点，支持点击跳回祖先）」+「节点多轮对话」+「停止生成与失败重试」。
 */
import { useEffect, useRef, useState, type ClipboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { CanvasMarkdown } from '../CanvasMarkdown'
import { CanvasThinking } from '../CanvasThinking'
import type { CanvasNode, ChatMessage } from '../types'
import {
  IconChevronRight,
  IconDock,
  IconFloat,
  IconMaximize,
  IconMinimize,
  IconPin,
  IconPlus,
  IconRefresh,
  IconStop,
  IconX,
} from '../components/Icons'

interface WorkspaceDrawerProps {
  open: boolean
  node: CanvasNode | null
  ancestors: CanvasNode[]
  messages: ChatMessage[]
  isRunning: boolean
  docked: boolean
  drawerWidth: number
  sourcePanelOpen: boolean
  chatPinned: boolean
  onToggleDocked: () => void
  onChangeDrawerWidth: (w: number) => void
  onTogglePinned: () => void
  onClose: () => void
  onJumpToNode: (id: string) => void
  onSendMessage: (text: string, images?: string[], thinking?: boolean, files?: Array<{ name: string; size: number }>) => void
  onStopGeneration: () => void
  onRetryLast: (thinking?: boolean) => void
  onAnswerMouseUp: () => void
}

export function WorkspaceDrawer({
  open,
  node,
  ancestors,
  messages,
  isRunning,
  docked,
  drawerWidth,
  sourcePanelOpen,
  chatPinned,
  onToggleDocked,
  onChangeDrawerWidth,
  onTogglePinned,
  onClose,
  onJumpToNode,
  onSendMessage,
  onStopGeneration,
  onRetryLast,
  onAnswerMouseUp,
}: WorkspaceDrawerProps) {
  const [chatFont, setChatFont] = useState(13.5)
  const [thinkingOn, setThinkingOn] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [chatMaximized, setChatMaximized] = useState(false)
  const [chatPos, setChatPos] = useState<{ x: number; y: number } | null>(null)
  const [chatSize, setChatSize] = useState<{ w: number; h: number }>({ w: 420, h: 540 })
  /** 按节点 ID 隔离草稿与待发附件，切换节点绝不串稿 */
  const [draftByNode, setDraftByNode] = useState<Record<string, string>>({})
  const [imagesByNode, setImagesByNode] = useState<Record<string, string[]>>({})
  const [filesByNode, setFilesByNode] = useState<Record<string, Array<{ name: string; size: number }>>>({})
  const [attachOpen, setAttachOpen] = useState(false)

  const activeNodeId = node?.id ?? ''
  const draft = activeNodeId ? (draftByNode[activeNodeId] ?? '') : ''
  const pendingImages = activeNodeId ? (imagesByNode[activeNodeId] ?? []) : []
  const pendingFiles = activeNodeId ? (filesByNode[activeNodeId] ?? []) : []
  const setDraft = (val: string) => {
    if (!activeNodeId) return
    setDraftByNode((prev) => ({ ...prev, [activeNodeId]: val }))
  }
  const setPendingImages = (updater: string[] | ((prev: string[]) => string[])) => {
    if (!activeNodeId) return
    setImagesByNode((prev) => {
      const cur = prev[activeNodeId] ?? []
      return { ...prev, [activeNodeId]: typeof updater === 'function' ? updater(cur) : updater }
    })
  }
  const setPendingFiles = (
    updater: Array<{ name: string; size: number }> | ((prev: Array<{ name: string; size: number }>) => Array<{ name: string; size: number }>),
  ) => {
    if (!activeNodeId) return
    setFilesByNode((prev) => {
      const cur = prev[activeNodeId] ?? []
      return { ...prev, [activeNodeId]: typeof updater === 'function' ? updater(cur) : updater }
    })
  }

  const fileInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const msgsRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const resizeRef = useRef<{ dir: 'dock-w' | 'n' | 's' | 'e' | 'w' | 'se'; sx: number; sy: number; ow: number; oh: number; ox: number; oy: number } | null>(null)

  const stepFont = (delta: number) => setChatFont((v) => Math.max(11, Math.min(22, Number((v + delta).toFixed(1)))))

  // 流式输出时自动保持底部可见
  useEffect(() => {
    const el = msgsRef.current
    if (!el) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) {
      el.scrollTop = el.scrollHeight
    }
  }, [messages])

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (resizeRef.current) {
        const r = resizeRef.current
        const dx = e.clientX - r.sx
        const dy = e.clientY - r.sy
        if (r.dir === 'dock-w') {
          onChangeDrawerWidth(Math.max(340, Math.min(720, r.ow - dx)))
          return
        }
        let w = r.ow, h = r.oh, nx = r.ox, ny = r.oy
        if (r.dir === 'e' || r.dir === 'se') w = Math.max(320, Math.min(760, r.ow + dx))
        if (r.dir === 's' || r.dir === 'se') h = Math.max(280, Math.min(900, r.oh + dy))
        if (r.dir === 'w') { w = Math.max(320, Math.min(760, r.ow - dx)); nx = r.ox + (r.ow - w) }
        if (r.dir === 'n') { h = Math.max(280, Math.min(900, r.oh - dy)); ny = r.oy + (r.oh - h) }
        setChatSize({ w, h })
        if (r.dir === 'w' || r.dir === 'n') setChatPos({ x: nx, y: ny })
      } else if (dragRef.current) {
        const d = dragRef.current
        setChatPos({ x: Math.max(0, d.ox + e.clientX - d.sx), y: Math.max(0, d.oy + e.clientY - d.sy) })
      }
    }
    const up = () => {
      dragRef.current = null
      resizeRef.current = null
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
    return () => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }
  }, [onChangeDrawerWidth])

  if (!open || !node) return null

  const onPickImages = (files: FileList | null) => {
    if (!files?.length) return
    Array.from(files).filter((f) => f.type.startsWith('image/')).slice(0, 4).forEach((file) => {
      const img = new Image()
      const url = URL.createObjectURL(file)
      img.onload = () => {
        const max = 1400
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        const cv = document.createElement('canvas')
        cv.width = Math.round(img.width * scale)
        cv.height = Math.round(img.height * scale)
        cv.getContext('2d')?.drawImage(img, 0, 0, cv.width, cv.height)
        setPendingImages((prev) => [...prev, cv.toDataURL('image/jpeg', 0.82)].slice(0, 4))
        URL.revokeObjectURL(url)
      }
      img.src = url
    })
  }

  const onPickFiles = (files: FileList | File[] | null) => {
    if (!files) return
    const all = Array.from(files)
    const images = all.filter((f) => f.type.startsWith('image/'))
    const metas = all.filter((f) => !f.type.startsWith('image/')).slice(0, 5).map((f) => ({ name: f.name, size: f.size }))
    if (images.length) {
      const dt = new DataTransfer()
      images.forEach((f) => dt.items.add(f))
      onPickImages(dt.files)
    }
    if (metas.length) setPendingFiles((prev) => [...prev, ...metas].slice(0, 5))
  }

  const onComposerPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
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
    e.preventDefault()
    if (imageFiles.length) {
      const dt = new DataTransfer()
      imageFiles.forEach((f) => dt.items.add(f))
      onPickImages(dt.files)
    }
    if (docFiles.length) onPickFiles(docFiles)
  }

  const submitChat = () => {
    if (!draft.trim() && !pendingImages.length && !pendingFiles.length) return
    const images = pendingImages.length ? [...pendingImages] : undefined
    const files = pendingFiles.length ? [...pendingFiles] : undefined
    const text = draft.trim() || (images?.length ? '请描述这张图片' : '请查看这些文件')
    onSendMessage(text, images, thinkingOn, files)
    setDraft('')
    setPendingImages([])
    setPendingFiles([])
  }

  const startBarDrag = (e: ReactMouseEvent) => {
    if (docked || chatMaximized || e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: chatPos?.x ?? rect.left, oy: chatPos?.y ?? rect.top }
    e.stopPropagation()
  }

  const panelClass = [
    'ac-chat-panel',
    docked && !chatMaximized ? 'is-docked' : 'is-floating',
    chatMaximized ? 'is-maximized' : '',
    docked && sourcePanelOpen && !chatMaximized ? 'has-source-beside' : '',
  ].filter(Boolean).join(' ')

  const panelStyle: React.CSSProperties = {
    ['--ac-chat-font' as string]: `${chatFont}px`,
    ...(chatMaximized
      ? {}
      : docked
        ? { width: drawerWidth }
        : { width: chatSize.w, height: chatSize.h, ...(chatPos ? { left: chatPos.x, top: chatPos.y, right: 'auto' } : {}) }),
  }

  return (
    <aside className={panelClass} style={panelStyle} onMouseDown={(e) => e.stopPropagation()}>
      {/* 停靠模式下的左侧拖拽调宽手柄 */}
      {docked && !chatMaximized && (
        <div
          className="ac-drawer-resizer"
          title="拖动调整抽屉宽度（双击重置）"
          onDoubleClick={() => onChangeDrawerWidth(420)}
          onMouseDown={(e) => {
            if (e.button !== 0) return
            e.preventDefault()
            e.stopPropagation()
            resizeRef.current = { dir: 'dock-w', sx: e.clientX, sy: e.clientY, ow: drawerWidth, oh: 0, ox: 0, oy: 0 }
          }}
        />
      )}

      {/* 顶栏 */}
      <div className="ac-chat-bar" onMouseDown={startBarDrag}>
        <span className={`ac-node-label ac-node-label--${node.label?.color || 'forest'}`}>
          {node.label?.text || '节点'}
        </span>
        <span className="ac-chat-bar-title" title={node.title || '（未命名）'}>
          {node.title || '（未命名）'}
        </span>

        <span className="ac-font-tools" title="字体大小（也可 Alt+滚轮调节）">
          <button type="button" className="ac-bar-icon" title="缩小字体" onClick={() => stepFont(-1)}>A−</button>
          <span className="ac-font-size">{Math.round(chatFont)}</span>
          <button type="button" className="ac-bar-icon" title="放大字体" onClick={() => stepFont(1)}>A+</button>
        </span>

        {!docked && !chatMaximized && (
          <button
            type="button"
            className={`ac-bar-icon${chatPinned ? ' is-pinned' : ''}`}
            title={chatPinned ? '已钉住（点空白处不关闭）' : '点击钉住浮动窗'}
            onClick={onTogglePinned}
          >
            <IconPin size={14} />
          </button>
        )}

        <button
          type="button"
          className="ac-bar-icon"
          title={docked ? '切换为浮动窗口' : '停靠到右侧工作抽屉'}
          onClick={() => { setChatMaximized(false); onToggleDocked() }}
        >
          {docked ? <IconFloat size={14} /> : <IconDock size={14} />}
        </button>

        <button
          type="button"
          className="ac-bar-icon"
          title={chatMaximized ? '还原' : '最大化阅读'}
          onClick={() => setChatMaximized((v) => !v)}
        >
          {chatMaximized ? <IconMinimize size={14} /> : <IconMaximize size={14} />}
        </button>

        <button type="button" className="ac-bar-icon" title="关闭面板" onClick={onClose}>
          <IconX size={15} />
        </button>
      </div>

      {/* 本次回答依据（祖先记忆 + 划词重点），支持点击祖先跳回 */}
      {(ancestors.length > 0 || node.focusText) && (
        <div className={`ac-inherited${contextOpen ? ' is-open' : ''}`}>
          <button type="button" className="ac-inherited-toggle" onClick={() => setContextOpen((v) => !v)}>
            <span className={`ac-inherited-arrow${contextOpen ? ' is-open' : ''}`}>
              <IconChevronRight size={13} />
            </span>
            <span>本次回答依据</span>
            <span className="ac-inherited-badge">
              {ancestors.length} 代祖先{node.focusText ? ' · 含划词重点' : ''}
            </span>
          </button>
          {contextOpen && (
            <div className="ac-inherited-list">
              {node.focusText && (
                <div className="ac-context-focus">
                  <span className="ac-context-tag">追问重点</span>
                  <span>「{node.focusText}」</span>
                </div>
              )}
              {ancestors.map((a, i) => (
                <div key={a.id} className="ac-context-row">
                  <span className="ac-context-idx">{i + 1}</span>
                  <button type="button" className="ac-context-chip" onClick={() => onJumpToNode(a.id)} title="点击跳转到该祖先节点">
                    {a.title || '（未命名）'}
                  </button>
                  <span className="ac-context-desc">{a.memory || a.summary || '默认继承'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 对话消息流 */}
      <div
        ref={msgsRef}
        className="ac-chat-msgs"
        onWheel={(e) => {
          if (!e.altKey) return
          e.preventDefault()
          e.stopPropagation()
          stepFont(e.deltaY < 0 ? 1 : -1)
        }}
      >
        {messages.length === 0 ? (
          <div className="ac-chat-empty">
            <p>围绕「<strong>{node.title || '当前主题'}</strong>」开始提问</p>
            <span>AI 会自动携带上层祖先沉淀的记忆，选中回答中的任意句子可直接追问建子节点。</span>
          </div>
        ) : (
          messages.map((m, i) => (
            <div key={m.id ?? i} className={`ac-msg ac-msg-${m.who}${m.status === 'failed' ? ' is-failed' : ''}`}>
              <span className="ac-msg-role">
                {m.who === 'me' ? '我' : `AI · ${node.title || '未命名'}`}
                {m.status === 'stopped' && <em className="ac-msg-tag">已停止</em>}
              </span>
              {m.who === 'me' ? (
                <div className="ac-msg-text">{m.text}</div>
              ) : (
                <>
                  {m.thinking && <CanvasThinking thinking={m.thinking} live={Boolean(m.streaming)} />}
                  {(m.text || m.streaming) && (
                    <div className="ac-msg-md" onMouseUp={onAnswerMouseUp}>
                      <CanvasMarkdown content={m.text} />
                      {m.streaming && <span className="ac-stream-cursor" aria-label="生成中" />}
                    </div>
                  )}
                  {m.errorText && (
                    <div className="ac-msg-error" role="alert">
                      <span>{m.errorText}</span>
                      {i === messages.length - 1 && !isRunning && (
                        <button type="button" onClick={() => onRetryLast(thinkingOn)}>
                          <IconRefresh size={12} /> 重试
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
              {m.images && m.images.length > 0 && (
                <div className="ac-msg-images">
                  {m.images.map((src, j) => (
                    <img key={j} src={src} alt={`附件图片 ${j + 1}`} onClick={() => window.open(src)} title="点击放大" />
                  ))}
                </div>
              )}
              {m.files && m.files.length > 0 && (
                <div className="ac-msg-files">
                  {m.files.map((f, j) => (
                    <span key={j} className="ac-msg-file">
                      {f.name} <small>{(f.size / 1024).toFixed(0)} KB · 暂不解析内容</small>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* 底部输入区 */}
      <div className="ac-composer">
        <input ref={fileInputRef} type="file" accept="image/*" multiple hidden
          onChange={(e) => { onPickImages(e.target.files); e.target.value = '' }} />
        <input ref={docInputRef} type="file" multiple hidden
          onChange={(e) => { onPickFiles(e.target.files); e.target.value = '' }} />

        {pendingFiles.length > 0 && (
          <div className="ac-pending-files">
            {pendingFiles.map((f, i) => (
              <span key={i} className="ac-pending-file">
                {f.name} <small>{(f.size / 1024).toFixed(0)} KB</small>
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

        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={onComposerPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) {
              e.preventDefault()
              submitChat()
            }
          }}
          placeholder={pendingImages.length || pendingFiles.length ? '对附件补充说明…（Enter 发送）' : '输入问题或粘贴图片…（Enter 发送，Shift+Enter 换行）'}
          rows={2}
        />

        <div className="ac-composer-foot">
          <div className="ac-attach-wrap">
            <button type="button" className="ac-attach" title="添加图片或文件" onClick={() => setAttachOpen((v) => !v)}>
              <IconPlus size={14} />
            </button>
            {attachOpen && (
              <div className="ac-attach-menu" onClick={(e) => e.stopPropagation()}>
                <button type="button" onClick={() => { setAttachOpen(false); fileInputRef.current?.click() }}>上传图片</button>
                <button type="button" onClick={() => { setAttachOpen(false); docInputRef.current?.click() }}>上传文件（仅元数据）</button>
              </div>
            )}
          </div>
          <button
            type="button"
            className={`ac-think-toggle${thinkingOn ? ' is-on' : ''}`}
            title={thinkingOn ? '深度思考：已开启' : '深度思考：已关闭'}
            onClick={() => setThinkingOn((v) => !v)}
          >
            深度思考
          </button>
          {isRunning ? (
            <button type="button" className="ac-send is-stop" onClick={onStopGeneration} title="停止当前回答">
              <IconStop size={12} /> 停止
            </button>
          ) : (
            <button type="button" className="ac-send" onClick={submitChat}>发送</button>
          )}
        </div>
      </div>

      {/* 浮动模式下的四边与右下角调尺寸手柄 */}
      {!docked && !chatMaximized && (['n', 's', 'e', 'w', 'se'] as const).map((dir) => (
        <div
          key={dir}
          className={`ac-resize ac-resize-${dir}`}
          title="拖动调整大小"
          onMouseDown={(e) => {
            if (e.button !== 0) return
            e.preventDefault()
            e.stopPropagation()
            const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
            resizeRef.current = { dir, sx: e.clientX, sy: e.clientY, ow: chatSize.w, oh: chatSize.h, ox: chatPos?.x ?? rect.left, oy: chatPos?.y ?? rect.top }
          }}
        />
      ))}
    </aside>
  )
}
