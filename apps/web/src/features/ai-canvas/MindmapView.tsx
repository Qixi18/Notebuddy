import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Mindmap, MindmapNode, MindmapEdge } from '../../api/aiCanvas'

const TYPE_COLORS: Record<string, string> = {
  '先修': '#a87828', '包含': '#284b39', '相关': '#6b7f9e', '应用': '#966345', '对比': '#a95d4c',
}
const NODE_COLORS = ['forest', 'sage', 'amber', 'clay', 'blue', 'purple']

/**
 * 分层布局 + 重心法（barycenter）层内排序，尽量消除连线交叉。
 * 步骤：1) 按有向边分层 2) 反复按相邻层邻居的重心重排每层
 * 3) 用相邻层位置微调 x 4) 落点。AI 给的顺序不影响结果。
 */
function layout(graph: Mindmap, w: number, h: number): Record<string, { x: number; y: number }> {
  const nodes = graph.nodes
  const ids = new Set(nodes.map((n) => n.id))
  const directed = graph.edges.filter((e) =>
    ['先修', '包含', '应用'].includes(e.type) && ids.has(e.source) && ids.has(e.target) && e.source !== e.target,
  )
  // 所有边都参与"拉近"（相关/对比也尽量靠近）
  const neighbors: Record<string, string[]> = {}
  graph.edges.forEach((e) => {
    if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) return
    ;(neighbors[e.source] ||= []).push(e.target)
    ;(neighbors[e.target] ||= []).push(e.source)
  })

  // 1) 迭代松弛分层
  const level: Record<string, number> = {}
  nodes.forEach((n) => { level[n.id] = 0 })
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false
    for (const e of directed) {
      if (level[e.target] < level[e.source] + 1) { level[e.target] = level[e.source] + 1; changed = true }
    }
    if (!changed) break
  }
  const maxLv = Math.min(Math.max(...Object.values(level), 0), 3)
  const groups: Record<number, string[]> = {}
  nodes.forEach((n) => { (groups[Math.min(level[n.id], maxLv)] ||= []).push(n.id) })
  const levels = Object.keys(groups).map(Number).sort((a, b) => a - b)

  // 连续索引初始位置（重心法用相对顺序，不依赖像素坐标）
  const order: Record<string, number> = {}
  levels.forEach((lv) => groups[lv].forEach((id, i) => { order[id] = i }))

  // 2) 重心法：多次迭代，每层按"相邻层邻居的平均索引"重排（先自上而下再自下而上）
  const barycenter = (id: string, fromLevel: number, sameLevel: number) => {
    const cross = (neighbors[id] || []).filter((x) => level[x] === fromLevel)
    const same = (neighbors[id] || []).filter((x) => level[x] === sameLevel && x !== id)
    if (!cross.length && !same.length) return order[id]
    // 跨层邻居权重更高（决定主链方向），同层邻居次之（让相关/对比节点靠拢）
    const crossVal = cross.length ? cross.reduce((s, x) => s + order[x], 0) / cross.length : null
    const sameVal = same.length ? same.reduce((s, x) => s + order[x], 0) / same.length : null
    if (crossVal === null) return sameVal!
    if (sameVal === null) return crossVal
    return crossVal * 0.75 + sameVal * 0.25
  }
  for (let iter = 0; iter < 12; iter++) {
    const down = iter % 2 === 0
    const seq = down ? levels : [...levels].reverse()
    seq.forEach((lv, idx) => {
      const prev = seq[idx + (down ? -1 : 1)]
      if (prev === undefined) return
      const sorted = [...groups[lv]].sort((a, b) => {
        const ca = barycenter(a, prev, lv), cb = barycenter(b, prev, lv)
        return ca - cb || a.localeCompare(b)
      })
      groups[lv] = sorted
      sorted.forEach((id, i) => { order[id] = i })
    })
  }

  // 3) 落点：同层水平均分
  const out: Record<string, { x: number; y: number }> = {}
  const rowH = (h - 90) / Math.max(levels.length - 1, 1)
  levels.forEach((lv, row) => {
    const rowIds = groups[lv]
    const y = 60 + row * rowH
    const gap = w / (rowIds.length + 1)
    rowIds.forEach((id, i) => { out[id] = { x: gap * (i + 1), y } })
  })
  return out
}

