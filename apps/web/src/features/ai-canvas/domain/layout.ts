/**
 * 批次 04：新增节点避让与水平树分层自动布局（纯函数，无 DOM 依赖）。
 * 改编参考：thoughtdag/src/lib/layout.ts (MIT, Copyright (c) 2026 Xia Chen)
 * 适配说明：以 NB 的水平父子思维树为基础，使用实测矩形宽高防重叠，支持多根分区与折叠子树随根平移。
 */
import type { CanvasNode } from '../types'
import type { NodePositionPatch } from './commands'
import { buildGraphIndex, getDescendantIds, getVisibleNodeIds } from './graph'
import { rectsIntersect, type Rect } from './viewport'

export interface NodeSize {
  w: number
  h: number
}

export const DEFAULT_NODE_W = 248
export const DEFAULT_NODE_H = 128
export const LAYOUT_GAP_X = 88
export const LAYOUT_GAP_Y = 30
export const ROOT_GAP_Y = 72

function sizeOf(id: string, sizes: Record<string, NodeSize>, node?: CanvasNode): NodeSize {
  const measured = sizes[id]
  if (measured && measured.w > 20 && measured.h > 20) return measured
  return {
    w: DEFAULT_NODE_W,
    h: node?.display === 'compact' ? 68 : DEFAULT_NODE_H,
  }
}

/** 为新创建的单个子节点寻找父节点右侧不与已有可见节点重叠的最近槽位 */
export function findNonOverlappingSlot(
  nodes: Record<string, CanvasNode>,
  parentId: string,
  sizes: Record<string, NodeSize>,
): { x: number; y: number } {
  const parent = nodes[parentId]
  if (!parent) return { x: 80, y: 120 }
  const pSize = sizeOf(parentId, sizes, parent)
  const targetX = parent.x + pSize.w + LAYOUT_GAP_X
  const baseY = parent.y + parent.children.length * (DEFAULT_NODE_H + LAYOUT_GAP_Y) - 24

  const obstacles: Rect[] = Object.values(nodes).map((n) => {
    const s = sizeOf(n.id, sizes, n)
    return { x: n.x - 12, y: n.y - 12, w: s.w + 24, h: s.h + 24 }
  })

  for (let attempt = 0; attempt < 24; attempt++) {
    const offset = attempt === 0 ? 0 : (attempt % 2 === 1 ? Math.ceil(attempt / 2) : -Math.ceil(attempt / 2)) * 84
    const candY = baseY + offset
    const candRect: Rect = { x: targetX, y: candY, w: DEFAULT_NODE_W, h: DEFAULT_NODE_H }
    if (!obstacles.some((ob) => rectsIntersect(candRect, ob))) {
      return { x: Math.round(targetX), y: Math.round(candY) }
    }
  }
  return { x: Math.round(targetX), y: Math.round(baseY + 120) }
}

/**
 * 计算整张画布的水平分层树自动布局：
 * - 仅对可见节点执行子树高度计算与列宽分配，父节点纵向居中对齐首末可见子节点；
 * - 折叠的隐藏后代跟随其折叠祖先保持原相对偏移平移，展开时不丢结构；
 * - 相同输入反复执行完全确定性（幂等）。
 */
export function computeAutoLayout(
  nodes: Record<string, CanvasNode>,
  sizes: Record<string, NodeSize>,
  startX = 80,
  startY = 96,
): NodePositionPatch[] {
  const index = buildGraphIndex(nodes)
  const visible = getVisibleNodeIds(nodes)
  if (!index.roots.length) return []

  const subtreeHeight = new Map<string, number>()

  const calcHeight = (id: string, visited: Set<string>): number => {
    if (visited.has(id)) return sizeOf(id, sizes, nodes[id]).h
    visited.add(id)
    const ownH = sizeOf(id, sizes, nodes[id]).h
    const kids = (index.childrenByParent.get(id) ?? []).filter((cid) => visible.has(cid))
    if (!kids.length) {
      subtreeHeight.set(id, ownH)
      return ownH
    }
    let totalKidsH = 0
    kids.forEach((cid, i) => {
      if (i > 0) totalKidsH += LAYOUT_GAP_Y
      totalKidsH += calcHeight(cid, visited)
    })
    const h = Math.max(ownH, totalKidsH)
    subtreeHeight.set(id, h)
    return h
  }

  for (const r of index.roots) {
    if (visible.has(r)) calcHeight(r, new Set())
  }

  const nextPos = new Map<string, { x: number; y: number }>()

  const placeSubtree = (id: string, colX: number, topY: number, visited: Set<string>): void => {
    if (visited.has(id)) return
    visited.add(id)
    const ownSize = sizeOf(id, sizes, nodes[id])
    const blockH = subtreeHeight.get(id) ?? ownSize.h
    const kids = (index.childrenByParent.get(id) ?? []).filter((cid) => visible.has(cid))

    if (!kids.length) {
      nextPos.set(id, { x: Math.round(colX), y: Math.round(topY + (blockH - ownSize.h) / 2) })
      return
    }

    const totalKidsH = kids.reduce((acc, cid, i) => acc + (subtreeHeight.get(cid) ?? DEFAULT_NODE_H) + (i > 0 ? LAYOUT_GAP_Y : 0), 0)
    let cursorY = topY + Math.max(0, (blockH - totalKidsH) / 2)
    const childColX = colX + ownSize.w + LAYOUT_GAP_X

    const childCenters: number[] = []
    for (const cid of kids) {
      const ch = subtreeHeight.get(cid) ?? DEFAULT_NODE_H
      placeSubtree(cid, childColX, cursorY, visited)
      const cPos = nextPos.get(cid)!
      const cSize = sizeOf(cid, sizes, nodes[cid])
      childCenters.push(cPos.y + cSize.h / 2)
      cursorY += ch + LAYOUT_GAP_Y
    }

    const midY = (childCenters[0] + childCenters[childCenters.length - 1]) / 2
    nextPos.set(id, { x: Math.round(colX), y: Math.round(midY - ownSize.h / 2) })
  }

  let rootCursorY = startY
  for (const r of index.roots) {
    if (!visible.has(r)) continue
    const h = subtreeHeight.get(r) ?? DEFAULT_NODE_H
    placeSubtree(r, startX, rootCursorY, new Set())
    rootCursorY += h + ROOT_GAP_Y
  }

  // 折叠子树隐藏的后代跟随其最近可见祖先平移
  for (const n of Object.values(nodes)) {
    if (n.collapsed && visible.has(n.id)) {
      const moved = nextPos.get(n.id)
      if (!moved) continue
      const dx = moved.x - n.x
      const dy = moved.y - n.y
      if (dx === 0 && dy === 0) continue
      for (const did of getDescendantIds(nodes, n.id)) {
        if (!visible.has(did) && nodes[did]) {
          nextPos.set(did, { x: Math.round(nodes[did].x + dx), y: Math.round(nodes[did].y + dy) })
        }
      }
    }
  }

  const patches: NodePositionPatch[] = []
  for (const [id, pos] of nextPos.entries()) {
    const cur = nodes[id]
    if (cur && (Math.abs(cur.x - pos.x) >= 0.5 || Math.abs(cur.y - pos.y) >= 0.5)) {
      patches.push({ id, x: pos.x, y: pos.y })
    }
  }
  return patches
}
