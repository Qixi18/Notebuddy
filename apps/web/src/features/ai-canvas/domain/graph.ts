/**
 * 批次 02：AI 画布图拓扑纯函数模块（无 DOM / 无 React / 无网络依赖）。
 * 改编参考：thoughtdag/src/lib/graph.ts (MIT, Copyright (c) 2026 Xia Chen)
 * 适配说明：以 NB 的 CanvasNode.parent 为唯一层级依据，所有遍历带 visited 防环。
 */
import type { CanvasNode } from '../types'

export interface GraphIndex {
  roots: string[]
  childrenByParent: Map<string, string[]>
  depthById: Map<string, number>
}

export function buildGraphIndex(nodes: Record<string, CanvasNode>): GraphIndex {
  const childrenByParent = new Map<string, string[]>()
  const roots: string[] = []

  // 先按节点声明的 children 保留稳定兄弟次序，再补充仅在 parent 字段出现的子节点
  for (const n of Object.values(nodes)) {
    if (!n.parent || !nodes[n.parent]) {
      roots.push(n.id)
    }
  }
  roots.sort((a, b) => (nodes[a].y - nodes[b].y) || (nodes[a].x - nodes[b].x) || a.localeCompare(b))

  for (const n of Object.values(nodes)) {
    const ordered: string[] = []
    for (const cid of n.children || []) {
      const child = nodes[cid]
      if (child && child.parent === n.id && !ordered.includes(cid)) ordered.push(cid)
    }
    childrenByParent.set(n.id, ordered)
  }
  for (const n of Object.values(nodes)) {
    if (n.parent && nodes[n.parent]) {
      const list = childrenByParent.get(n.parent) ?? []
      if (!list.includes(n.id)) list.push(n.id)
      childrenByParent.set(n.parent, list)
    }
  }

  const depthById = new Map<string, number>()
  for (const id of Object.keys(nodes)) {
    let d = 0
    let cur = nodes[id]?.parent ?? null
    const visited = new Set<string>([id])
    while (cur && nodes[cur] && !visited.has(cur)) {
      visited.add(cur)
      d++
      cur = nodes[cur].parent
    }
    depthById.set(id, d)
  }

  return { roots, childrenByParent, depthById }
}

/** 返回从根到父节点的祖先链（不含自身，带 visited 防环） */
export function getAncestors(nodes: Record<string, CanvasNode>, id: string): CanvasNode[] {
  const out: CanvasNode[] = []
  const visited = new Set<string>([id])
  let cur = nodes[id]?.parent ?? null
  while (cur && nodes[cur] && !visited.has(cur)) {
    visited.add(cur)
    out.unshift(nodes[cur])
    cur = nodes[cur].parent
  }
  return out
}

/** 返回节点所有后代 ID（不含自身，带 visited 防环） */
export function getDescendantIds(nodes: Record<string, CanvasNode>, id: string): string[] {
  const index = buildGraphIndex(nodes)
  const out: string[] = []
  const visited = new Set<string>([id])
  const stack = [...(index.childrenByParent.get(id) ?? [])]
  while (stack.length) {
    const cur = stack.shift()!
    if (visited.has(cur) || !nodes[cur]) continue
    visited.add(cur)
    out.push(cur)
    const kids = index.childrenByParent.get(cur) ?? []
    for (const k of kids) stack.push(k)
  }
  return out
}

/** 返回含自身的整棵子树 ID 列表 */
export function getSubtreeIds(nodes: Record<string, CanvasNode>, id: string): string[] {
  if (!nodes[id]) return []
  return [id, ...getDescendantIds(nodes, id)]
}

/** 多选删除时消除重复子树：若某节点的祖先也在选集中，则剔除该节点 */
export function dedupeSubtreeRoots(nodes: Record<string, CanvasNode>, ids: string[]): string[] {
  const selected = new Set(ids.filter((id) => Boolean(nodes[id])))
  const result: string[] = []
  for (const id of selected) {
    const hasSelectedAncestor = getAncestors(nodes, id).some((a) => selected.has(a.id))
    if (!hasSelectedAncestor) result.push(id)
  }
  return result
}

/** 统一换父合法性校验：禁止自挂、禁止挂到自身后代下形成环 */
export function canReparent(nodes: Record<string, CanvasNode>, nodeId: string, newParentId: string | null): boolean {
  if (!nodes[nodeId]) return false
  if (newParentId === null) return true
  if (nodeId === newParentId) return false
  if (!nodes[newParentId]) return false
  const visited = new Set<string>([nodeId])
  let cur: string | null = newParentId
  while (cur && nodes[cur]) {
    if (visited.has(cur)) return false
    visited.add(cur)
    cur = nodes[cur].parent
  }
  return true
}

/** 计算当前可见节点 ID 集合（若任意祖先 collapsed=true，则后代隐藏） */
export function getVisibleNodeIds(nodes: Record<string, CanvasNode>): Set<string> {
  const visible = new Set<string>()
  for (const id of Object.keys(nodes)) {
    const hiddenByAncestor = getAncestors(nodes, id).some((a) => Boolean(a.collapsed))
    if (!hiddenByAncestor) visible.add(id)
  }
  return visible
}

/** 获取被折叠节点隐藏的后代总数 */
export function getHiddenDescendantCount(nodes: Record<string, CanvasNode>, id: string): number {
  const n = nodes[id]
  if (!n?.collapsed) return 0
  return getDescendantIds(nodes, id).length
}

/** 键盘方向键沿可见树导航（水平树：左=父，右=首子，上/下=同级兄弟） */
export function resolveArrowNav(
  nodes: Record<string, CanvasNode>,
  currentId: string | null,
  dir: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
  visibleIds?: Set<string>,
): string | null {
  const visible = visibleIds ?? getVisibleNodeIds(nodes)
  const index = buildGraphIndex(nodes)
  if (!currentId || !nodes[currentId] || !visible.has(currentId)) {
    return index.roots.find((id) => visible.has(id)) ?? null
  }
  const cur = nodes[currentId]
  if (dir === 'ArrowLeft') {
    if (cur.parent && visible.has(cur.parent)) return cur.parent
    return currentId
  }
  if (dir === 'ArrowRight') {
    const kids = (index.childrenByParent.get(currentId) ?? []).filter((id) => visible.has(id))
    return kids[0] ?? currentId
  }
  // ArrowUp / ArrowDown：在同父兄弟间切换（按 y 坐标与 ID 稳定排序）
  const siblings = (cur.parent ? (index.childrenByParent.get(cur.parent) ?? []) : index.roots)
    .filter((id) => visible.has(id))
    .slice()
    .sort((a, b) => (nodes[a].y - nodes[b].y) || a.localeCompare(b))
  const pos = siblings.indexOf(currentId)
  if (pos < 0) return currentId
  if (dir === 'ArrowUp') return siblings[Math.max(0, pos - 1)]
  return siblings[Math.min(siblings.length - 1, pos + 1)]
}
