/**
 * AI 画布状态与逻辑（阶段 2：全前端 + localStorage）。
 * 组件只负责渲染和把用户操作转到这里；所有数据变更都经过 commit 自动存档。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import type { Mindmap } from '../../api/aiCanvas'
import { getExpectedUserId } from '../../api/http'
import { createCanvas, hasLocalStore, loadStore, newId, saveStore } from './storage'
import { pending, pullRemote, pullLibrary, pushRemote, pushNewCanvas, deleteRemote } from './remoteSync'
import { defaultLabel, type NodeLabel } from './types'
import type { Canvas, CanvasNode, ChatMessage, SuggestTreeNode } from './types'

/** 在给定 nodes 中计算某节点的深度（根=0） */
function depthOf(parentId: string | null, nodes: Record<string, CanvasNode>): number {
  let d = 0
  let cur = parentId
  while (cur && nodes[cur]) { d++; cur = nodes[cur].parent }
  return d
}

export interface Misplacement {
  id: string
  from: string
  to: string
  label: string
  fromName: string
  toName: string
}

export function useCanvasStore() {
  const [store, setStore] = useState(loadStore)
  const [owner] = useState(getExpectedUserId)
  const [syncStatus, setSyncStatus] = useState(owner ? '正在读取画布…' : '本机模式')
  const canvas = store.canvases.find((c) => c.id === store.currentId) ?? store.canvases[0]
  const initial = useRef(store)
  const [hasCachedStore] = useState(hasLocalStore)
  const previous = useRef(store)
  const storeRef = useRef(store)
  storeRef.current = store
  const suspendedRef = useRef(false)
  const hydrated = useRef<typeof store | null>(null)
  const creating = useRef(new Set<string>())
  const createRemote = useCallback(async (created: Canvas) => {
    if (!owner || owner !== getExpectedUserId()) return
    if (creating.current.has(created.id)) return
    creating.current.add(created.id)
    const remoteId = await pushNewCanvas(created)
    creating.current.delete(created.id)
    if (owner !== getExpectedUserId()) return
    if (!remoteId) {
      setSyncStatus('创建云端副本失败')
      return
    }
    if (!storeRef.current.canvases.some(c => c.id === created.id)) return
    setStore(prev => ({
      currentId: prev.currentId === created.id ? remoteId : prev.currentId,
      canvases: prev.canvases.map(c => c.id === created.id ? { ...c, id: remoteId } : c),
    }))
  }, [owner])

  useEffect(() => {
    if (!owner) return
    let alive = true
    void pullRemote().then(remote => {
      if (!alive || getExpectedUserId() !== owner) return
      if (!remote) { setSyncStatus('云端不可用'); return }
      const local = storeRef.current
      if (local !== initial.current) { setSyncStatus('已保留当前编辑'); return }
      if (!remote.canvases.length) {
        if (hasCachedStore) {
          setSyncStatus('正在创建云端副本…')
          for (const c of local.canvases) void createRemote(c)
        } else {
          setSyncStatus('云端暂无画布')
        }
        return
      }
      const localOnly = local.canvases.filter(c => (pending(c.id) || (hasCachedStore && c.id.startsWith('local-'))) && !remote.canvases.some(r => r.id === c.id))
      const canvases = [...localOnly, ...remote.canvases.map(r =>
        pending(r.id) ? local.canvases.find(c => c.id === r.id) ?? r : r)]
      const currentId = canvases.some(c => c.id === local.currentId) ? local.currentId : remote.currentId
      const next = { currentId, canvases }
      hydrated.current = next
      setStore(next)
    })
    return () => { alive = false }
  }, [owner, createRemote, hasCachedStore])

  const persist = useCallback((s: typeof store) => {
    if (owner !== getExpectedUserId() || previous.current === s) return
    const old = previous.current
    previous.current = s
    const stored = saveStore(s)
    const current = s.canvases.find(c => c.id === s.currentId)
    if (!current) return
    if (!stored) setSyncStatus('本机保存失败，请勿关闭')
    else if (!owner) setSyncStatus('已保存到本机')
    else setSyncStatus((current.id.startsWith('local-') || pending(current.id)) ? '有未同步更改' : '本机已保存')
    if (!owner || hydrated.current === s) return
    for (const c of s.canvases) {
      if (old.canvases.includes(c)) continue
      if (stored && c === current) setSyncStatus('正在同步…')
      if (c.id.startsWith('local-')) {
        void createRemote(c)
        continue
      }
      pushRemote(c, ok => {
        if (owner !== getExpectedUserId() || !stored) return
        const latest = storeRef.current
        if (latest.currentId === c.id && latest.canvases.includes(c)) {
          setSyncStatus(ok ? '已同步' : '本机已保存，未同步')
        }
      })
    }
  }, [owner, createRemote])
  // Requeue only the active canvas, preserving edits in every other tab.
  const retrySync = useCallback(() => {
    if (owner !== getExpectedUserId()) return
    setStore(prev => ({
      ...prev,
      canvases: prev.canvases.map(c => c.id === prev.currentId ? { ...c } : c),
    }))
  }, [owner])
  const setInteracting = useCallback((active: boolean) => {
    const was = suspendedRef.current
    suspendedRef.current = active
    // 交互结束：补一次存档（useEffect 在 suspended 期间被跳过）
    if (was && !active) persist(storeRef.current)
  }, [persist])
  /** 统一存档 + 远程推送：副作用集中在这里，避免放在可能被 StrictMode 双调用的 updater 里 */
  useEffect(() => {
    if (suspendedRef.current) return
    persist(store)
  }, [store, persist])

  /** 变更当前画布并自动存档：本地立即写，后端防抖推送 */
  const commit = useCallback((mutate: (c: Canvas) => void) => {
    setStore((prev) => {
      const canvases = prev.canvases.map((c) => {
        if (c.id !== prev.currentId) return c
        const next: Canvas = {
          ...c,
          nodes: { ...c.nodes },
          // 每个节点的消息数组也要拷贝：否则 mutate 里 push 会污染旧 state 的共享数组，导致消息重复
          chats: Object.fromEntries(Object.entries(c.chats).map(([k, msgs]) => [k, [...msgs]])),
          view: { ...c.view }, updatedAt: Date.now(),
        }
        mutate(next)
        return next
      })
      return { ...prev, canvases }
    })
  }, [])

  const switchCanvas = useCallback((id: string) => {
    setStore((prev) => {
      if (id === prev.currentId) return prev
      return { ...prev, currentId: id }
    })
  }, [])

  const addCanvas = useCallback(() => {
    const created = createCanvas()
    setStore((prev) => ({ currentId: created.id, canvases: [created, ...prev.canvases] }))
  }, [])

  const removeCanvas = useCallback((id: string) => {
    if (storeRef.current.canvases.length <= 1) return
    if (!id.startsWith('local-') && owner === getExpectedUserId()) deleteRemote(id)
    setStore((prev) => {
      if (prev.canvases.length <= 1) return prev
      const canvases = prev.canvases.filter((c) => c.id !== id)
      const currentId = id === prev.currentId ? canvases[0].id : prev.currentId
      return { currentId, canvases }
    })
  }, [owner])

  /** 祖先链（祖宗 → 父亲） */
  const ancestors = useCallback((id: string): CanvasNode[] => {
    const out: CanvasNode[] = []
    let cur = canvas.nodes[id]?.parent
    while (cur && canvas.nodes[cur]) {
      out.unshift(canvas.nodes[cur])
      cur = canvas.nodes[cur].parent
    }
    return out
  }, [canvas])

  const unnamedConcepts = useCallback((): CanvasNode[] =>
    Object.values(canvas.nodes).filter((n) => n.kind !== 'root' && !n.title.trim()), [canvas])

  /** 手动新建子节点：AI 不参与，标题用户给（可空=未命名）。
   *  父是资料根节点 => 建 concept（一级节点）；父是概念/深挖节点 => 建 deep（深挖节点）。 */
  const addDeepNode = useCallback((parentId: string, title: string, question: string, focusText?: string): string => {
      const id = newId('n')
      commit((c) => {
        const p = c.nodes[parentId]
        if (!p) return
        const chain = [...ancestors(parentId), p]
        const kind: CanvasNode['kind'] = p.kind === 'root' ? 'concept' : 'deep'
        const x = p.x + 340
        const y = p.y + p.children.length * 175 - 40
        const node: CanvasNode = {
          id, parent: parentId, kind, title: title.trim(),
          label: defaultLabel(depthOf(parentId, c.nodes), kind),
          summary: title.trim() ? `继承 ${chain.length} 代前辈记忆` : '尚未命名',
        x, y, children: [], aiSuggestParent: null,
        ...(focusText?.trim() ? { focusText: focusText.trim() } : {}),
      }
      c.nodes[id] = node
      p.children.push(id)
      const msgs: ChatMessage[] = []
      if (question.trim()) {
        msgs.push({ who: 'me', text: question.trim() })
        msgs.push({ who: 'ai', text: `【示例，未调用模型】继承前辈记忆（${chain.map((n) => n.title || '未命名').join(' → ')}）后回答：${title.trim() || '这个新概念'} —— ${question.trim()}` })
      }
      c.chats[id] = msgs
    })
    return id
  }, [commit, ancestors])

  /** 编辑标题与标签（用户设置；标题可清空 -> 未命名） */
  const editNode = useCallback((id: string, title: string, label: NodeLabel) => {
    commit((c) => {
      const n = c.nodes[id]
      if (!n) return
      n.title = title.trim()
      n.label = label
      if (n.kind !== 'root') {
        let depth = 0
        let cur = n.parent
        while (cur && c.nodes[cur]) { depth++; cur = c.nodes[cur].parent }
        n.summary = n.title ? `节点 · 继承 ${depth} 代前辈记忆` : '尚未命名'
      }
    })
  }, [commit])

  /** 节点内发送一条消息：带前辈摘要继承链（增量补齐）+ 可选图片 */
  const sendMessage = useCallback(async (nodeId: string, text: string, images?: string[], thinking?: boolean, files?: Array<{ name: string; size: number }>) => {
    // 快照：当前节点的对话历史 + 整条前辈链（含各自摘要/游标/对话），从根到父排序
    const snapshot = (() => {
      const c = canvas
      const history = [...(c.chats[nodeId] ?? [])]
      const titles: string[] = []
      const ancestors: Array<{ id: string; title: string; memory?: string; memoryUpTo?: number; messages: Array<{ who: string; text: string }> }> = []
      let cur = c.nodes[nodeId]?.parent
      while (cur && c.nodes[cur]) {
        const a = c.nodes[cur]
        ancestors.unshift({
          id: a.id, title: a.title || '未命名',
          memory: a.memory, memoryUpTo: a.memoryUpTo ?? 0,
          messages: [...(c.chats[a.id] ?? [])],
        })
        titles.unshift(a.title || '未命名')
        cur = a.parent
      }
      return { history, ancestors, titles, nodeTitle: c.nodes[nodeId]?.title || '未命名', focusText: c.nodes[nodeId]?.focusText }
    })()
    // 先同步算好 AI 消息索引（不能依赖 commit 的异步 updater 赋值，否则流式 delta 来时索引还没就绪）
    const aiIndex = (canvas.chats[nodeId] ?? []).length + 1
    commit((c) => {
      const msgs = c.chats[nodeId] ?? (c.chats[nodeId] = [])
      msgs.push({ who: 'me', text, ...(images?.length ? { images } : {}), ...(files?.length ? { files } : {}) })
      msgs.push({ who: 'ai', text: '', streaming: true, thinking: thinking ? '' : undefined })
    })
    const updateAi = (mutate: (m: NonNullable<Canvas['chats'][string]>[number]) => void) => {
      if (aiIndex < 0) return
      commit((c) => {
        const m = c.chats[nodeId]?.[aiIndex]
        if (m) mutate(m)
      })
    }

    // 未登录降级 mock
    if (!getExpectedUserId()) {
      const answer = `【离线示例，未调用模型】带着前辈记忆（${snapshot.titles.join(' → ')}）回答「${snapshot.nodeTitle}」：${text}。`
      updateAi((m) => { m.text = answer; m.streaming = false })
      return
    }

    try {
      await api.askStream({
        canvasId: store.currentId, nodeId, question: text,
        nodeTitle: snapshot.nodeTitle, ancestors: snapshot.ancestors, history: snapshot.history,
        focusText: snapshot.focusText, images, thinking: thinking ?? false,
      }, (event) => {
        if (event.type === 'thinking') updateAi((m) => { m.thinking = (m.thinking || '') + event.text })
        else if (event.type === 'delta') updateAi((m) => { m.text += event.text })
        else if (event.type === 'done') {
          updateAi((m) => { m.text = event.text; m.streaming = false })
          if (event.memories?.length) {
            commit((c) => {
              event.memories.forEach((mem) => {
                const n = c.nodes[mem.id]
                if (n) { n.memory = mem.memory; n.memoryUpTo = mem.memoryUpTo }
              })
            })
          }
        } else if (event.type === 'error') {
          updateAi((m) => { m.text = event.message; m.streaming = false })
        }
      })
    } catch {
      updateAi((m) => { m.text = `【离线示例，未调用模型】带着前辈记忆（${snapshot.titles.join(' → ')}）回答「${snapshot.nodeTitle}」：${text}。`; m.streaming = false })
    }
  }, [commit, canvas, store.currentId])

  /** 导入资料第一步：只建资料根节点，AI 不做事 */
  const importMaterial = useCallback((materialName: string, meta = '你导入的资料', sourceMaterialId?: string): string => {
    const rootId = newId('imp')
    commit((c) => {
      c.nodes[rootId] = {
        id: rootId, parent: null, kind: 'root', title: materialName.trim() || '导入资料',
        label: defaultLabel(0, 'root'),
        summary: `资料起点 · ${meta}`, x: 60, y: 300 + Object.keys(c.nodes).length * 10, children: [],
        aiSuggestParent: null,
        ...(sourceMaterialId ? { sourceMaterialId } : {}),
      }
      c.chats[rootId] = [{ who: 'ai', text: `【导入的资料】${materialName}。可以点节点上的「AI 辅助建立节点」来建议一级概念。` }]
    })
    return rootId
  }, [commit])

  /** 颜色白名单，AI 给的颜色非法时用按深度兜底 */
  const safeLabel = (label: { text: string; color: string } | undefined, parentId: string, c: Canvas): NodeLabel => {
    const colors = ['forest', 'sage', 'amber', 'clay', 'blue', 'purple']
    if (label?.text && colors.includes(label.color)) return { text: label.text, color: label.color }
    const d = depthOf(parentId, c.nodes)
    return defaultLabel(d, c.nodes[parentId]?.kind === 'root' ? 'concept' : 'deep')
  }

  /** 把一个节点挂到父节点下（内部工具） */
  const attachNode = (c: Canvas, parentId: string, title: string, label: { text: string; color: string } | undefined, x: number, y: number, summary: string): string => {
    const id = newId('imp')
    const parent = c.nodes[parentId]
    const kind: CanvasNode['kind'] = parent?.kind === 'root' ? 'concept' : 'deep'
    c.nodes[id] = {
      id, parent: parentId, kind, title: title.trim(),
      label: safeLabel(label, parentId, c),
      summary, x, y, children: [], aiSuggestParent: null,
    }
    c.chats[id] = [{ who: 'ai', text: `「${title.trim()}」来自资料结构。` }]
    parent?.children.push(id)
    return id
  }

  /** 导入第二步·推荐路径：AI 标题已预填进输入框，用户改完只建一级节点（label 用 AI 给的） */
  const addSuggestedNodes = useCallback((rootId: string, titles: string[], labels: Array<{ text: string; color: string }>) => {
    commit((c) => {
      const root = c.nodes[rootId]
      if (!root) return
      titles.forEach((title, i) => {
        if (!title.trim()) return
        attachNode(c, rootId, title, labels[i], 380, 120 + i * 95, 'AI 从资料提炼的一级概念 · 你可继续深挖')
      })
    })
  }, [commit])

  /** 导入第二步·一键路径：按 AI 完整层级树建好整张画布 */
  const buildFullTree = useCallback((rootId: string, tree: SuggestTreeNode[]) => {
    commit((c) => {
      const root = c.nodes[rootId]
      if (!root) return
      const walk = (items: SuggestTreeNode[], parentId: string, depth: number, startY: number) => {
        let y = startY
        items.forEach((item) => {
          if (!item.title.trim()) return
          const id = attachNode(
            c, parentId, item.title, item.label,
            60 + depth * 300, y,
            'AI 依据资料结构生成 · 可继续深挖',
          )
          y += 95
          const childCount = walk(item.children ?? [], id, depth + 1, y)
          y += childCount * 95
        })
        return items.filter((i) => i.title.trim()).length
      }
      walk(tree, rootId, 1, 120)
    })
  }, [commit])

  /** AI 导图修正：节点的实际父 != 语义建议父 */
  const detectMisplacement = useCallback((): Misplacement | null => {
    for (const n of Object.values(canvas.nodes)) {
      if (n.aiSuggestParent && n.parent !== n.aiSuggestParent) {
        return {
          id: n.id, from: n.parent as string, to: n.aiSuggestParent, label: n.title,
          fromName: canvas.nodes[n.parent as string]?.title || '未命名',
          toName: canvas.nodes[n.aiSuggestParent]?.title || '未命名',
        }
      }
    }
    return null
  }, [canvas])

  const adoptMisplacement = useCallback((m: Misplacement) => {
    commit((c) => {
      const n = c.nodes[m.id]
      const old = c.nodes[m.from], target = c.nodes[m.to]
      if (!n || !old || !target) return
      old.children = old.children.filter((x) => x !== m.id)
      target.children.push(m.id)
      n.parent = m.to
      n.aiSuggestParent = null
      let depth = 0
      let cursor: string | null = n.parent
      while (cursor) {
        const parent: CanvasNode | undefined = c.nodes[cursor]
        if (!parent) break
        depth++
        cursor = parent.parent
      }
      n.summary = `层级已被 AI 调整 · 继承 ${depth} 代前辈`
    })
  }, [commit])

  /** 本地笔记兜底：根据全部历史消息拼接 */
  const buildNote = useCallback((): string => {
    const rootTitle = Object.values(canvas.nodes).find((n) => n.kind === 'root')?.title || '本次学习'
    let out = `# 学习笔记：${rootTitle}\n\n（离线整理）\n\n`
    for (const n of Object.values(canvas.nodes)) {
      const msgs = canvas.chats[n.id] ?? []
      if (!msgs.length) continue
      out += `## ${n.title || '（未命名）'}\n`
      msgs.forEach((m) => { out += `${m.who === 'me' ? ' - 问：' : ' - 答：'}${m.text.replace(/\n/g, ' ')}\n` })
      out += '\n'
    }
    return out
  }, [canvas])

  /** AI 生成笔记：调后端，失败降级本地拼接 */
  const generateNote = useCallback(async (): Promise<string> => {
    const rootTitle = Object.values(canvas.nodes).find((n) => n.kind === 'root')?.title || '本次学习'
    try {
      if (!getExpectedUserId()) return buildNote()
      const r = await api.buildNote({ canvasId: store.currentId, rootTitle, nodes: canvas.nodes, chats: canvas.chats })
      return r.note
    } catch {
      return buildNote()
    }
  }, [canvas, store.currentId, buildNote])

  /** AI 从资料提炼层级树（一级=最大标题），失败返回 null */
  const fetchSuggestions = useCallback(async (rootId: string): Promise<SuggestTreeNode[] | null> => {
    const root = canvas.nodes[rootId]
    if (!root) return null
    try {
      if (!getExpectedUserId()) return null
      const r = await api.suggestNodes({ canvasId: store.currentId, rootTitle: root.title, nodes: canvas.nodes, materialId: root.sourceMaterialId })
      return r.tree
    } catch {
      return null
    }
  }, [canvas, store.currentId])

  /** AI 导图建议：返回需要换父的节点，失败返回 null */
  const fetchHierarchy = useCallback(async (): Promise<{ id: string; to: string; toName: string; reason: string } | null> => {
    try {
      if (!getExpectedUserId()) return null
      const r = await api.suggestHierarchy({ nodes: canvas.nodes })
      return r.change
    } catch {
      return null
    }
  }, [canvas])

  /** AI 生成知识导图（综合资料+节点+对话+排布） */
  const fetchMindmap = useCallback(async (): Promise<Mindmap | null> => {
    try {
      if (!getExpectedUserId()) return null
      const root = Object.values(canvas.nodes).find((n) => n.kind === 'root')
      const r = await api.buildMindmap({
        canvasId: store.currentId,
        rootTitle: root?.title || canvas.title,
        nodes: canvas.nodes,
        chats: canvas.chats,
      })
      return r
    } catch {
      return null
    }
  }, [canvas, store.currentId])

  /** 保存总结笔记到当前画布 */
  const saveNote = useCallback((text: string) => {
    commit((c) => { c.note = text; c.noteUpdatedAt = Date.now() })
  }, [commit])

  /** 保存 AI 知识导图到当前画布 */
  const saveMindmap = useCallback((graph: Mindmap) => {
    commit((c) => { c.mindmap = graph; c.mindmapUpdatedAt = Date.now() })
  }, [commit])

  /** 拖拽改父子关系：把 nodeId 挂到 newParentId 下；返回 false 表示非法（自挂/挂到自己的后代） */
  const reparentNode = useCallback((nodeId: string, newParentId: string | null): boolean => {
    // 非法校验：不能挂到自己或自己的后代下（防环）
    if (nodeId === newParentId) return false
    let cur = newParentId
    while (cur) {
      if (cur === nodeId) return false
      cur = canvas.nodes[cur]?.parent ?? null
    }
    commit((c) => {
      const n = c.nodes[nodeId]
      if (!n) return
      if (n.parent && c.nodes[n.parent]) {
        c.nodes[n.parent].children = c.nodes[n.parent].children.filter((x) => x !== nodeId)
      }
      if (newParentId && c.nodes[newParentId]) {
        c.nodes[newParentId].children.push(nodeId)
      }
      n.parent = newParentId
      n.aiSuggestParent = null
      let depth = 0
      let p = n.parent
      while (p && c.nodes[p]) { depth++; p = c.nodes[p].parent }
      n.summary = `层级已调整 · 继承 ${depth} 代前辈`
    })
    return true
  }, [commit, canvas])

  /** 统计以 id 为根的子树节点数（含自身），供删除确认提示 */
  const subtreeSize = useCallback((id: string): number => {
    let count = 0
    const walk = (nid: string) => {
      const n = canvas.nodes[nid]
      if (!n) return
      count++
      n.children.forEach(walk)
    }
    walk(id)
    return count
  }, [canvas])

  /** 删除节点及整棵子树（含各节点对话），并从父的 children 摘除 */
  const removeNode = useCallback((id: string) => {
    commit((c) => {
      const target = c.nodes[id]
      if (!target) return
      const ids: string[] = []
      const walk = (nid: string) => {
        const n = c.nodes[nid]
        if (!n) return
        ids.push(nid)
        n.children.forEach(walk)
      }
      walk(id)
      if (target.parent && c.nodes[target.parent]) {
        c.nodes[target.parent].children = c.nodes[target.parent].children.filter((x) => x !== id)
      }
      ids.forEach((nid) => { delete c.nodes[nid]; delete c.chats[nid] })
    })
  }, [commit])

  /** 视图位置变更（拖拽节点 / 平移 / 缩放后存档） */
  const setView = useCallback((view: Canvas['view']) => commit((c) => { c.view = view }), [commit])
  const moveNode = useCallback((id: string, x: number, y: number) => commit((c) => {
    const n = c.nodes[id]
    if (n) { n.x = x; n.y = y }
  }), [commit])

  return {
    store, canvas, ancestors, unnamedConcepts,
    addDeepNode, editNode, sendMessage, importMaterial, addSuggestedNodes, buildFullTree,
    detectMisplacement, adoptMisplacement, buildNote, generateNote, fetchSuggestions, fetchHierarchy, fetchMindmap,
    saveNote, saveMindmap, reparentNode, pullLibrary, syncStatus, retrySync,
    addCanvas, switchCanvas, removeCanvas, setView, moveNode, setInteracting,
    removeNode, subtreeSize,
  }
}
