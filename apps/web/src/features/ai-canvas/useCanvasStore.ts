/**
 * AI 画布状态与编排核心（批次 01–02 升级版）：
 * - 统一编解码与单画布串行远端同步（含 revision 乐观锁与 409 冲突处理）
 * - 命令事务 + 每画布独立 Undo/Redo 历史栈
 * - 精确归属的 SSE 流式任务管理（防跨画布串写、支持停止与重试）
 * - 修复「新建深挖节点」初始问题改为真实调用 AI
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import type { Mindmap } from '../../api/aiCanvas'
import { getExpectedUserId } from '../../api/http'
import { createCanvas, hasLocalStore, loadStore, newId, saveLocalView, saveStore } from './storage'
import {
  clearPending,
  deleteRemote,
  hasConflict,
  pending,
  pullLibrary,
  pullRemote,
  pushNewCanvas,
  pushRemote,
  resumeConflictQueue,
} from './remoteSync'
import { defaultLabel, type CanvasNodeDisplay, type NodeLabel } from './types'
import type { Canvas, CanvasNode, ChatMessage, SuggestTreeNode } from './types'
import { canReparent, dedupeSubtreeRoots, getAncestors, getSubtreeIds } from './domain/graph'
import type { CanvasCommand, NodePositionPatch } from './domain/commands'
import { CanvasHistoryManager } from './domain/history'

function depthOf(parentId: string | null, nodes: Record<string, CanvasNode>): number {
  let d = 0
  let cur = parentId
  const visited = new Set<string>()
  while (cur && nodes[cur] && !visited.has(cur)) {
    visited.add(cur)
    d++
    cur = nodes[cur].parent
  }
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

interface ActiveRun {
  controller: AbortController
  requestId: string
  owner: string | null | undefined
  canvasId: string
  nodeId: string
  aiMsgId: string
}

// A server acknowledgement and a viewport change both create new objects.
// Neither is an edit. Compare immutable business fields, including updatedAt.
function sameContent(before: Canvas, after: Canvas): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)] as (keyof Canvas)[])
  keys.delete('revision')
  keys.delete('view')
  return [...keys].every(key => before[key] === after[key])
}

export function useCanvasStore() {
  const [store, setStore] = useState(loadStore)
  const [owner] = useState(getExpectedUserId)
  const [syncStatus, setSyncStatus] = useState<string | { message: string; deleteTarget: Canvas | null }>(
    owner ? '正在读取画布…' : '本机模式',
  )
  const [conflicts, setConflicts] = useState(() => new Set<string>())
  const syncConflict = conflicts.has(store.currentId) || hasConflict(store.currentId)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [runningNodeIds, setRunningNodeIds] = useState<string[]>([])

  const canvas = store.canvases.find((c) => c.id === store.currentId) ?? store.canvases[0]
  const initial = useRef(store)
  const [hasCachedStore] = useState(hasLocalStore)
  const previous = useRef(store)
  const storeRef = useRef(store)
  storeRef.current = store
  const suspendedRef = useRef(false)
  const remoteSnapshots = useRef(new WeakSet<Canvas>())
  const deleting = useRef(new Set<string>())
  const hydrated = useRef<typeof store | null>(null)
  const creating = useRef(new Set<string>())
  const historyRef = useRef(new CanvasHistoryManager(50))
  const activeRunsRef = useRef(new Map<string, ActiveRun>())

  const syncRunningIds = useCallback(() => {
    const ids: string[] = []
    const cid = storeRef.current.currentId
    for (const run of activeRunsRef.current.values()) {
      if (run.canvasId === cid) ids.push(run.nodeId)
    }
    setRunningNodeIds(ids)
  }, [])

  // 卸载或切号时中止所有在途流式任务
  useEffect(() => {
    const runs = activeRunsRef.current
    return () => {
      for (const run of runs.values()) run.controller.abort()
      runs.clear()
    }
  }, [])

  const createRemote = useCallback(async (created: Canvas) => {
    if (!owner || owner !== getExpectedUserId()) return
    if (creating.current.has(created.id)) return
    creating.current.add(created.id)
    const remote = await pushNewCanvas(created)
    creating.current.delete(created.id)
    if (owner !== getExpectedUserId()) return
    if (!remote) {
      setSyncStatus('创建云端副本失败')
      return
    }
    if (!storeRef.current.canvases.some((c) => c.id === created.id)) {
      // 若创建返回前用户已在本地删除，清理新建远端记录
      const result = await deleteRemote(remote.id, remote.revision)
      if (!result.ok && owner === getExpectedUserId()) {
        setSyncStatus({ message: '删除失败，请重新载入云端画布', deleteTarget: null })
      }
      return
    }
    historyRef.current.renameKey(created.id, remote.id)
    setStore((prev) => ({
      currentId: prev.currentId === created.id ? remote.id : prev.currentId,
      canvases: prev.canvases.map((c) => {
        if (c.id !== created.id) return c
        const saved = { ...c, id: remote.id, revision: remote.revision }
        if (sameContent(c, created)) remoteSnapshots.current.add(saved)
        return saved
      }),
    }))
  }, [owner])

  useEffect(() => {
    if (!owner) return
    let alive = true
    void pullRemote().then((remote) => {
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
      const localOnly = local.canvases.filter(
        (c) => (pending(c.id) || (hasCachedStore && c.id.startsWith('local-'))) && !remote.canvases.some((r) => r.id === c.id),
      )
      const canvases = [
        ...localOnly,
        ...remote.canvases.map((r) => (pending(r.id) ? local.canvases.find((c) => c.id === r.id) ?? r : r)),
      ]
      const currentId = canvases.some((c) => c.id === local.currentId) ? local.currentId : remote.currentId
      const next = { currentId, canvases }
      hydrated.current = next
      setStore(next)
      setSyncStatus('已同步')
    })
    return () => { alive = false }
  }, [owner, createRemote, hasCachedStore])

  const persist = useCallback((s: typeof store) => {
    if (owner !== getExpectedUserId() || previous.current === s) return
    const old = previous.current
    previous.current = s
    const stored = saveStore(s)
    const current = s.canvases.find((c) => c.id === s.currentId)
    if (!current) return
    if (!stored) setSyncStatus('本机存储空间不足，暂存内存中')
    else if (!owner) setSyncStatus('已保存到本机')
    else setSyncStatus((current.id.startsWith('local-') || pending(current.id)) ? '有未同步更改' : '本机已保存')
    if (!owner || hydrated.current === s) return

    const byId = new Map(old.canvases.map(item => [item.id, item]))
    for (const c of s.canvases) {
      const before = byId.get(c.id)
      if (before === c || remoteSnapshots.current.has(c) || (before && sameContent(before, c))) continue
      if (c.readOnlyReason) continue
      if (stored && c === current) setSyncStatus('正在同步…')
      if (c.id.startsWith('local-')) {
        void createRemote(c)
        continue
      }
      pushRemote(c, (ok, meta) => {
        if (owner !== getExpectedUserId()) return
        if (meta?.conflict) {
          setConflicts(prev => new Set(prev).add(c.id))
          if (storeRef.current.currentId === c.id) setSyncStatus('检测到版本冲突')
          return
        }
        if (ok && typeof meta?.revision === 'number') {
          setStore((prev) => ({
            ...prev,
            canvases: prev.canvases.map((item) =>
              item.id === c.id && (item.revision ?? 0) < meta.revision! ? { ...item, revision: meta.revision } : item,
            ),
          }))
        }
        const latest = storeRef.current
        if (stored && latest.currentId === c.id) {
          setSyncStatus(ok ? '已同步' : '本机已保存，未同步')
        }
      })
    }
  }, [owner, createRemote])

  /** 冲突恢复方式 1：把当前本地改动另存为新画布，保留双方版本 */
  const saveConflictAsCopy = useCallback(() => {
    const cur = storeRef.current.canvases.find((c) => c.id === storeRef.current.currentId)
    if (!cur) return
    const copy: Canvas = {
      ...cur,
      id: newId('local-'),
      title: `${cur.title}（冲突副本）`,
      revision: undefined,
      clientCreateId: newId('ccid-'),
      updatedAt: Date.now(),
    }
    setStore((prev) => ({ currentId: copy.id, canvases: [copy, ...prev.canvases] }))
  }, [])

  /** 冲突恢复方式 2：重新拉取远端最新版本 */
  const reloadFromRemote = useCallback(async () => {
    if (!owner || owner !== getExpectedUserId()) return
    const cid = storeRef.current.currentId
    const original = storeRef.current.canvases.find(c => c.id === cid)
    const remote = await pullRemote()
    if (owner !== getExpectedUserId() || storeRef.current.currentId !== cid) return
    const replacement = remote?.canvases.find(c => c.id === cid)
    if (!replacement || !original || storeRef.current.canvases.find(c => c.id === cid) !== original) {
      setSyncStatus('重新加载失败，已保留本机修改')
      return
    }
    remoteSnapshots.current.add(replacement)
    clearPending(cid)
    resumeConflictQueue(cid)
    historyRef.current.clear(cid)
    setHistoryVersion((v) => v + 1)
    setConflicts(prev => new Set([...prev].filter(id => id !== cid)))
    setStore(prev => ({ ...prev, canvases: prev.canvases.map(c => c === original ? replacement : c) }))
    setSyncStatus('已同步远端版本')
  }, [owner])

  const setInteracting = useCallback((active: boolean) => {
    const was = suspendedRef.current
    suspendedRef.current = active
    if (was && !active) persist(storeRef.current)
  }, [persist])

  useEffect(() => {
    if (suspendedRef.current) return
    persist(store)
  }, [store, persist])

  /** 非历史类原地变更（如流式追加 delta、保存笔记/导图等） */
  const commit = useCallback((mutate: (c: Canvas) => void, targetCanvasId?: string) => {
    setStore((prev) => {
      const cid = targetCanvasId ?? prev.currentId
      let changed = false
      const canvases = prev.canvases.map((c) => {
        if (c.id !== cid) return c
        changed = true
        const next: Canvas = {
          ...c,
          nodes: { ...c.nodes },
          chats: Object.fromEntries(Object.entries(c.chats).map(([k, msgs]) => [k, [...msgs]])),
          view: { ...c.view },
          updatedAt: Date.now(),
        }
        mutate(next)
        return next
      })
      return changed ? { ...prev, canvases } : prev
    })
  }, [])

  /** 走命令事务引擎（支持 Undo/Redo，无变化不入栈） */
  const dispatchCommand = useCallback((cmd: CanvasCommand, label?: string): boolean => {
    let didChange = false
    setStore((prev) => {
      const canvases = prev.canvases.map((c) => {
        if (c.id !== prev.currentId) return c
        const res = historyRef.current.execute(c, cmd, label)
        if (!res.changed) return c
        didChange = true
        return res.next
      })
      return didChange ? { ...prev, canvases } : prev
    })
    if (didChange) setHistoryVersion((v) => v + 1)
    return didChange
  }, [])

  const undo = useCallback((): string | null => {
    let undoneLabel: string | null = null
    let didChange = false
    setStore((prev) => {
      const canvases = prev.canvases.map((c) => {
        if (c.id !== prev.currentId) return c
        const res = historyRef.current.undo(c)
        if (!res.changed) return c
        didChange = true
        undoneLabel = res.label ?? '操作'
        return res.next
      })
      return didChange ? { ...prev, canvases } : prev
    })
    if (didChange) setHistoryVersion((v) => v + 1)
    return undoneLabel
  }, [])

  const redo = useCallback((): string | null => {
    let redoneLabel: string | null = null
    let didChange = false
    setStore((prev) => {
      const canvases = prev.canvases.map((c) => {
        if (c.id !== prev.currentId) return c
        const res = historyRef.current.redo(c)
        if (!res.changed) return c
        didChange = true
        redoneLabel = res.label ?? '操作'
        return res.next
      })
      return didChange ? { ...prev, canvases } : prev
    })
    if (didChange) setHistoryVersion((v) => v + 1)
    return redoneLabel
  }, [])

  // historyVersion 用于触发 canUndo / canRedo 重新计算
  void historyVersion
  const canUndo = historyRef.current.canUndo(canvas.id)
  const canRedo = historyRef.current.canRedo(canvas.id)

  const switchCanvas = useCallback((id: string) => {
    setStore((prev) => {
      if (id === prev.currentId) return prev
      return { ...prev, currentId: id }
    })
    setTimeout(syncRunningIds, 0)
  }, [syncRunningIds])

  const addCanvas = useCallback(() => {
    const created = createCanvas()
    setStore((prev) => ({ currentId: created.id, canvases: [created, ...prev.canvases] }))
  }, [])

  const renameCanvas = useCallback((title: string) => {
    dispatchCommand({ type: 'RenameCanvas', title }, '重命名画布')
  }, [dispatchCommand])

  const removeCanvas = useCallback(async (id: string) => {
    if (owner !== getExpectedUserId() || deleting.current.size || storeRef.current.canvases.length <= 1) return
    const target = storeRef.current.canvases.find(c => c.id === id)
    if (!target) return
    if (!id.startsWith('local-') && owner) {
      deleting.current.add(id)
      const result = await deleteRemote(id, target.revision)
      deleting.current.delete(id)
      if (owner !== getExpectedUserId()) return
      if (!result.ok) {
        if (result.conflict) {
          setConflicts(prev => new Set(prev).add(id))
          setSyncStatus({ message: '删除失败，画布版本冲突', deleteTarget: null })
        } else {
          setSyncStatus({ message: `删除失败，重试将删除「${target.title}」`, deleteTarget: target })
        }
        return
      }
    }
    // 中止该画布上的在途流
    for (const [key, run] of activeRunsRef.current.entries()) {
      if (run.canvasId === id) {
        run.controller.abort()
        activeRunsRef.current.delete(key)
      }
    }
    const latest = storeRef.current.canvases.find(c => c.id === id)
    if (latest && !sameContent(target, latest)) {
      // DELETE succeeded for the old version. Keep edits made after confirmation.
      const copyId = newId('local-')
      const clientCreateId = newId('ccid-')
      historyRef.current.renameKey(id, copyId)
      setStore(prev => ({
        currentId: prev.currentId === id ? copyId : prev.currentId,
        canvases: prev.canvases.map(c => c.id === id ? { ...c, id: copyId, revision: undefined, clientCreateId } : c),
      }))
      return
    }
    historyRef.current.clear(id)
    setStore((prev) => {
      if (prev.canvases.length <= 1) return prev
      const canvases = prev.canvases.filter((c) => c.id !== id)
      const currentId = id === prev.currentId ? canvases[0].id : prev.currentId
      return { currentId, canvases }
    })
    setHistoryVersion((v) => v + 1)
  }, [owner])

  const retrySync = useCallback(() => {
    if (owner !== getExpectedUserId()) return
    if (typeof syncStatus !== 'string') {
      const target = syncStatus.deleteTarget
      if (target && storeRef.current.canvases.includes(target)) void removeCanvas(target.id)
      else setSyncStatus('请在画布列表中重新确认删除')
      return
    }
    if (hasConflict(storeRef.current.currentId)) return
    setStore((prev) => ({
      ...prev,
      canvases: prev.canvases.map((c) => (c.id === prev.currentId ? { ...c, updatedAt: Math.max(Date.now(), c.updatedAt + 1) } : c)),
    }))
  }, [owner, removeCanvas, syncStatus])

  /** 祖先链（祖宗 → 父亲，带 visited 防环） */
  const ancestors = useCallback((id: string): CanvasNode[] => getAncestors(canvas.nodes, id), [canvas])

  const unnamedConcepts = useCallback(
    (): CanvasNode[] => Object.values(canvas.nodes).filter((n) => n.kind !== 'root' && !n.title.trim()),
    [canvas],
  )

  /** 中止指定节点的流式生成 */
  const stopGeneration = useCallback((nodeId: string) => {
    const cid = storeRef.current.currentId
    const runKey = `${cid}:${nodeId}`
    const run = activeRunsRef.current.get(runKey)
    if (!run) return
    run.controller.abort()
    activeRunsRef.current.delete(runKey)
    syncRunningIds()
    commit((c) => {
      const list = c.chats[nodeId]
      const msg = list?.find((m) => m.id === run.aiMsgId)
      if (msg) {
        msg.streaming = false
        msg.status = 'stopped'
      }
    }, cid)
  }, [commit, syncRunningIds])

  /** 节点内发送一条消息：带前辈摘要继承链（增量补齐）+ 可选图片 + 精确归属防串写 */
  const sendMessage = useCallback(async (
    nodeId: string,
    text: string,
    images?: string[],
    thinking?: boolean,
    files?: Array<{ name: string; size: number }>,
    options?: { reuseLastUserMessage?: boolean },
  ) => {
    const startOwner = getExpectedUserId()
    const targetCanvas = storeRef.current.canvases.find((c) => c.id === storeRef.current.currentId)
    if (!targetCanvas || !targetCanvas.nodes[nodeId]) return
    const targetCanvasId = targetCanvas.id
    const runKey = `${targetCanvasId}:${nodeId}`

    // 每节点只允许一个活跃生成任务，先中止旧任务
    const prevRun = activeRunsRef.current.get(runKey)
    if (prevRun) {
      prevRun.controller.abort()
      activeRunsRef.current.delete(runKey)
    }

    const chain = getAncestors(targetCanvas.nodes, nodeId)
    const ancestorPayload = chain.map((a) => ({
      id: a.id,
      title: a.title || '未命名',
      memory: a.memory,
      memoryUpTo: a.memoryUpTo ?? 0,
      messages: (targetCanvas.chats[a.id] ?? [])
        .filter((m) => m.status !== 'failed' && !m.streaming)
        .map((m) => ({ who: m.who, text: m.text })),
    }))
    const historyPayload = (targetCanvas.chats[nodeId] ?? [])
      .filter((m) => m.status !== 'failed' && !m.streaming)
      .map((m) => ({ who: m.who, text: m.text, images: m.images }))
    const nodeTitle = targetCanvas.nodes[nodeId]?.title || '未命名'
    const focusText = targetCanvas.nodes[nodeId]?.focusText
    const titles = chain.map((a) => a.title || '未命名')

    const requestId = newId('req-')
    const userMsgId = newId('msg-u-')
    const aiMsgId = newId('msg-a-')
    const controller = new AbortController()
    activeRunsRef.current.set(runKey, {
      controller,
      requestId,
      owner: startOwner,
      canvasId: targetCanvasId,
      nodeId,
      aiMsgId,
    })
    syncRunningIds()

    commit((c) => {
      const msgs = c.chats[nodeId] ?? (c.chats[nodeId] = [])
      if (!options?.reuseLastUserMessage) {
        msgs.push({
          id: userMsgId,
          requestId,
          who: 'me',
          text,
          status: 'done',
          ...(images?.length ? { images } : {}),
          ...(files?.length ? { files } : {}),
        })
      }
      msgs.push({
        id: aiMsgId,
        requestId,
        who: 'ai',
        text: '',
        streaming: true,
        status: thinking ? 'thinking' : 'answering',
        thinking: thinking ? '' : undefined,
      })
    }, targetCanvasId)

    const isStillValid = () => {
      const curRun = activeRunsRef.current.get(runKey)
      return Boolean(curRun && curRun.requestId === requestId && getExpectedUserId() === startOwner && !controller.signal.aborted)
    }

    const updateAi = (mutate: (m: ChatMessage) => void) => {
      if (!isStillValid()) return
      commit((c) => {
        if (!c.nodes[nodeId]) return
        const m = c.chats[nodeId]?.find((item) => item.id === aiMsgId && item.requestId === requestId)
        if (m) mutate(m)
      }, targetCanvasId)
    }

    const finishRun = () => {
      const curRun = activeRunsRef.current.get(runKey)
      if (curRun?.requestId === requestId) {
        activeRunsRef.current.delete(runKey)
        syncRunningIds()
      }
    }

    // 未登录本机体验模式
    if (!startOwner) {
      const answer = `【本机离线模式，未连接模型】当前已继承前辈（${titles.join(' → ') || '无'}），围绕「${nodeTitle}」的问题已记录：${text}。登录后即可调用 AI 实时生成。`
      updateAi((m) => { m.text = answer; m.streaming = false; m.status = 'done' })
      finishRun()
      return
    }

    let gotDone = false
    try {
      await api.askStream(
        {
          canvasId: targetCanvasId,
          nodeId,
          question: text,
          nodeTitle,
          ancestors: ancestorPayload,
          history: historyPayload,
          focusText,
          images,
          thinking: thinking ?? false,
        },
        (event) => {
          if (!isStillValid()) return
          if (event.type === 'thinking') {
            updateAi((m) => { m.status = 'thinking'; m.thinking = (m.thinking || '') + event.text })
          } else if (event.type === 'delta') {
            updateAi((m) => { m.status = 'answering'; m.text += event.text })
          } else if (event.type === 'done') {
            gotDone = true
            updateAi((m) => { m.text = event.text; m.streaming = false; m.status = 'done'; m.errorText = undefined })
            if (event.memories?.length) {
              commit((c) => {
                event.memories.forEach((mem) => {
                  const n = c.nodes[mem.id]
                  if (n && (n.memoryUpTo ?? 0) <= mem.memoryUpTo) {
                    n.memory = mem.memory
                    n.memoryUpTo = mem.memoryUpTo
                  }
                })
              }, targetCanvasId)
            }
          } else if (event.type === 'error') {
            gotDone = true
            updateAi((m) => {
              m.streaming = false
              m.status = 'failed'
              m.errorText = event.message || '模型返回错误'
            })
          }
        },
        controller.signal,
      )
      if (!gotDone && isStillValid()) {
        updateAi((m) => {
          m.streaming = false
          m.status = 'stopped'
          m.errorText = '流式连接意外中断，已保留已生成内容'
        })
      }
    } catch (err) {
      if (controller.signal.aborted) return
      const msg = err instanceof Error ? err.message : '网络请求失败'
      updateAi((m) => {
        m.streaming = false
        m.status = 'failed'
        m.errorText = msg
      })
    } finally {
      finishRun()
    }
  }, [commit, syncRunningIds])

  /** 重试指定节点最后一条失败/中断的提问（复用原问题，不重复插入） */
  const retryLastMessage = useCallback(async (nodeId: string, thinking?: boolean) => {
    const msgs = canvas.chats[nodeId] ?? []
    let lastUserIdx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].who === 'me') { lastUserIdx = i; break }
    }
    if (lastUserIdx < 0) return
    const userMsg = msgs[lastUserIdx]
    await sendMessage(nodeId, userMsg.text, userMsg.images, thinking, userMsg.files, { reuseLastUserMessage: true })
  }, [canvas.chats, sendMessage])

  /** 手动新建子节点（支持撤销 + 填写初始问题后真实触发 AI 问答） */
  const addDeepNode = useCallback((parentId: string, title: string, question: string, focusText?: string, posOverride?: { x: number; y: number }): string => {
    const cur = storeRef.current.canvases.find((c) => c.id === storeRef.current.currentId)
    const p = cur?.nodes[parentId]
    const id = newId('n')
    if (!cur || !p) return id

    const chain = [...getAncestors(cur.nodes, parentId), p]
    const kind: CanvasNode['kind'] = p.kind === 'root' ? 'concept' : 'deep'
    const x = posOverride?.x ?? p.x + 340
    const y = posOverride?.y ?? p.y + p.children.length * 175 - 40
    const node: CanvasNode = {
      id,
      parent: parentId,
      kind,
      role: 'topic',
      title: title.trim(),
      label: defaultLabel(depthOf(parentId, cur.nodes), kind),
      summary: title.trim() ? `继承 ${chain.length} 代前辈记忆` : '尚未命名',
      x,
      y,
      children: [],
      aiSuggestParent: null,
      ...(focusText?.trim() ? { focusText: focusText.trim() } : {}),
    }

    dispatchCommand({ type: 'AddNodes', nodes: [node], chats: { [id]: [] } }, '新建子节点')

    // 若用户填写了初始问题，异步发起真实 AI 问答（替代旧版假回复）
    const q = question.trim()
    if (q) {
      setTimeout(() => { void sendMessage(id, q) }, 0)
    }
    return id
  }, [dispatchCommand, sendMessage])

  /** 编辑标题与标签（可撤销） */
  const editNode = useCallback((id: string, title: string, label: NodeLabel) => {
    const n = canvas.nodes[id]
    if (!n) return
    let summary = n.summary
    if (n.kind !== 'root') {
      const depth = depthOf(n.parent, canvas.nodes)
      summary = title.trim() ? `节点 · 继承 ${depth} 代前辈记忆` : '尚未命名'
    }
    dispatchCommand({ type: 'EditNode', id, title, label, summary }, '编辑节点')
  }, [canvas.nodes, dispatchCommand])

  const setNodeDisplay = useCallback((ids: string[], display: CanvasNodeDisplay) => {
    dispatchCommand({ type: 'SetDisplay', ids, display }, display === 'compact' ? '收起卡片' : '展开卡片')
  }, [dispatchCommand])

  const toggleAllNodesDisplay = useCallback(() => {
    const all = Object.values(canvas.nodes)
    if (!all.length) return
    const allCompact = all.every((n) => n.display === 'compact')
    dispatchCommand(
      { type: 'SetDisplay', ids: all.map((n) => n.id), display: allCompact ? 'summary' : 'compact' },
      allCompact ? '全部展开卡片' : '全部收起卡片',
    )
  }, [canvas.nodes, dispatchCommand])

  const toggleNodeCollapsed = useCallback((id: string) => {
    const n = canvas.nodes[id]
    if (!n || !n.children.length) return
    dispatchCommand({ type: 'SetCollapsed', id, collapsed: !n.collapsed }, n.collapsed ? '展开分支' : '折叠分支')
  }, [canvas.nodes, dispatchCommand])

  /** 导入资料第一步：只建资料根节点（可撤销） */
  const importMaterial = useCallback((materialName: string, meta = '你导入的资料', sourceMaterialId?: string): string => {
    const rootId = newId('imp')
    const count = Object.keys(storeRef.current.canvases.find((c) => c.id === storeRef.current.currentId)?.nodes ?? {}).length
    const node: CanvasNode = {
      id: rootId,
      parent: null,
      kind: 'root',
      role: 'material',
      title: materialName.trim() || '导入资料',
      label: defaultLabel(0, 'root'),
      summary: `资料起点 · ${meta}`,
      x: 80,
      y: 120 + count * 190,
      children: [],
      aiSuggestParent: null,
      ...(sourceMaterialId ? { sourceMaterialId } : {}),
    }
    dispatchCommand(
      {
        type: 'AddNodes',
        nodes: [node],
        chats: {
          [rootId]: [{
            id: newId('msg-a-'),
            who: 'ai',
            text: `【导入的资料】${materialName}。可以点节点上的「AI 辅助建立节点」来建议一级概念。`,
            status: 'done',
          }],
        },
      },
      '导入资料',
    )
    return rootId
  }, [dispatchCommand])

  const safeLabel = (label: { text: string; color: string } | undefined, parentId: string, nodes: Record<string, CanvasNode>): NodeLabel => {
    const colors = ['forest', 'sage', 'amber', 'clay', 'blue', 'purple']
    if (label?.text && colors.includes(label.color)) return { text: label.text, color: label.color }
    const d = depthOf(parentId, nodes)
    return defaultLabel(d, nodes[parentId]?.kind === 'root' ? 'concept' : 'deep')
  }

  /** 导入第二步·推荐路径：只建一级节点（可一次撤销） */
  const addSuggestedNodes = useCallback((rootId: string, titles: string[], labels: Array<{ text: string; color: string }>) => {
    const root = canvas.nodes[rootId]
    if (!root) return
    const nodesToAdd: CanvasNode[] = []
    const chatsToAdd: Record<string, ChatMessage[]> = {}
    const tempNodes: Record<string, CanvasNode> = { ...canvas.nodes }
    titles.forEach((title, i) => {
      if (!title.trim()) return
      const id = newId('imp')
      const n: CanvasNode = {
        id,
        parent: rootId,
        kind: 'concept',
        role: 'topic',
        title: title.trim(),
        label: safeLabel(labels[i], rootId, tempNodes),
        summary: 'AI 从资料提炼的一级概念 · 你可继续深挖',
        x: root.x + 340,
        y: root.y - 60 + i * 160,
        children: [],
        aiSuggestParent: null,
      }
      tempNodes[id] = n
      nodesToAdd.push(n)
      chatsToAdd[id] = [{ id: newId('msg-a-'), who: 'ai', text: `「${title.trim()}」来自资料结构。`, status: 'done' }]
    })
    if (nodesToAdd.length) {
      dispatchCommand({ type: 'AddNodes', nodes: nodesToAdd, chats: chatsToAdd }, '采纳 AI 建议节点')
    }
  }, [canvas.nodes, dispatchCommand])

  /** 导入第二步·一键路径：按 AI 完整层级树建好整张画布（可一次撤销） */
  const buildFullTree = useCallback((rootId: string, tree: SuggestTreeNode[]) => {
    const root = canvas.nodes[rootId]
    if (!root) return
    const nodesToAdd: CanvasNode[] = []
    const chatsToAdd: Record<string, ChatMessage[]> = {}
    const tempNodes: Record<string, CanvasNode> = { ...canvas.nodes }

    const walk = (items: SuggestTreeNode[], parentId: string, depth: number, startY: number): number => {
      let y = startY
      let placed = 0
      for (const item of items) {
        if (!item.title.trim()) continue
        const id = newId('imp')
        const kind: CanvasNode['kind'] = depth === 1 ? 'concept' : 'deep'
        const n: CanvasNode = {
          id,
          parent: parentId,
          kind,
          role: 'topic',
          title: item.title.trim(),
          label: safeLabel(item.label, parentId, tempNodes),
          summary: 'AI 依据资料结构生成 · 可继续深挖',
          x: root.x + depth * 320,
          y,
          children: [],
          aiSuggestParent: null,
        }
        tempNodes[id] = n
        nodesToAdd.push(n)
        chatsToAdd[id] = [{ id: newId('msg-a-'), who: 'ai', text: `「${item.title.trim()}」来自资料结构。`, status: 'done' }]
        y += 140
        placed++
        const childCount = walk(item.children ?? [], id, depth + 1, y)
        y += childCount * 140
        placed += childCount
      }
      return placed
    }
    walk(tree, rootId, 1, Math.max(80, root.y - 80))
    if (nodesToAdd.length) {
      dispatchCommand({ type: 'AddNodes', nodes: nodesToAdd, chats: chatsToAdd }, '一键生成知识树')
    }
  }, [canvas.nodes, dispatchCommand])

  const detectMisplacement = useCallback((): Misplacement | null => {
    for (const n of Object.values(canvas.nodes)) {
      if (n.aiSuggestParent && n.parent !== n.aiSuggestParent) {
        return {
          id: n.id,
          from: n.parent as string,
          to: n.aiSuggestParent,
          label: n.title,
          fromName: canvas.nodes[n.parent as string]?.title || '未命名',
          toName: canvas.nodes[n.aiSuggestParent]?.title || '未命名',
        }
      }
    }
    return null
  }, [canvas])

  const adoptMisplacement = useCallback((m: Misplacement) => {
    dispatchCommand({ type: 'Reparent', id: m.id, newParentId: m.to }, '采纳层级建议')
  }, [dispatchCommand])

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

  const fetchHierarchy = useCallback(async (): Promise<{ id: string; to: string; toName: string; reason: string } | null> => {
    try {
      if (!getExpectedUserId()) return null
      const r = await api.suggestHierarchy({ nodes: canvas.nodes })
      return r.change
    } catch {
      return null
    }
  }, [canvas])

  const fetchMindmap = useCallback(async (): Promise<Mindmap | null> => {
    try {
      if (!getExpectedUserId()) return null
      const root = Object.values(canvas.nodes).find((n) => n.kind === 'root')
      return await api.buildMindmap({
        canvasId: store.currentId,
        rootTitle: root?.title || canvas.title,
        nodes: canvas.nodes,
        chats: canvas.chats,
      })
    } catch {
      return null
    }
  }, [canvas, store.currentId])

  const saveNote = useCallback((text: string) => {
    commit((c) => { c.note = text; c.noteUpdatedAt = Date.now() })
  }, [commit])

  const saveMindmap = useCallback((graph: Mindmap) => {
    commit((c) => { c.mindmap = graph; c.mindmapUpdatedAt = Date.now() })
  }, [commit])

  const reparentNode = useCallback((nodeId: string, newParentId: string | null): boolean => {
    if (!canReparent(canvas.nodes, nodeId, newParentId)) return false
    return dispatchCommand({ type: 'Reparent', id: nodeId, newParentId }, '调整父节点')
  }, [canvas.nodes, dispatchCommand])

  const subtreeSize = useCallback((id: string): number => getSubtreeIds(canvas.nodes, id).length, [canvas.nodes])

  const subtreeStats = useCallback((ids: string[]): { nodeCount: number; messageCount: number } => {
    const roots = dedupeSubtreeRoots(canvas.nodes, ids)
    const allIds = new Set<string>()
    for (const rid of roots) {
      for (const sid of getSubtreeIds(canvas.nodes, rid)) allIds.add(sid)
    }
    let messageCount = 0
    for (const sid of allIds) {
      messageCount += (canvas.chats[sid] ?? []).length
    }
    return { nodeCount: allIds.size, messageCount }
  }, [canvas.nodes, canvas.chats])

  const removeNodes = useCallback((rootIds: string[]) => {
    const cid = storeRef.current.currentId
    const roots = dedupeSubtreeRoots(canvas.nodes, rootIds)
    for (const rid of roots) {
      for (const sid of getSubtreeIds(canvas.nodes, rid)) {
        const runKey = `${cid}:${sid}`
        const run = activeRunsRef.current.get(runKey)
        if (run) {
          run.controller.abort()
          activeRunsRef.current.delete(runKey)
        }
      }
    }
    syncRunningIds()
    dispatchCommand({ type: 'RemoveSubtrees', rootIds: roots }, '删除子树')
  }, [canvas.nodes, dispatchCommand, syncRunningIds])

  const removeNode = useCallback((id: string) => removeNodes([id]), [removeNodes])

  /** 本机视口变更：只更新本机 view 缓存，不触发远端内容写入冲突 */
  const setView = useCallback((view: Canvas['view']) => {
    const cid = storeRef.current.currentId
    saveLocalView(cid, view)
    setStore((prev) => ({
      ...prev,
      canvases: prev.canvases.map((c) => (c.id === prev.currentId ? { ...c, view: { ...view } } : c)),
    }))
  }, [])

  /** 批量移动节点（一次拖动/整理记一步历史） */
  const moveNodes = useCallback((patches: NodePositionPatch[], label = '移动节点') => {
    dispatchCommand({ type: 'MoveNodes', patches }, label)
  }, [dispatchCommand])

  const moveNode = useCallback((id: string, x: number, y: number) => {
    dispatchCommand({ type: 'MoveNodes', patches: [{ id, x, y }] }, '移动节点')
  }, [dispatchCommand])

  const isNodeRunning = useCallback((nodeId: string) => runningNodeIds.includes(nodeId), [runningNodeIds])

  return {
    store,
    canvas,
    ancestors,
    unnamedConcepts,
    addDeepNode,
    editNode,
    sendMessage,
    stopGeneration,
    retryLastMessage,
    isNodeRunning,
    runningNodeIds,
    importMaterial,
    addSuggestedNodes,
    buildFullTree,
    detectMisplacement,
    adoptMisplacement,
    buildNote,
    generateNote,
    fetchSuggestions,
    fetchHierarchy,
    fetchMindmap,
    saveNote,
    saveMindmap,
    reparentNode,
    pullLibrary,
    syncStatus: typeof syncStatus === 'string' ? syncStatus : syncStatus.message,
    syncConflict,
    retrySync,
    saveConflictAsCopy,
    reloadFromRemote,
    addCanvas,
    renameCanvas,
    switchCanvas,
    removeCanvas,
    setView,
    moveNode,
    moveNodes,
    setInteracting,
    removeNode,
    removeNodes,
    subtreeSize,
    subtreeStats,
    setNodeDisplay,
    toggleAllNodesDisplay,
    toggleNodeCollapsed,
    dispatchCommand,
    undo,
    redo,
    canUndo,
    canRedo,
  }
}
