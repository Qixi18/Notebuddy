/**
 * 批次 04：轻量可收起小地图（参考 tldraw MinimapManager 行为独立实现）。
 * 复用可见节点实测矩形，不渲染正文；支持点击平移与拖拽视口框导航。
 */
import { memo, useRef, type MouseEvent as ReactMouseEvent } from 'react'
import type { CanvasNode } from '../types'
import { DEFAULT_NODE_H, DEFAULT_NODE_W, type NodeSize } from '../domain/layout'
import { unionRects, type Rect, type ViewState } from '../domain/viewport'

interface MinimapProps {
  nodes: Record<string, CanvasNode>
  visibleIds: Set<string>
  sizes: Record<string, NodeSize>
  selectedIds: Set<string>
  view: ViewState
  stageSize: { w: number; h: number }
  onNavigate: (nextView: ViewState) => void
}

const MAP_W = 184
const MAP_H = 116
const PAD = 10

export const Minimap = memo(function Minimap({
  nodes,
  visibleIds,
  sizes,
  selectedIds,
  view,
  stageSize,
  onNavigate,
}: MinimapProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const draggingRef = useRef(false)

  const nodeRects: Array<{ id: string; rect: Rect; isRoot: boolean }> = []
  for (const n of Object.values(nodes)) {
    if (!visibleIds.has(n.id)) continue
    const s = sizes[n.id] ?? { w: DEFAULT_NODE_W, h: n.display === 'compact' ? 68 : DEFAULT_NODE_H }
    nodeRects.push({ id: n.id, rect: { x: n.x, y: n.y, w: s.w, h: s.h }, isRoot: n.kind === 'root' })
  }

  // 当前视口对应的世界矩形
  const vpRect: Rect = {
    x: -view.x / view.scale,
    y: -view.y / view.scale,
    w: Math.max(100, stageSize.w) / view.scale,
    h: Math.max(100, stageSize.h) / view.scale,
  }

  const worldBounds = unionRects([...nodeRects.map((x) => x.rect), vpRect]) ?? vpRect
  const innerW = MAP_W - PAD * 2
  const innerH = MAP_H - PAD * 2
  const mapScale = Math.min(innerW / Math.max(1, worldBounds.w), innerH / Math.max(1, worldBounds.h))
  const offsetX = PAD + (innerW - worldBounds.w * mapScale) / 2 - worldBounds.x * mapScale
  const offsetY = PAD + (innerH - worldBounds.h * mapScale) / 2 - worldBounds.y * mapScale

  const toMapX = (wx: number) => wx * mapScale + offsetX
  const toMapY = (wy: number) => wy * mapScale + offsetY

  const jumpToClientPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    const wx = (mx - offsetX) / mapScale
    const wy = (my - offsetY) / mapScale
    onNavigate({
      scale: view.scale,
      x: stageSize.w / 2 - wx * view.scale,
      y: stageSize.h / 2 - wy * view.scale,
    })
  }

  const onMouseDown = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    draggingRef.current = true
    jumpToClientPoint(e.clientX, e.clientY)
    const move = (ev: MouseEvent) => {
      if (draggingRef.current) jumpToClientPoint(ev.clientX, ev.clientY)
    }
    const up = () => {
      draggingRef.current = false
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
  }

  return (
    <div className="ac-minimap" title="点击或拖动小地图快速定位">
      <svg ref={svgRef} width={MAP_W} height={MAP_H} onMouseDown={onMouseDown}>
        {nodeRects.map((item) => (
          <rect
            key={item.id}
            x={toMapX(item.rect.x)}
            y={toMapY(item.rect.y)}
            width={Math.max(4, item.rect.w * mapScale)}
            height={Math.max(3, item.rect.h * mapScale)}
            rx={2}
            className={`ac-minimap-node${item.isRoot ? ' is-root' : ''}${selectedIds.has(item.id) ? ' is-selected' : ''}`}
          />
        ))}
        <rect
          x={toMapX(vpRect.x)}
          y={toMapY(vpRect.y)}
          width={Math.max(10, vpRect.w * mapScale)}
          height={Math.max(8, vpRect.h * mapScale)}
          rx={3}
          className="ac-minimap-viewport"
        />
      </svg>
    </div>
  )
})
