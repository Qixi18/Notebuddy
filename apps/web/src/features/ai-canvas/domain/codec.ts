/**
 * 批次 01：统一画布编解码与数据校验（纯函数模块，不依赖 DOM / localStorage / 网络）。
 * 保证 localStorage、POST、PUT、GET 使用同一份编解码逻辑，避免字段丢失与瞬态污染。
 */
import { defaultLabel } from '../types'
import type { Canvas, CanvasNode, CanvasNodeRole, ChatMessage } from '../types'

export const CURRENT_SCHEMA_VERSION = 2

export interface CanvasValidationResult {
  orphanIds: string[]
  cycleIds: string[]
  duplicateChildParents: string[]
  invalidCoordIds: string[]
}

export interface RemoteEnvelope {
  id?: string
  title?: string
  revision?: number
  updatedAt?: string | number
}

function finiteNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function safeView(raw: unknown): { x: number; y: number; scale: number } {
  if (!raw || typeof raw !== 'object') return { x: 0, y: 0, scale: 1 }
  const v = raw as Record<string, unknown>
  const scale = finiteNumber(v.scale, 1)
  return {
    x: finiteNumber(v.x, 0),
    y: finiteNumber(v.y, 0),
    scale: Math.min(2.5, Math.max(0.15, scale)),
  }
}

function inferRole(node: Partial<CanvasNode>): CanvasNodeRole {
  if (node.role === 'topic' || node.role === 'material' || node.role === 'note' || node.role === 'synthesis') {
    return node.role
  }
  if (node.sourceMaterialId) return 'material'
  return 'topic'
}

/** 校验画布拓扑与坐标异常（不修改原对象，带 visited 防止环路死循环） */
export function validateCanvas(canvas: Canvas): CanvasValidationResult {
  const orphanIds: string[] = []
  const cycleIds: string[] = []
  const duplicateChildParents: string[] = []
  const invalidCoordIds: string[] = []

  const nodes = canvas.nodes || {}
  for (const [id, n] of Object.entries(nodes)) {
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) invalidCoordIds.push(id)
    if (n.parent && !nodes[n.parent]) orphanIds.push(id)
    if (Array.isArray(n.children)) {
      const seen = new Set<string>()
      for (const cid of n.children) {
        if (seen.has(cid)) {
          duplicateChildParents.push(id)
          break
        }
        seen.add(cid)
      }
    }
    // 环检测
    const visited = new Set<string>([id])
    let cur = n.parent
    while (cur && nodes[cur]) {
      if (visited.has(cur)) {
        cycleIds.push(id)
        break
      }
      visited.add(cur)
      cur = nodes[cur].parent
    }
  }
  return { orphanIds, cycleIds, duplicateChildParents, invalidCoordIds }
}

