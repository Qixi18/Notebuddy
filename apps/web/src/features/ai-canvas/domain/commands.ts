/**
 * 批次 02：画布操作命令与差量事务（纯函数）。
 * 所有可撤销的画布结构/位置/显示变更均通过 applyCommand 生成新状态与逆命令。
 */
import type { Canvas, CanvasNode, CanvasNodeDisplay, ChatMessage, NodeLabel } from '../types'
import { canReparent, dedupeSubtreeRoots, getSubtreeIds } from './graph'

export interface NodePositionPatch {
  id: string
  x: number
  y: number
}

export interface RemovedSubtreeRecord {
  rootId: string
  parentId: string | null
  childIndex: number
  nodes: Record<string, CanvasNode>
  chats: Record<string, ChatMessage[]>
}

export type CanvasCommand =
  | { type: 'MoveNodes'; patches: NodePositionPatch[] }
  | { type: 'RenameCanvas'; title: string }
  | { type: 'EditNode'; id: string; title: string; label: NodeLabel; summary?: string }
  | { type: 'SetDisplay'; ids: string[]; display: CanvasNodeDisplay }
  | { type: 'SetCollapsed'; id: string; collapsed: boolean }
  | { type: 'Reparent'; id: string; newParentId: string | null }
  | {
      type: 'AddNodes'
      nodes: CanvasNode[]
      chats?: Record<string, ChatMessage[]>
      parentAttachments?: Array<{ parentId: string; childId: string; index?: number }>
    }
  | { type: 'RemoveSubtrees'; rootIds: string[] }
  | { type: 'RestoreSubtrees'; records: RemovedSubtreeRecord[] }

export interface ApplyCommandResult {
  next: Canvas
  inverse: CanvasCommand | null
  changed: boolean
  affectedIds: string[]
}

function cloneNode(n: CanvasNode): CanvasNode {
  return { ...n, label: { ...n.label }, children: [...n.children] }
}

