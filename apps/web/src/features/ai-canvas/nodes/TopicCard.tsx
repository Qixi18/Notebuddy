/**
 * 批次 03 + 视觉规范升级：节点卡片组件（memo 隔离 + ResizeObserver 实测宽高）。
 * - 差异化材质：资料卡带书脊竖条与鼠尾草淡底，主题卡呈温润纸感；
 * - 默认极简，Hover/选中时正上方浮出悬浮工具条，消除满屏常驻按钮噪音；
 * - 支持紧凑态/摘要态、分支折叠 +N 角标、AI 运行态呼吸微光、焦点聚光灯与语义缩放。
 */
import { memo, useEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react'
import type { CanvasNode, ChatMessage } from '../types'
import type { NodeSize } from '../domain/layout'
import {
  IconBranch,
  IconCompact,
  IconEdit,
  IconFold,
  IconMessage,
  IconSparkles,
  IconTrash,
  IconUnfold,
} from '../components/Icons'

interface TopicCardProps {
  node: CanvasNode
  x: number
  y: number
  messages: ChatMessage[]
  isSelected: boolean
  isPrimarySelected: boolean
  isPathActive: boolean
  isDimmed: boolean
  isRunning: boolean
  isDragging: boolean
  hiddenCount: number
  mapZoomMode: boolean
  onMeasure: (id: string, size: NodeSize) => void
  onMouseDown: (e: ReactMouseEvent, node: CanvasNode) => void
  onClick: (e: ReactMouseEvent, node: CanvasNode) => void
  onDoubleClick: (node: CanvasNode) => void
  onContextMenu: (e: ReactMouseEvent, node: CanvasNode) => void
  onOpenChat: (id: string) => void
  onOpenEdit: (id: string) => void
  onOpenDeep: (id: string) => void
  onStartSuggest: (id: string) => void
  onToggleCollapse: (id: string) => void
  onToggleDisplay: (id: string) => void
  onRequestDelete: (id: string) => void
}

function getPreviewExcerpt(node: CanvasNode, messages: ChatMessage[]): { text: string; isExcerpt: boolean } {
  if (node.memory?.trim()) return { text: node.memory.trim(), isExcerpt: false }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.who === 'ai' && m.status !== 'failed' && m.text.trim()) {
      const cleaned = m.text.replace(/[#*`>$]/g, '').replace(/\s+/g, ' ').trim()
      return { text: cleaned.slice(0, 96), isExcerpt: true }
    }
  }
  return { text: node.summary || '', isExcerpt: false }
}

export const TopicCard = memo(function TopicCard({
  node,
  x,
  y,
  messages,
  isSelected,
  isPrimarySelected,
  isPathActive,
  isDimmed,
  isRunning,
  isDragging,
  hiddenCount,
  mapZoomMode,
  onMeasure,
  onMouseDown,
  onClick,
  onDoubleClick,
  onContextMenu,
  onOpenChat,
  onOpenEdit,
  onOpenDeep,
  onStartSuggest,
  onToggleCollapse,
  onToggleDisplay,
  onRequestDelete,
}: TopicCardProps) {
  const cardRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = cardRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const report = () => {
      const w = el.offsetWidth
      const h = el.offsetHeight
      if (w > 10 && h > 10) onMeasure(node.id, { w, h })
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [node.id, onMeasure])

  const isMaterial = node.role === 'material' || node.kind === 'root' || Boolean(node.sourceMaterialId)
  const isCompact = node.display === 'compact'
  const validRounds = messages.filter((m) => m.who === 'ai' && m.status !== 'failed' && m.text.trim()).length
  const hasError = messages.some((m) => m.status === 'failed')
  const preview = !isCompact ? getPreviewExcerpt(node, messages) : null

  const cls = [
    'ac-node',
    `ac-node-${node.kind}`,
    isMaterial ? 'is-material' : 'is-topic',
    isCompact ? 'is-compact' : 'is-summary',
    isSelected ? 'is-selected' : '',
    isPrimarySelected ? 'is-primary-selected' : '',
    isPathActive ? 'is-path-active' : '',
    isDimmed ? 'is-dimmed' : '',
    isRunning ? 'is-running' : '',
    isDragging ? 'is-dragging' : '',
    mapZoomMode ? 'is-map-zoom' : '',
  ].filter(Boolean).join(' ')

  return (
    <div
      ref={cardRef}
      className={cls}
      data-node-id={node.id}
      style={{ left: x, top: y }}
      tabIndex={0}
      role="group"
      aria-label={node.title || '未命名节点'}
      aria-selected={isSelected}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.key !== 'Enter') return
        event.preventDefault()
        onOpenChat(node.id)
      }}
      onMouseDown={(e) => onMouseDown(e, node)}
      onClick={(e) => onClick(e, node)}
      onDoubleClick={(e) => {
        e.stopPropagation()
        onDoubleClick(node)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextMenu(e, node)
      }}
    >
      {/* 悬浮操作条（悬停或选中时浮现于卡片上方，避免满屏常驻按钮噪音） */}
      {!mapZoomMode && (
        <div
          className="ac-node-toolbar"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button type="button" className="is-primary-action" title="进入对话 (Enter)" onClick={() => onOpenChat(node.id)}>
            <IconMessage size={13} />
            <span>对话</span>
          </button>
          <button type="button" title={node.kind === 'root' ? '手动建一级节点' : '新建深挖子节点'} onClick={() => onOpenDeep(node.id)}>
            <IconBranch size={13} />
            <span>{node.kind === 'root' ? '建节点' : '深挖'}</span>
          </button>
          <button type="button" title="编辑标题与标签" onClick={() => onOpenEdit(node.id)}>
            <IconEdit size={13} />
          </button>
          <button
            type="button"
            title={isCompact ? '展开摘要态' : '收起为紧凑态'}
            onClick={() => onToggleDisplay(node.id)}
          >
            <IconCompact size={13} />
          </button>
          {node.children.length > 0 && (
            <button
              type="button"
              title={node.collapsed ? '展开后代分支' : '折叠后代分支'}
              onClick={() => onToggleCollapse(node.id)}
            >
              {node.collapsed ? <IconUnfold size={13} /> : <IconFold size={13} />}
            </button>
          )}
          <button type="button" className="is-danger-action" title="删除节点及子树" onClick={() => onRequestDelete(node.id)}>
            <IconTrash size={13} />
          </button>
        </div>
      )}

      {/* 卡片头部 */}
      <div className="ac-node-head">
        <span className={`ac-node-label ac-node-label--${node.label?.color || 'forest'}`}>
          {node.label?.text || '标签'}
        </span>
        <span className={`ac-node-title${node.title ? '' : ' is-unnamed'}`}>
          {node.title || '（未命名）'}
        </span>
        {isRunning && <span className="ac-node-status-dot is-running" title="AI 正在思考/回答" />}
        {!isRunning && hasError && <span className="ac-node-status-dot is-error" title="最近一次回答异常，可点击重试" />}
      </div>

      {/* 摘要体（紧凑态或低缩放地图态隐藏） */}
      {!isCompact && !mapZoomMode && preview?.text && (
        <div className="ac-node-body">
          {preview.isExcerpt && <span className="ac-node-excerpt-tag">摘录</span>}
          {preview.text}
        </div>
      )}

      {/* 根节点无子节点时的 AI 建树引导 */}
      {!mapZoomMode && node.kind === 'root' && node.children.length === 0 && (
        <div className="ac-node-ai-cta" onMouseDown={(e) => e.stopPropagation()}>
          <button type="button" className="ac-node-ai-btn" onClick={(e) => { e.stopPropagation(); onStartSuggest(node.id) }}>
            <IconSparkles size={13} />
            <span>AI 辅助建立节点</span>
          </button>
        </div>
      )}

      {/* 极简元信息栏 */}
      {!mapZoomMode && (
        <div className="ac-node-meta">
          {isMaterial && <span className="ac-meta-pill">资料</span>}
          {node.focusText && <span className="ac-meta-pill is-focus" title={node.focusText}>划词追问</span>}
          {validRounds > 0 && <span className="ac-meta-stat">{validRounds} 轮对话</span>}
          <span className="ac-node-count">{node.children.length} 子</span>
        </div>
      )}

      {/* 折叠分支后的 +N 展开胶囊 */}
      {node.collapsed && hiddenCount > 0 && (
        <button
          type="button"
          className="ac-node-collapse-badge"
          title={`已折叠 ${hiddenCount} 个后代节点，点击展开`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onToggleCollapse(node.id)
          }}
        >
          +{hiddenCount}
        </button>
      )}
    </div>
  )
})