/** 解码画布：兼容 v1/v2、处理未来版本只读保护、补齐稳定消息 ID、修复孤儿/环/坐标异常、收敛瞬态 streaming */
export function decodeCanvas(raw: Record<string, unknown>, envelope?: RemoteEnvelope): Canvas {
  const id = String(envelope?.id ?? raw.id ?? 'local-unknown')
  const title = String(envelope?.title ?? raw.title ?? '未命名画布')
  const schemaVersionRaw = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1
  const isFuture = schemaVersionRaw > CURRENT_SCHEMA_VERSION

  const rawNodes = (raw.nodes && typeof raw.nodes === 'object' ? raw.nodes : {}) as Record<string, Partial<CanvasNode>>
  const nodes: Record<string, CanvasNode> = {}
  let fallbackIndex = 0

  for (const [key, item] of Object.entries(rawNodes)) {
    if (!item || typeof item !== 'object') continue
    const nodeId = typeof item.id === 'string' && item.id ? item.id : key
    const kind = item.kind === 'root' || item.kind === 'concept' || item.kind === 'deep' ? item.kind : 'concept'
    const parentRaw = typeof item.parent === 'string' && item.parent ? item.parent : null
    const x = Number.isFinite(item.x) ? (item.x as number) : 80 + (fallbackIndex % 4) * 280
    const y = Number.isFinite(item.y) ? (item.y as number) : 80 + Math.floor(fallbackIndex / 4) * 180
    if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) fallbackIndex++

    nodes[nodeId] = {
      id: nodeId,
      parent: parentRaw,
      kind,
      role: inferRole(item),
      display: item.display === 'compact' || item.display === 'summary' ? item.display : undefined,
      collapsed: Boolean(item.collapsed) || undefined,
      title: typeof item.title === 'string' ? item.title : '',
      label: item.label && typeof item.label.text === 'string'
        ? { text: item.label.text, color: item.label.color || 'forest' }
        : defaultLabel(parentRaw ? 1 : 0, kind),
      summary: typeof item.summary === 'string' ? item.summary : '',
      noteText: typeof item.noteText === 'string' ? item.noteText : undefined,
      memory: typeof item.memory === 'string' ? item.memory : undefined,
      memoryUpTo: typeof item.memoryUpTo === 'number' && item.memoryUpTo >= 0 ? Math.floor(item.memoryUpTo) : undefined,
      sourceMaterialId: typeof item.sourceMaterialId === 'string' ? item.sourceMaterialId : undefined,
      focusText: typeof item.focusText === 'string' ? item.focusText : undefined,
      x,
      y,
      children: Array.isArray(item.children) ? item.children.filter((c): c is string => typeof c === 'string') : [],
      aiSuggestParent: item.aiSuggestParent ?? undefined,
    }
  }

  // 根据有效 parent 规范化 children（去重、剔除无效目标，保留既有兄弟顺序）
  const validParents = new Map<string, string[]>()
  for (const n of Object.values(nodes)) {
    if (n.parent && !nodes[n.parent]) {
      // 孤儿节点隔离为待修复根（不丢失节点）
      n.parent = null
    }
  }
  // 环路节点隔离：检测并标记只读或断环，避免后续遍历死循环
  const cycleNodes = new Set<string>()
  for (const n of Object.values(nodes)) {
    const visited = new Set<string>([n.id])
    let cur = n.parent
    while (cur && nodes[cur]) {
      if (visited.has(cur)) {
        cycleNodes.add(n.id)
        break
      }
      visited.add(cur)
      cur = nodes[cur].parent
    }
  }
  for (const n of Object.values(nodes)) {
    if (cycleNodes.has(n.id)) continue
    if (n.parent && nodes[n.parent]) {
      const list = validParents.get(n.parent) ?? []
      list.push(n.id)
      validParents.set(n.parent, list)
    }
  }
  for (const n of Object.values(nodes)) {
    if (cycleNodes.has(n.id)) continue
    const actualChildren = new Set(validParents.get(n.id) ?? [])
    const ordered: string[] = []
    for (const cid of n.children) {
      if (actualChildren.has(cid) && !ordered.includes(cid)) ordered.push(cid)
    }
    for (const cid of actualChildren) {
      if (!ordered.includes(cid)) ordered.push(cid)
    }
    n.children = ordered
    // 对没有预设 label 的旧记录按真实深度补齐（带 visited 防死循环）
    if (!rawNodes[n.id]?.label) {
      let depth = 0
      let cur = n.parent
      const seen = new Set<string>([n.id])
      while (cur && nodes[cur] && !seen.has(cur)) {
        seen.add(cur)
        depth++
        cur = nodes[cur].parent
      }
      n.label = defaultLabel(depth, n.kind)
    }
  }

  // 解码对话消息：补齐稳定确定性兼容 ID、收敛刷新前遗留的 streaming 瞬态
  const rawChats = (raw.chats && typeof raw.chats === 'object' ? raw.chats : {}) as Record<string, unknown>
  const chats: Record<string, ChatMessage[]> = {}
  for (const [nid, list] of Object.entries(rawChats)) {
    if (!Array.isArray(list)) continue
    const msgs: ChatMessage[] = []
    list.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return
      const m = entry as Record<string, unknown>
      const who = m.who === 'me' ? 'me' : 'ai'
      const wasStreaming = Boolean(m.streaming)
      const status = typeof m.status === 'string'
        ? (wasStreaming ? 'stopped' : (m.status as ChatMessage['status']))
        : (wasStreaming ? 'stopped' : 'done')
      msgs.push({
        id: typeof m.id === 'string' && m.id ? m.id : `legacy-${id}-${nid}-${idx}`,
        requestId: typeof m.requestId === 'string' ? m.requestId : undefined,
        who,
        text: typeof m.text === 'string' ? m.text : '',
        images: Array.isArray(m.images) ? m.images.filter((s): s is string => typeof s === 'string') : undefined,
        files: Array.isArray(m.files) ? (m.files as ChatMessage['files']) : undefined,
        thinking: typeof m.thinking === 'string' ? m.thinking : undefined,
        streaming: false,
        status,
        errorText: typeof m.errorText === 'string' ? m.errorText : undefined,
      })
    })
    chats[nid] = msgs
    // 夹紧 memoryUpTo 防止越界
    if (nodes[nid] && typeof nodes[nid].memoryUpTo === 'number') {
      nodes[nid].memoryUpTo = Math.min(Math.max(0, nodes[nid].memoryUpTo!), msgs.length)
    }
  }

  const updatedAtRaw = envelope?.updatedAt ?? raw.updatedAt
  const updatedAt = typeof updatedAtRaw === 'number'
    ? updatedAtRaw
    : (typeof updatedAtRaw === 'string' ? new Date(updatedAtRaw).getTime() || Date.now() : Date.now())

  let readOnlyReason: string | undefined
  if (isFuture) {
    readOnlyReason = `该画布版本（v${schemaVersionRaw}）高于当前客户端支持的版本（v${CURRENT_SCHEMA_VERSION}），已切换为只读保护模式。`
  } else if (cycleNodes.size > 0) {
    readOnlyReason = '检测到异常的父子环路，已进入只读保护模式，可导出备份后修复。'
  }

  return {
    id,
    title,
    schemaVersion: schemaVersionRaw,
    revision: typeof envelope?.revision === 'number'
      ? envelope.revision
      : (typeof raw.revision === 'number' ? raw.revision : undefined),
    clientCreateId: typeof raw.clientCreateId === 'string' ? raw.clientCreateId : undefined,
    readOnlyReason,
    nodes,
    chats,
    note: typeof raw.note === 'string' ? raw.note : undefined,
    noteUpdatedAt: typeof raw.noteUpdatedAt === 'number' ? raw.noteUpdatedAt : undefined,
    mindmap: raw.mindmap as Canvas['mindmap'],
    mindmapUpdatedAt: typeof raw.mindmapUpdatedAt === 'number' ? raw.mindmapUpdatedAt : undefined,
    references: Array.isArray(raw.references) ? raw.references : undefined,
    frames: Array.isArray(raw.frames) ? raw.frames : undefined,
    artifacts: Array.isArray(raw.artifacts) ? raw.artifacts : undefined,
    view: safeView(raw.view),
    updatedAt,
  }
}

