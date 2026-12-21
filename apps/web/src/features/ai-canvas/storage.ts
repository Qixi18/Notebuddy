/**
 * AI 画布本地存储（按账号隔离，统一经由 domain/codec 编解码）。
 * localStorage 不可用或配额不足时降级为内存，并向调用方返回 false 以便提示。
 */
import { getExpectedUserId } from '../../api/http'
import { MOCK_NODES } from './mockCanvas'
import { CURRENT_SCHEMA_VERSION, decodeCanvas, encodeCanvasData } from './domain/codec'
import type { Canvas, CanvasStore } from './types'

// Legacy unscoped records have no trustworthy owner. Never claim them on login.
export function canvasKey(key: string) {
  const id = getExpectedUserId()
  return key + (id ? ':user:' + encodeURIComponent(id) : ':guest')
}
const STORE_KEY = 'notebuddy.ai-canvas.v1'
const LIB_KEY = 'notebuddy.ai-canvas.library.v1'
const VIEW_KEY_PREFIX = 'notebuddy.ai-canvas.view.'

/** 资料库条目：项目已有课件/笔记，以及用户在画布里导入过的资料 */
export interface LibraryItem {
  id: string
  title: string
  kind: 'material' | 'notebook' | 'imported'
  meta: string
  addedAt: number
}

const SEED_LIBRARY: LibraryItem[] = [
  { id: 'lib-m1', title: '最优化理论讲义', kind: 'material', meta: '已解析课件 · 28 页', addedAt: Date.now() - 86400000 },
  { id: 'lib-m2', title: '机器学习导论 PPT', kind: 'material', meta: '已解析课件 · 46 页', addedAt: Date.now() - 172800000 },
  { id: 'lib-n1', title: '线性代数笔记', kind: 'notebook', meta: '已有笔记 · 12 节', addedAt: Date.now() - 259200000 },
]

const memoryFallback = new Map<string, CanvasStore>()
const libraryFallback = new Map<string, LibraryItem[]>()
const localViewFallback = new Map<string, { x: number; y: number; scale: number }>()

export function loadLocalView(canvasId: string): { x: number; y: number; scale: number } | null {
  const key = canvasKey(VIEW_KEY_PREFIX + canvasId)
  try {
    const cached = localViewFallback.get(key)
    if (cached) return cached
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { x?: number; y?: number; scale?: number }
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && typeof parsed.scale === 'number') {
      return { x: parsed.x, y: parsed.y, scale: parsed.scale }
    }
  } catch { /* ignore */ }
  return null
}

export function saveLocalView(canvasId: string, view: { x: number; y: number; scale: number }): void {
  const key = canvasKey(VIEW_KEY_PREFIX + canvasId)
  try {
    localStorage.setItem(key, JSON.stringify(view))
    localViewFallback.delete(key)
  } catch {
    localViewFallback.set(key, view)
  }
}

export function loadLibrary(): LibraryItem[] {
  try {
    const cached = libraryFallback.get(canvasKey(LIB_KEY))
    if (cached) return cached
    const raw = localStorage.getItem(canvasKey(LIB_KEY))
    if (raw) {
      const parsed = JSON.parse(raw) as LibraryItem[]
      if (Array.isArray(parsed)) return parsed
    }
  } catch { /* 走种子数据 */ }
  return libraryFallback.get(canvasKey(LIB_KEY)) ?? (getExpectedUserId() ? [] : [...SEED_LIBRARY])
}

export function saveLibrary(items: LibraryItem[]): void {
  try { localStorage.setItem(canvasKey(LIB_KEY), JSON.stringify(items)); libraryFallback.delete(canvasKey(LIB_KEY)) }
  catch { libraryFallback.set(canvasKey(LIB_KEY), items) }
}

export function addLibraryItem(title: string, kind: LibraryItem['kind'], meta: string): LibraryItem {
  const item: LibraryItem = { id: uid('lib'), title, kind, meta, addedAt: Date.now() }
  saveLibrary([item, ...loadLibrary()])
  return item
}

function uid(prefix = 'c'): string {
  return `${prefix}${Date.now()}${Math.floor(Math.random() * 10000)}`
}

function emptyCanvas(): Canvas {
  return {
    id: uid('local-'),
    title: '空白画布',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    clientCreateId: uid('ccid-'),
    nodes: {},
    chats: {},
    view: { x: 0, y: 0, scale: 1 },
    updatedAt: Date.now(),
  }
}

function seedCanvas(): Canvas {
  const nodes = JSON.parse(JSON.stringify(MOCK_NODES)) as Canvas['nodes']
  const chats: Canvas['chats'] = {
    root: [{ id: 'seed-root-0', who: 'ai', text: '这份讲义讲的是最优化建模：从实际问题抽象出目标函数与约束，再求解。', status: 'done' }],
    c1: [
      { id: 'seed-c1-0', who: 'me', text: '最优化的一般模型长什么样？', status: 'done' },
      { id: 'seed-c1-1', who: 'ai', text: nodes.c1.summary, status: 'done' },
    ],
    d1: [
      { id: 'seed-d1-0', who: 'me', text: '为什么目标函数要取最小值？', status: 'done' },
      { id: 'seed-d1-1', who: 'ai', text: '继承前辈记忆后：f(x) 把"做得好不好"变成可计算的数。', status: 'done' },
    ],
  }
  return decodeCanvas({
    id: uid('local-'),
    title: '示例 · 最优化讲义',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    clientCreateId: uid('ccid-'),
    nodes,
    chats,
    view: { x: 0, y: 0, scale: 1 },
    updatedAt: Date.now(),
  })
}

export function hasLocalStore() {
  const key = canvasKey(STORE_KEY)
  try { return memoryFallback.has(key) || Boolean(localStorage.getItem(key)) }
  catch { return memoryFallback.has(key) }
}

export function loadStore(): CanvasStore {
  try {
    const cached = memoryFallback.get(canvasKey(STORE_KEY))
    if (cached) return cached
    const raw = localStorage.getItem(canvasKey(STORE_KEY))
    if (raw) {
      const parsed = JSON.parse(raw) as CanvasStore
      if (parsed && Array.isArray(parsed.canvases) && parsed.canvases.length) {
        const canvases = parsed.canvases.map((c) => {
          const decoded = decodeCanvas(c as unknown as Record<string, unknown>)
          const localView = loadLocalView(decoded.id)
          if (localView) decoded.view = localView
          return decoded
        })
        const currentId = canvases.some((c) => c.id === parsed.currentId)
          ? parsed.currentId : canvases[0].id
        return { currentId, canvases }
      }
    }
  } catch { /* localStorage 不可用或内容损坏，走初始数据 */ }
  const first = seedCanvas()
  return { currentId: first.id, canvases: [first] }
}

export function saveStore(store: CanvasStore): boolean {
  const key = canvasKey(STORE_KEY)
  const sanitized: CanvasStore = {
    currentId: store.currentId,
    canvases: store.canvases.map((c) => ({
      ...encodeCanvasData(c),
      id: c.id,
      title: c.title,
      revision: c.revision,
      clientCreateId: c.clientCreateId,
      updatedAt: c.updatedAt,
    }) as unknown as Canvas),
  }
  try {
    localStorage.setItem(key, JSON.stringify(sanitized))
    memoryFallback.delete(key)
    return true
  } catch {
    memoryFallback.set(key, store)
    return false
  }
}

export function createCanvas(): Canvas {
  return emptyCanvas()
}

export function newId(prefix?: string): string {
  return uid(prefix)
}