export function applyCommand(canvas: Canvas, cmd: CanvasCommand): ApplyCommandResult {
  if (canvas.readOnlyReason) {
    return { next: canvas, inverse: null, changed: false, affectedIds: [] }
  }

  switch (cmd.type) {
    case 'MoveNodes': {
      const prevPatches: NodePositionPatch[] = []
      const nextNodes = { ...canvas.nodes }
      const affectedIds: string[] = []
      for (const p of cmd.patches) {
        const cur = canvas.nodes[p.id]
        if (!cur) continue
        if (Math.abs(cur.x - p.x) < 0.01 && Math.abs(cur.y - p.y) < 0.01) continue
        prevPatches.push({ id: p.id, x: cur.x, y: cur.y })
        nextNodes[p.id] = { ...cur, x: p.x, y: p.y }
        affectedIds.push(p.id)
      }
      if (!affectedIds.length) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      return {
        next: { ...canvas, nodes: nextNodes, updatedAt: Date.now() },
        inverse: { type: 'MoveNodes', patches: prevPatches },
        changed: true,
        affectedIds,
      }
    }

    case 'RenameCanvas': {
      const title = cmd.title.trim() || '未命名画布'
      if (title === canvas.title) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      return {
        next: { ...canvas, title, updatedAt: Date.now() },
        inverse: { type: 'RenameCanvas', title: canvas.title },
        changed: true,
        affectedIds: [],
      }
    }

    case 'EditNode': {
      const cur = canvas.nodes[cmd.id]
      if (!cur) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      const nextTitle = cmd.title.trim()
      const nextSummary = cmd.summary !== undefined ? cmd.summary : cur.summary
      if (
        cur.title === nextTitle &&
        cur.label.text === cmd.label.text &&
        cur.label.color === cmd.label.color &&
        cur.summary === nextSummary
      ) {
        return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      }
      const nextNodes = {
        ...canvas.nodes,
        [cmd.id]: { ...cur, title: nextTitle, label: { ...cmd.label }, summary: nextSummary },
      }
      return {
        next: { ...canvas, nodes: nextNodes, updatedAt: Date.now() },
        inverse: { type: 'EditNode', id: cmd.id, title: cur.title, label: { ...cur.label }, summary: cur.summary },
        changed: true,
        affectedIds: [cmd.id],
      }
    }

    case 'SetDisplay': {
      const nextNodes = { ...canvas.nodes }
      const prevMap: Array<{ id: string; display: CanvasNodeDisplay }> = []
      const affectedIds: string[] = []
      for (const id of cmd.ids) {
        const cur = canvas.nodes[id]
        if (!cur) continue
        const curDisplay: CanvasNodeDisplay = cur.display ?? 'summary'
        if (curDisplay === cmd.display) continue
        prevMap.push({ id, display: curDisplay })
        nextNodes[id] = { ...cur, display: cmd.display }
        affectedIds.push(id)
      }
      if (!affectedIds.length) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      // 若原状态全一致，直接用单条 SetDisplay 逆命令；否则回滚成各自原值（简化：按首个原值或拆成多条时优先常见批量切换场景）
      const allSamePrev = prevMap.every((x) => x.display === prevMap[0].display)
      const inverse: CanvasCommand = allSamePrev
        ? { type: 'SetDisplay', ids: prevMap.map((x) => x.id), display: prevMap[0].display }
        : { type: 'SetDisplay', ids: prevMap.map((x) => x.id), display: cmd.display === 'compact' ? 'summary' : 'compact' }
      return {
        next: { ...canvas, nodes: nextNodes, updatedAt: Date.now() },
        inverse,
        changed: true,
        affectedIds,
      }
    }

    case 'SetCollapsed': {
      const cur = canvas.nodes[cmd.id]
      if (!cur) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      const prevCollapsed = Boolean(cur.collapsed)
      if (prevCollapsed === cmd.collapsed) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      const nextNodes = { ...canvas.nodes, [cmd.id]: { ...cur, collapsed: cmd.collapsed || undefined } }
      return {
        next: { ...canvas, nodes: nextNodes, updatedAt: Date.now() },
        inverse: { type: 'SetCollapsed', id: cmd.id, collapsed: prevCollapsed },
        changed: true,
        affectedIds: [cmd.id],
      }
    }

    case 'Reparent': {
      const cur = canvas.nodes[cmd.id]
      if (!cur || cur.parent === cmd.newParentId) {
        return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      }
      if (!canReparent(canvas.nodes, cmd.id, cmd.newParentId)) {
        return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      }
      const oldParentId = cur.parent
      const nextNodes = { ...canvas.nodes }
      if (oldParentId && nextNodes[oldParentId]) {
        const oldP = cloneNode(nextNodes[oldParentId])
        oldP.children = oldP.children.filter((x) => x !== cmd.id)
        nextNodes[oldParentId] = oldP
      }
      if (cmd.newParentId && nextNodes[cmd.newParentId]) {
        const newP = cloneNode(nextNodes[cmd.newParentId])
        if (!newP.children.includes(cmd.id)) newP.children.push(cmd.id)
        nextNodes[cmd.newParentId] = newP
      }
      const updated = cloneNode(cur)
      updated.parent = cmd.newParentId
      updated.aiSuggestParent = null
      nextNodes[cmd.id] = updated
      return {
        next: { ...canvas, nodes: nextNodes, updatedAt: Date.now() },
        inverse: { type: 'Reparent', id: cmd.id, newParentId: oldParentId },
        changed: true,
        affectedIds: [cmd.id, ...(oldParentId ? [oldParentId] : []), ...(cmd.newParentId ? [cmd.newParentId] : [])],
      }
    }

    case 'AddNodes': {
      if (!cmd.nodes.length) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      const nextNodes = { ...canvas.nodes }
      const nextChats = { ...canvas.chats }
      const addedIds: string[] = []

      for (const n of cmd.nodes) {
        nextNodes[n.id] = cloneNode(n)
        addedIds.push(n.id)
        if (cmd.chats?.[n.id]) {
          nextChats[n.id] = cmd.chats[n.id].map((m) => ({ ...m }))
        } else if (!nextChats[n.id]) {
          nextChats[n.id] = []
        }
      }
      if (cmd.parentAttachments?.length) {
        for (const att of cmd.parentAttachments) {
          const p = nextNodes[att.parentId]
          if (!p) continue
          const clonedP = cloneNode(p)
          if (!clonedP.children.includes(att.childId)) {
            if (typeof att.index === 'number' && att.index >= 0 && att.index <= clonedP.children.length) {
              clonedP.children.splice(att.index, 0, att.childId)
            } else {
              clonedP.children.push(att.childId)
            }
          }
          nextNodes[att.parentId] = clonedP
        }
      } else {
        for (const n of cmd.nodes) {
          if (n.parent && nextNodes[n.parent]) {
            const p = cloneNode(nextNodes[n.parent])
            if (!p.children.includes(n.id)) p.children.push(n.id)
            nextNodes[n.parent] = p
          }
        }
      }

      // 找出新增节点中的顶层根（供撤销时按 RemoveSubtrees 一次摘除）
      const addedSet = new Set(addedIds)
      const topRoots = addedIds.filter((id) => {
        const p = nextNodes[id].parent
        return !p || !addedSet.has(p)
      })

      return {
        next: { ...canvas, nodes: nextNodes, chats: nextChats, updatedAt: Date.now() },
        inverse: { type: 'RemoveSubtrees', rootIds: topRoots },
        changed: true,
        affectedIds: addedIds,
      }
    }

    case 'RemoveSubtrees': {
      const roots = dedupeSubtreeRoots(canvas.nodes, cmd.rootIds)
      if (!roots.length) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      const nextNodes = { ...canvas.nodes }
      const nextChats = { ...canvas.chats }
      const records: RemovedSubtreeRecord[] = []
      const affectedIds: string[] = []

      for (const rootId of roots) {
        const rootNode = nextNodes[rootId]
        if (!rootNode) continue
        const subIds = getSubtreeIds(nextNodes, rootId)
        const parentId = rootNode.parent
        let childIndex = -1
        if (parentId && nextNodes[parentId]) {
          const p = cloneNode(nextNodes[parentId])
          childIndex = p.children.indexOf(rootId)
          p.children = p.children.filter((x) => x !== rootId)
          nextNodes[parentId] = p
        }
        const savedNodes: Record<string, CanvasNode> = {}
        const savedChats: Record<string, ChatMessage[]> = {}
        for (const sid of subIds) {
          if (nextNodes[sid]) {
            savedNodes[sid] = cloneNode(nextNodes[sid])
            delete nextNodes[sid]
            affectedIds.push(sid)
          }
          if (nextChats[sid]) {
            savedChats[sid] = nextChats[sid].map((m) => ({ ...m }))
            delete nextChats[sid]
          }
        }
        records.push({ rootId, parentId, childIndex, nodes: savedNodes, chats: savedChats })
      }

      if (!records.length) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      return {
        next: { ...canvas, nodes: nextNodes, chats: nextChats, updatedAt: Date.now() },
        inverse: { type: 'RestoreSubtrees', records },
        changed: true,
        affectedIds,
      }
    }

    case 'RestoreSubtrees': {
      if (!cmd.records.length) return { next: canvas, inverse: null, changed: false, affectedIds: [] }
      const nextNodes = { ...canvas.nodes }
      const nextChats = { ...canvas.chats }
      const affectedIds: string[] = []
      const restoredRoots: string[] = []

      for (const rec of cmd.records) {
        restoredRoots.push(rec.rootId)
        for (const [nid, node] of Object.entries(rec.nodes)) {
          nextNodes[nid] = cloneNode(node)
          affectedIds.push(nid)
        }
        for (const [nid, msgs] of Object.entries(rec.chats)) {
          nextChats[nid] = msgs.map((m) => ({ ...m }))
        }
        if (rec.parentId && nextNodes[rec.parentId]) {
          const p = cloneNode(nextNodes[rec.parentId])
          if (!p.children.includes(rec.rootId)) {
            if (rec.childIndex >= 0 && rec.childIndex <= p.children.length) {
              p.children.splice(rec.childIndex, 0, rec.rootId)
            } else {
              p.children.push(rec.rootId)
            }
          }
          nextNodes[rec.parentId] = p
        }
      }

      return {
        next: { ...canvas, nodes: nextNodes, chats: nextChats, updatedAt: Date.now() },
        inverse: { type: 'RemoveSubtrees', rootIds: restoredRoots },
        changed: true,
        affectedIds,
      }
    }
  }
}