/** 编码画布业务数据（用于 PUT/POST 的 data 字段，剥离瞬态与信封字段） */
export function encodeCanvasData(canvas: Canvas): Record<string, unknown> {
  const chats: Record<string, ChatMessage[]> = {}
  for (const [nid, list] of Object.entries(canvas.chats || {})) {
    chats[nid] = list.map((m, idx) => {
      const clean: ChatMessage = {
        id: m.id || `legacy-${canvas.id}-${nid}-${idx}`,
        who: m.who,
        text: m.text,
      }
      if (m.requestId) clean.requestId = m.requestId
      if (m.images?.length) clean.images = m.images
      if (m.files?.length) clean.files = m.files
      if (m.thinking) clean.thinking = m.thinking
      if (m.status && m.status !== 'done') clean.status = m.streaming ? 'stopped' : m.status
      if (m.errorText) clean.errorText = m.errorText
      return clean
    })
  }

  const out: Record<string, unknown> = {
    schemaVersion: Math.max(canvas.schemaVersion ?? CURRENT_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION),
    nodes: canvas.nodes,
    chats,
    view: safeView(canvas.view),
  }
  if (canvas.note !== undefined) out.note = canvas.note
  if (canvas.noteUpdatedAt !== undefined) out.noteUpdatedAt = canvas.noteUpdatedAt
  if (canvas.mindmap !== undefined) out.mindmap = canvas.mindmap
  if (canvas.mindmapUpdatedAt !== undefined) out.mindmapUpdatedAt = canvas.mindmapUpdatedAt
  if (canvas.references !== undefined) out.references = canvas.references
  if (canvas.frames !== undefined) out.frames = canvas.frames
  if (canvas.artifacts !== undefined) out.artifacts = canvas.artifacts
  return out
}
