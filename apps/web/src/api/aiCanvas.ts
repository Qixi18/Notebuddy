import { request } from './http'
import { authorizedFetch, ApiError } from './http'

/** 画布对话流式事件 */
export type CanvasStreamEvent =
  | { type: 'thinking'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string; memories: Array<{ id: string; memory: string; memoryUpTo: number }> }
  | { type: 'error'; message: string }

/** 解析 SSE 缓冲为事件 + 剩余（与 agentStream 同协议） */
function parseCanvasStream(buffer: string): { events: CanvasStreamEvent[]; rest: string } {
  const events: CanvasStreamEvent[] = []
  let rest = buffer
  let idx: number
  while ((idx = rest.indexOf('\n\n')) >= 0) {
    const frame = rest.slice(0, idx)
    rest = rest.slice(idx + 2)
    const line = frame.split('\n').find((l) => l.startsWith('data:'))
    if (!line) continue
    try { events.push(JSON.parse(line.slice(5).trim()) as CanvasStreamEvent) } catch { /* 忽略坏帧 */ }
  }
  return { events, rest }
}

export interface RemoteCanvas {
  id: string
  title: string
  data: Record<string, unknown>
  revision?: number
  createdAt?: string
  updatedAt?: string
}

export interface LibraryEntry {
  id: string
  title: string
  kind: 'material' | 'notebook' | 'imported'
  meta: string
}

/** AI 生成的知识导图 */
export interface MindmapNode { id: string; title: string; label: string; explanation: string; x?: number; y?: number }
export interface MindmapEdge { source: string; target: string; type: '先修' | '包含' | '相关' | '应用' | '对比'; reason: string }
export interface Mindmap { nodes: MindmapNode[]; edges: MindmapEdge[]; overview?: string; usedMaterial?: boolean }

/** 资料预览数据：课件=原文件URL，笔记=正文Markdown */
export interface SourcePreview {
  kind: 'material' | 'notebook'
  title: string
  contentUrl?: string | null
  mimeType?: string
  fileName?: string
  parsedText?: string
  markdown?: string
}

export const aiCanvasApi = {
  listCanvases: () => request<RemoteCanvas[]>('/api/v1/ai-canvases'),
  createCanvas: (payload: { title?: string; data?: Record<string, unknown>; clientCreateId?: string }) =>
    request<RemoteCanvas>('/api/v1/ai-canvases', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  updateCanvas: (id: string, payload: { title?: string; data?: Record<string, unknown>; expectedRevision?: number }) =>
    request<RemoteCanvas>(`/api/v1/ai-canvases/${encodeURIComponent(id)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  deleteCanvas: (id: string, expectedRevision?: number) =>
    request<void>(
      `/api/v1/ai-canvases/${encodeURIComponent(id)}${expectedRevision !== undefined ? `?expectedRevision=${encodeURIComponent(String(expectedRevision))}` : ''}`,
      { method: 'DELETE' },
    ),
  listLibrary: () => request<LibraryEntry[]>('/api/v1/ai-canvas/library'),
  ask: (payload: {
    canvasId: string; nodeId: string; question: string; nodeTitle?: string;
    ancestors?: Array<{ id: string; title?: string; memory?: string; memoryUpTo?: number; messages: Array<{ who: string; text: string; images?: string[] }> }>;
    history?: Array<{ who: string; text: string; images?: string[] }>;
    images?: string[];
    thinking?: boolean;
  }) =>
    request<{ text: string; memories: Array<{ id: string; memory: string; memoryUpTo: number }> }>('/api/v1/ai-canvas/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  suggestNodes: (payload: { canvasId: string; rootTitle: string; nodes: Record<string, unknown>; materialId?: string }) =>
    request<{ tree: Array<{ title: string; label: { text: string; color: string }; children: Array<{ title: string; label: { text: string; color: string }; children: Array<{ title: string; label: { text: string; color: string } }> }> }>; usedMaterial?: boolean }>('/api/v1/ai-canvas/suggest-nodes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  suggestHierarchy: (payload: { nodes: Record<string, unknown> }) =>
    request<{ change: { id: string; to: string; toName: string; reason: string } | null }>('/api/v1/ai-canvas/suggest-hierarchy', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  buildNote: (payload: { canvasId: string; rootTitle: string; nodes: Record<string, unknown>; chats: Record<string, unknown> }) =>
    request<{ note: string }>('/api/v1/ai-canvas/note', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  buildMindmap: (payload: { canvasId: string; rootTitle: string; nodes: Record<string, unknown>; chats: Record<string, unknown> }) =>
    request<Mindmap>('/api/v1/ai-canvas/mindmap', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  getSourcePreview: (sourceId: string) =>
    request<SourcePreview>(`/api/v1/ai-canvas/source-preview?sourceId=${encodeURIComponent(sourceId)}`),
  /** 节点对话流式输出：onEvent 逐个接收 thinking/delta/done/error */
  askStream: async (
    payload: { canvasId: string; nodeId: string; question: string; nodeTitle?: string; ancestors?: unknown[]; history?: unknown[]; focusText?: string; images?: string[]; thinking?: boolean },
    onEvent: (e: CanvasStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    const response = await authorizedFetch('/api/v1/ai-canvas/ask-stream', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal,
    })
    if (!response.body) throw new ApiError('响应缺少流内容', response.status)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parsed = parseCanvasStream(buffer)
      buffer = parsed.rest
      parsed.events.forEach(onEvent)
    }
    if (buffer.trim()) {
      const tail = parseCanvasStream(buffer + '\n\n')
      tail.events.forEach(onEvent)
    }
  },
}
