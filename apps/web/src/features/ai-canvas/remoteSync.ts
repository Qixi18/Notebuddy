/**
 * AI 画布远程同步：后端优先、localStorage 兜底。
 * - 拉取：登录后从后端拿画布，覆盖本地；失败则保留本地数据。
 * - 推送：commit 后防抖写回后端；无后端/未登录时静默降级到本地。
 */
import { api } from '../../api'
import { getExpectedUserId } from '../../api/http'
import { loadStore, saveStore, type LibraryItem } from './storage'
import type { Canvas, CanvasStore } from './types'

let pushTimer: ReturnType<typeof setTimeout> | undefined

/** 未登录时不触后端，避免触发全局登录提示；纯本地模式照常可用 */
const online = () => Boolean(getExpectedUserId())

/** 把后端画布记录合并成本地 store（后端数据为准） */
function fromRemote(rows: Array<{ id: string; title: string; data: Record<string, unknown>; updatedAt?: string }>): CanvasStore {
  const canvases: Canvas[] = rows.map((r) => {
    const d = r.data as Partial<Canvas>
    return {
      id: r.id, title: r.title,
      nodes: d.nodes ?? {}, chats: d.chats ?? {},
      note: d.note, noteUpdatedAt: d.noteUpdatedAt,
      view: d.view ?? { x: 0, y: 0, scale: 1 },
      updatedAt: r.updatedAt ? new Date(r.updatedAt).getTime() : Date.now(),
    }
  })
  return { currentId: canvases[0]?.id ?? '', canvases }
}

/** 后台拉取：成功则写回 localStorage 并把合并后的 store 交给调用方 */
export async function pullRemote(): Promise<CanvasStore | null> {
  if (!online()) return null
  try {
    const rows = await api.listCanvases()
    if (rows && rows.length) {
      const merged = fromRemote(rows)
      saveStore(merged)
      return merged
    }
    // 后端为空但本地有数据 => 把本地推上去（一次性迁移）
    const local = loadStore()
    for (const c of local.canvases) {
      try { await api.createCanvas({ title: c.title, data: c as unknown as Record<string, unknown> }) } catch { /* 忽略单条失败 */ }
    }
    return null
  } catch {
    return null
  }
}

/** 防抖推送单个画布到后端 */
export function pushRemote(canvas: Canvas): void {
  if (!online()) return
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    void api.updateCanvas(canvas.id, {
      title: canvas.title,
      data: {
        nodes: canvas.nodes, chats: canvas.chats, note: canvas.note,
        noteUpdatedAt: canvas.noteUpdatedAt, view: canvas.view,
        mindmap: canvas.mindmap, mindmapUpdatedAt: canvas.mindmapUpdatedAt,
      },
    }).catch(() => { /* 离线/未登录：本地已存，静默降级 */ })
  }, 600)
}

/** 新建画布：后端创建后把返回的 id 同步回本地 */
export async function pushNewCanvas(canvas: Canvas): Promise<string | null> {
  if (!online()) return null
  try {
    const row = await api.createCanvas({
      title: canvas.title,
      data: { nodes: canvas.nodes, chats: canvas.chats, view: canvas.view },
    })
    return row.id
  } catch {
    return null
  }
}

export function deleteRemote(id: string): void {
  if (!online()) return
  void api.deleteCanvas(id).catch(() => {})
}

/** 拉取真实资料库；失败返回 null（调用方保留本地 mock 库） */
export async function pullLibrary(): Promise<LibraryItem[] | null> {
  if (!online()) return null
  try {
    const rows = await api.listLibrary()
    return rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, meta: r.meta, addedAt: Date.now() }))
  } catch {
    return null
  }
}
