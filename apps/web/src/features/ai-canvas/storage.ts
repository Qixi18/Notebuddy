/**
 * AI 画布本地存储（阶段 2）。
 * 只在本机保存，不上传、不接后端；localStorage 不可用时降级为内存。
 */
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

let memoryFallback: CanvasStore | undefined
let libraryFallback: LibraryItem[] | undefined

export function loadLibrary(): LibraryItem[] {
  try {
    const raw = localStorage.getItem(LIB_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as LibraryItem[]
      if (Array.isArray(parsed)) return parsed
    }
  } catch { /* 走种子数据 */ }
  return [...SEED_LIBRARY]
}

export function saveLibrary(items: LibraryItem[]): void {
  try { localStorage.setItem(LIB_KEY, JSON.stringify(items)) }
  catch { libraryFallback = items }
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
    id: uid(), title: '空白画布', nodes: {}, chats: {},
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
    id: uid(), title: 'RE 最优化讲义', nodes, chats,
    view: { x: 0, y: 0, scale: 1 }, updatedAt: Date.now(),
  }
}

export function loadStore(): CanvasStore {
  try {
    const raw = localStorage.getItem(STORE_KEY)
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
  memoryFallback = store
  return store
}

export function saveStore(store: CanvasStore): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)) }
  catch { memoryFallback = store }
}

export function createCanvas(): Canvas {
  return emptyCanvas()
}

export function newId(prefix?: string): string {
  return uid(prefix)
}
