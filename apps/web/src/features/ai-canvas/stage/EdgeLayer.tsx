/**
 * 批次 03 + 04：基于实测矩形锚点的 SVG 贝塞尔连线层 + 磁吸对齐辅助线。
 * 支持焦点路径高亮、无关连线柔和退隐、端口圆点锚点。
 */
import { memo } from 'react'
import type { CanvasNode } from '../types'
import { DEFAULT_NODE_H, DEFAULT_NODE_W, type NodeSize } from '../domain/layout'
import type { SnapGuide } from '../domain/snap'
import type { ViewState } from '../domain/viewport'

interface EdgeLayerProps {
  nodes: Record<string, CanvasNode>
  visibleIds: Set<string>
  sizes: Record<string, NodeSize>
  dragOffsets: Record<string, { x: number; y: number }> | null
  view: ViewState
  activePathIds: Set<string>
  hasFocusSelection: boolean
  snapGuides: SnapGuide[]
}

export const EdgeLayer = memo(function EdgeLayer({
  nodes,
  visibleIds,
  sizes,
  dragOffsets,
  view,
  activePathIds,
  hasFocusSelection,
  snapGuides,
}: EdgeLayerProps) {
  const posOf = (n: CanvasNode) => dragOffsets?.[n.id] ?? { x: n.x, y: n.y }
  const sizeOf = (n: CanvasNode) => {
    const s = sizes[n.id]
    if (s && s.w > 10 && s.h > 10) return s
    return { w: DEFAULT_NODE_W, h: n.display === 'compact' ? 68 : DEFAULT_NODE_H }
  }

  const edges: Array<{
    id: string
    d: string
    x1: number
    y1: number
    x2: number
    y2: number
    isActive: boolean
    isDimmed: boolean
  }> = []

  for (const n of Object.values(nodes)) {
    if (!visibleIds.has(n.id) || !n.parent || !visibleIds.has(n.parent)) continue
    const p = nodes[n.parent]
    if (!p) continue

    const pp = posOf(p)
    const np = posOf(n)
    const ps = sizeOf(p)
    const ns = sizeOf(n)

    const x1 = (pp.x + ps.w) * view.scale + view.x
    const y1 = (pp.y + ps.h * 0.5) * view.scale + view.y
    const x2 = np.x * view.scale + view.x
    const y2 = (np.y + ns.h * 0.5) * view.scale + view.y

    const dx = Math.max(40 * view.scale, Math.abs(x2 - x1) * 0.48)
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
    const isActive = activePathIds.has(n.id) && activePathIds.has(p.id)
    const isDimmed = hasFocusSelection && !isActive
    edges.push({ id: `${p.id}->${n.id}`, d, x1, y1, x2, y2, isActive, isDimmed })
  }

  return (
    <svg className="ac-edges" aria-hidden="true">
      {edges.map((e) => (
        <g key={e.id} className={`ac-edge-group${e.isActive ? ' is-active' : ''}${e.isDimmed ? ' is-dimmed' : ''}`}>
          <path d={e.d} className={e.isActive ? 'is-active' : ''} />
          <circle cx={e.x1} cy={e.y1} r={e.isActive ? 3.5 : 2.5} className="ac-edge-port" />
          <circle cx={e.x2} cy={e.y2} r={e.isActive ? 3.5 : 2.5} className="ac-edge-port" />
        </g>
      ))}
      {/* 拖拽磁吸对齐辅助线 */}
      {snapGuides.map((g, i) => {
        if (g.axis === 'x') {
          const sx = g.pos * view.scale + view.x
          const sy1 = g.start * view.scale + view.y
          const sy2 = g.end * view.scale + view.y
          return <line key={`gx-${i}`} x1={sx} y1={sy1} x2={sx} y2={sy2} className="ac-snap-guide" />
        }
        const sy = g.pos * view.scale + view.y
        const sx1 = g.start * view.scale + view.x
        const sx2 = g.end * view.scale + view.x
        return <line key={`gy-${i}`} x1={sx1} y1={sy} x2={sx2} y2={sy} className="ac-snap-guide" />
      })}
    </svg>
  )
})
