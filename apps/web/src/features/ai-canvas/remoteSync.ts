import { api } from '../../api'
import { getExpectedUserId } from '../../api/http'
import { canvasKey, type LibraryItem } from './storage'
import type { Canvas, CanvasStore } from './types'

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** 未登录时不触后端，避免触发全局登录提示；纯本地模式照常可用 */
const online = () => Boolean(getExpectedUserId())

/** 把后端画布记录合并成本地 store（后端数据为准） */
function fromRemote(rows: Array<{ id: string; title: string; data: Record<string, unknown>; updatedAt?: string }>): CanvasStore {
  const canvases: Canvas[] = rows.map((r) => {
    const d = r.data as Partial<Canvas>
    return {
      id: r.id, title: r.title,
      nodes: d.nodes ?? {}, chats: d.chats ?? {},
      mindmap: d.mindmap, mindmapUpdatedAt: d.mindmapUpdatedAt,
      note: d.note, noteUpdatedAt: d.noteUpdatedAt,
      view: d.view ?? { x: 0, y: 0, scale: 1 },
      updatedAt: r.updatedAt ? new Date(r.updatedAt).getTime() : Date.now(),
    }
  })
  return { currentId: canvases[0]?.id ?? '', canvases }
}

// A pull must never write storage before its caller checks identity and edits.
export async function pullRemote(): Promise<CanvasStore | null> {
  const owner = getExpectedUserId()
  if (!owner) return null
  try {
    const rows = await api.listCanvases()
    return owner === getExpectedUserId() ? fromRemote(rows) : null
  } catch { return null }
}

export function pending(id: string) {
  try { return Boolean(localStorage.getItem(canvasKey('ac.pending.' + id))) }
  catch { return true }
}

export function pushRemote(canvas: Canvas, done: (ok: boolean) => void): void {
  const owner = getExpectedUserId()
  if (!owner) return
  const key = canvasKey('ac.pending.' + canvas.id)
  const token = String(canvas.updatedAt) + Math.random()
  try { localStorage.setItem(key, token) } catch { /* storage unavailable */ }
  clearTimeout(timers.get(key))
  timers.set(key, setTimeout(async () => {
    timers.delete(key)
    if (getExpectedUserId() !== owner) return
    try {
      await api.updateCanvas(canvas.id, {
        title: canvas.title,
        data: { nodes: canvas.nodes, chats: canvas.chats, note: canvas.note,
          noteUpdatedAt: canvas.noteUpdatedAt, view: canvas.view,
          mindmap: canvas.mindmap, mindmapUpdatedAt: canvas.mindmapUpdatedAt },
      })
      if (getExpectedUserId() !== owner) return
      if (localStorage.getItem(key) === token) localStorage.removeItem(key)
      done(true)
    } catch { done(false) }
  }, 600))
}

/** 新建画布：后端创建后把返回的 id 同步回本地 */
export async function pushNewCanvas(canvas: Canvas): Promise<string | null> {
  if (!online()) return null
  try {
    const row = await api.createCanvas({
      title: canvas.title,
      data: { nodes: canvas.nodes, chats: canvas.chats, view: canvas.view,
        note: canvas.note, noteUpdatedAt: canvas.noteUpdatedAt,
        mindmap: canvas.mindmap, mindmapUpdatedAt: canvas.mindmapUpdatedAt },
    })
    return row.id
  } catch {
    return null
  }
}

export function deleteRemote(id: string): void {
  if (!online()) return
  const key = canvasKey('ac.pending.' + id)
  clearTimeout(timers.get(key))
  timers.delete(key)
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
