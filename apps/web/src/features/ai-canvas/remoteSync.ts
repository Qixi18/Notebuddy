/**
 * 批次 01：远端同步层（统一编解码 + 单画布串行写队列 + 乐观锁 409 冲突保护 + 创建去重）。
 */
import { api } from '../../api'
import { ApiError, getExpectedUserId } from '../../api/http'
import { decodeCanvas, encodeCanvasData } from './domain/codec'
import { canvasKey, loadLocalView, type LibraryItem } from './storage'
import type { Canvas, CanvasStore } from './types'

export interface PushResult {
  ok: boolean
  revision?: number
  conflict?: boolean
  currentRevision?: number
}

interface QueueEntry {
  owner: string
  timer: ReturnType<typeof setTimeout> | null
  inFlight: boolean
  queuedCanvas: Canvas | null
  queuedDone: Array<(ok: boolean, meta?: PushResult) => void>
  pausedConflict: boolean
}

const queues = new Map<string, QueueEntry>()

/** 未登录时不触后端，避免触发全局登录提示；纯本地模式照常可用 */
const online = () => Boolean(getExpectedUserId())

/** 把后端画布记录合并成本地 store（统一经由 decodeCanvas 解码，保留本机设备视口） */
function fromRemote(rows: Array<{ id: string; title: string; data: Record<string, unknown>; revision?: number; updatedAt?: string }>): CanvasStore {
  const canvases: Canvas[] = rows.map((r) => {
    const decoded = decodeCanvas(r.data ?? {}, {
      id: r.id,
      title: r.title,
      revision: r.revision,
      updatedAt: r.updatedAt,
    })
    const localView = loadLocalView(decoded.id)
    if (localView) decoded.view = localView
    return decoded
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

export function clearPending(id: string): void {
  try { localStorage.removeItem(canvasKey('ac.pending.' + id)) } catch { /* ignore */ }
}

function getQueue(key: string, owner: string): QueueEntry {
  let entry = queues.get(key)
  if (!entry || entry.owner !== owner) {
    if (entry?.timer) clearTimeout(entry.timer)
    entry = { owner, timer: null, inFlight: false, queuedCanvas: null, queuedDone: [], pausedConflict: false }
    queues.set(key, entry)
  }
  return entry
}

async function flushQueue(key: string, entry: QueueEntry): Promise<void> {
  if (entry.inFlight || entry.pausedConflict) return
  const canvas = entry.queuedCanvas
  if (!canvas) return
  if (getExpectedUserId() !== entry.owner) {
    entry.queuedCanvas = null
    entry.queuedDone = []
    return
  }

  entry.inFlight = true
  entry.queuedCanvas = null
  const callbacks = entry.queuedDone
  entry.queuedDone = []

  const token = String(canvas.updatedAt) + ':' + (canvas.revision ?? 0)
  try { localStorage.setItem(key, token) } catch { /* storage unavailable */ }

  try {
    const res = await api.updateCanvas(canvas.id, {
      title: canvas.title,
      data: encodeCanvasData(canvas),
      expectedRevision: canvas.revision,
    })
    if (getExpectedUserId() !== entry.owner || queues.get(key) !== entry) return
    const nextRevision = res?.revision ?? (typeof canvas.revision === 'number' ? canvas.revision + 1 : undefined)
    // 如果期间没有新的待写快照，清除脏标记
    const queuedAfter = entry.queuedCanvas as Canvas | null
    if (!queuedAfter) {
      try {
        if (localStorage.getItem(key) === token) localStorage.removeItem(key)
      } catch { /* ignore */ }
    } else if (nextRevision !== undefined) {
      // 把刚拿到的最新 revision 传给排队中的下一份快照
      entry.queuedCanvas = { ...queuedAfter, revision: nextRevision }
    }
    const result: PushResult = { ok: true, revision: nextRevision }
    callbacks.forEach((fn) => fn(true, result))
  } catch (err) {
    if (getExpectedUserId() !== entry.owner || queues.get(key) !== entry) return
    const isConflict = err instanceof ApiError && err.status === 409
    if (isConflict) {
      entry.pausedConflict = true
      entry.queuedCanvas = null
      entry.queuedDone = []
    }
    const result: PushResult = { ok: false, conflict: isConflict }
    callbacks.forEach((fn) => fn(false, result))
  } finally {
    entry.inFlight = false
    if (entry.queuedCanvas && !entry.pausedConflict && getExpectedUserId() === entry.owner) {
      void flushQueue(key, entry)
    }
  }
}

export function resumeConflictQueue(canvasId: string): void {
  const key = canvasKey('ac.pending.' + canvasId)
  const entry = queues.get(key)
  if (entry) {
    if (entry.timer) clearTimeout(entry.timer)
    queues.delete(key)
  }
}

export function hasConflict(canvasId: string): boolean {
  return queues.get(canvasKey('ac.pending.' + canvasId))?.pausedConflict === true
}

export function pushRemote(canvas: Canvas, done: (ok: boolean, meta?: PushResult) => void): void {
  const owner = getExpectedUserId()
  if (!owner || canvas.readOnlyReason) return
  const key = canvasKey('ac.pending.' + canvas.id)
  const entry = getQueue(key, owner)
  if (entry.pausedConflict) {
    done(false, { ok: false, conflict: true })
    return
  }
  const token = String(canvas.updatedAt) + ':' + (canvas.revision ?? 0)
  try { localStorage.setItem(key, token) } catch { /* storage unavailable */ }

  entry.queuedCanvas = canvas
  entry.queuedDone.push(done)
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = setTimeout(() => {
    entry.timer = null
    void flushQueue(key, entry)
  }, 600)
}

/** 新建画布：携带 clientCreateId 去重，返回服务端 id 与初始 revision */
export async function pushNewCanvas(canvas: Canvas): Promise<{ id: string; revision: number } | null> {
  if (!online()) return null
  try {
    const row = await api.createCanvas({
      title: canvas.title,
      data: encodeCanvasData(canvas),
      clientCreateId: canvas.clientCreateId,
    })
    return { id: row.id, revision: row.revision ?? 1 }
  } catch {
    return null
  }
}

export async function deleteRemote(id: string, expectedRevision?: number): Promise<PushResult> {
  const owner = getExpectedUserId()
  if (!owner) return { ok: false }
  const key = canvasKey('ac.pending.' + id)
  try {
    await api.deleteCanvas(id, expectedRevision)
  } catch (err) {
    const conflict = err instanceof ApiError && err.status === 409
    if (conflict && owner === getExpectedUserId()) getQueue(key, owner).pausedConflict = true
    return { ok: false, conflict }
  }
  if (owner !== getExpectedUserId()) return { ok: false }
  const entry = queues.get(key)
  if (entry) {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
    entry.queuedCanvas = null
    entry.queuedDone = []
    queues.delete(key)
  }
  clearPending(id)
  return { ok: true }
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