export function MindmapView({ graph }: { graph: Mindmap }) {
  const W = 720, H = 440
  const basePos = useMemo(() => layout(graph, W, H), [graph])
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({})
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const pos = { ...basePos, ...override }
  const [selected, setSelected] = useState<MindmapNode | null>(null)
  // 拖动状态（client 坐标差值即为 stage 内位移，无需换算）
  const dragRef = useRef<{ id: string; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null)

  // 选中节点对应的边（高亮）
  const related = selected ? graph.edges.filter((e) => e.source === selected.id || e.target === selected.id) : []

  /** 开始拖节点：记录起点与原始位置 */
  const onNodePointerDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const p = pos[id]
    if (!p) return
    dragRef.current = { id, startX: e.clientX, startY: e.clientY, originX: p.x, originY: p.y, moved: false }
  }
  /** 全局拖动：移动超阈值才视为拖动，否则保留点击选中 */
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d) return
      const dx = e.clientX - d.startX, dy = e.clientY - d.startY
      if (!d.moved && Math.hypot(dx, dy) < 4) return
      if (!d.moved) setDraggingId(d.id)
      d.moved = true
      const nx = Math.max(46, Math.min(W - 46, d.originX + dx))
      const ny = Math.max(22, Math.min(H - 22, d.originY + dy))
      setOverride((prev) => ({ ...prev, [d.id]: { x: nx, y: ny } }))
    }
    const up = () => {
      const d = dragRef.current
      dragRef.current = null
      setDraggingId(null)
      // 未移动则视为点击：选中该节点
      if (d && !d.moved) {
        const node = graph.nodes.find((n) => n.id === d.id)
        if (node) setSelected(node)
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [graph.nodes])

  return (
    <div className="ac-mindmap">
      <div className="ac-mindmap-stage" style={{ width: W, height: H }}>
        <svg className="ac-mindmap-edges" width={W} height={H}>
          {graph.edges.map((e, i) => {
            const a = pos[e.source], b = pos[e.target]
            if (!a || !b) return null
            const active = selected && (e.source === selected.id || e.target === selected.id)
            const color = TYPE_COLORS[e.type] || '#888'
            // 竖直贝塞尔：从 a 下缘到 b 上缘，控制点在两端中间高度
            const ay = a.y + 18, by = b.y - 18
            const cy = (ay + by) / 2
            const d = `M ${a.x} ${ay} C ${a.x} ${cy}, ${b.x} ${cy}, ${b.x} ${by}`
            // 曲线中点（t=0.5）用于放标签
            const mx = (a.x + b.x) / 2, my = (ay + by) / 2
            return (
              <g key={i} className={active ? 'is-active' : ''}>
                <path d={d} fill="none" stroke={color} strokeWidth={active ? 2.4 : 1.4}
                  strokeDasharray={e.type === '先修' ? '6 4' : undefined} opacity={active ? 1 : 0.6} />
                <rect x={mx - 18} y={my - 9} width={36} height={18} rx={9}
                  fill="var(--nb-white)" stroke={color} strokeWidth={0.8} />
                <text x={mx} y={my + 4} textAnchor="middle" fontSize={9.5} fill={color}>{e.type}</text>
              </g>
            )
          })}
        </svg>
        {graph.nodes.map((node, i) => {
          const p = pos[node.id]
          if (!p) return null
          const color = NODE_COLORS[i % NODE_COLORS.length]
          return (
            <button key={node.id} type="button"
              className={`ac-mindmap-node ac-node-label--${color}${selected?.id === node.id ? ' is-selected' : ''}${draggingId === node.id ? ' is-dragging' : ''}`}
              style={{ left: p.x, top: p.y }}
              onPointerDown={(e) => onNodePointerDown(e, node.id)}>
              <span className="ac-mindmap-node-label">{node.label || '概念'}</span>
              <span className="ac-mindmap-node-title">{node.title}</span>
            </button>
          )
        })}
      </div>
      <div className="ac-mindmap-detail">
        {selected ? (
          <>
            <div className="ac-mindmap-detail-head">
              <span className={`ac-node-label ac-node-label--${NODE_COLORS[graph.nodes.indexOf(selected) % NODE_COLORS.length]}`}>{selected.label || '概念'}</span>
              <b>{selected.title}</b>
            </div>
            <p className="ac-mindmap-explain">{selected.explanation || '（AI 未给出解释）'}</p>
            {related.length > 0 && (
              <div className="ac-mindmap-rels">
                {related.map((e, i) => {
                  const other = graph.nodes.find((x) => x.id === (e.source === selected.id ? e.target : e.source))
                  return <div key={i}><span style={{ color: TYPE_COLORS[e.type] }}>[{e.type}]</span> {other?.title} · {e.reason}</div>
                })}
              </div>
            )}
          </>
        ) : (
          <p className="ac-hint-muted">点击图中任意节点，查看 AI 基于资料与对话生成的解释；连线标注了节点间的关系（先修用虚线）。</p>
        )}
      </div>
      {graph.overview && (
        <div className="ac-mindmap-overview">
          <b>导图总览</b>
          <p>{graph.overview}</p>
        </div>
      )}
    </div>
  )
}
