/**
 * AI 画布本地存储（阶段 2）。
 * 只在本机保存，不上传、不接后端；localStorage 不可用时降级为内存。
 */
import { getExpectedUserId } from '../../api/http'
import { MOCK_NODES } from './mockCanvas'
import { defaultLabel } from './types'
import type { Canvas, CanvasNode, CanvasStore } from './types'

/** 旧数据迁移：给没有 label 的节点补上按深度生成的默认标签 */
function migrateLabels(c: Canvas): void {
  const depth = (id: string | null): number => {
    let d = 0, cur = id
    while (cur && c.nodes[cur]) { d++; cur = c.nodes[cur].parent }
    return d
  }
  for (const n of Object.values(c.nodes) as CanvasNode[]) {
    if (!n.label) n.label = defaultLabel(depth(n.parent), n.kind)
  }
}

// Legacy unscoped records have no trustworthy owner. Never claim them on login.
export function canvasKey(key: string) {
  const id = getExpectedUserId()
  return key + (id ? ':user:' + encodeURIComponent(id) : ':guest')
}
const STORE_KEY = 'notebuddy.ai-canvas.v1'
const LIB_KEY = 'notebuddy.ai-canvas.library.v1'

/** 资料库条目：模拟项目里已有的课件/笔记，以及用户在画布里导入过的资料 */
export interface LibraryItem {
  id: string
  title: string
  kind: 'material' | 'notebook' | 'imported'
  meta: string
  addedAt: number
}

/** 演示用的"项目已有资料"（阶段 2 纯前端 mock；阶段 4 接真实 materials/notebooks API） */
const SEED_LIBRARY: LibraryItem[] = [
  { id: 'lib-m1', title: '最优化理论讲义', kind: 'material', meta: '已解析课件 · 28 页', addedAt: Date.now() - 86400000 },
  { id: 'lib-m2', title: '机器学习导论 PPT', kind: 'material', meta: '已解析课件 · 46 页', addedAt: Date.now() - 172800000 },
  { id: 'lib-n1', title: '线性代数笔记', kind: 'notebook', meta: '已有笔记 · 12 节', addedAt: Date.now() - 259200000 },
]

const memoryFallback = new Map<string, CanvasStore>()
const libraryFallback = new Map<string, LibraryItem[]>()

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
  return `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`
}

function emptyCanvas(): Canvas {
  return {
    id: uid('local-'), title: '空白画布', nodes: {}, chats: {},
    view: { x: 0, y: 0, scale: 1 }, updatedAt: Date.now(),
  }
}

function seedCanvas(): Canvas {
  const nodes = JSON.parse(JSON.stringify(MOCK_NODES)) as Canvas['nodes']
  const chats: Canvas['chats'] = {
    root: [{ who: 'ai', text: '这份讲义讲的是最优化建模：从实际问题抽象出目标函数与约束，再求解。' }],
    c1: [{ who: 'me', text: '最优化的一般模型长什么样？' }, { who: 'ai', text: nodes.c1.summary }],
    d1: [{ who: 'me', text: '为什么目标函数要取最小值？' }, { who: 'ai', text: '继承前辈记忆后：f(x) 把"做得好不好"变成可计算的数。' }],
  }
  return {
    id: uid('local-'), title: '示例 · 最优化讲义', nodes, chats,
    view: { x: 0, y: 0, scale: 1 }, updatedAt: Date.now(),
  }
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
        const currentId = parsed.canvases.some((c) => c.id === parsed.currentId)
          ? parsed.currentId : parsed.canvases[0].id
        parsed.canvases.forEach(migrateLabels)
        return { currentId, canvases: parsed.canvases }
      }
    }
  } catch { /* localStorage 不可用或内容损坏，走初始数据 */ }
  const first = seedCanvas()
  const store = { currentId: first.id, canvases: [first] }
  return store
}

export function saveStore(store: CanvasStore): boolean {
  const key = canvasKey(STORE_KEY)
  try {
    localStorage.setItem(key, JSON.stringify(store))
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
