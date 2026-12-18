import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { api } from '../../api'
import type { ConversationOwnership } from '../../api/conversations'
import { streamAgentMessage, type AgentDeltaEvent, type AgentErrorEvent, type AgentFinalEvent, type AgentNoticeEvent, type AgentNotebookContext, type AgentReadingContext, type AgentScope, type AgentStatusEvent, type AgentStepEvent, type AgentSuggestion, type AgentThinkingEvent, type AgentVerification } from '../../api/agent'
import type { Conversation, ConversationMessage } from '../../types'
import { TEACHER_PERSONA, teacherPersonaMeta } from '../persona/personas'

/**
 * 答疑的唯一状态源。
 *
 * 首页「问 AI」、答疑页、悬浮答疑坞三个入口都读写这一份会话，
 * 提问统一走 POST /conversations/{id}/messages（落库 + 历史 + 来源），
 * 不再保留只存内存的第二条链路。
 *
 * 悬浮坞的 agent 模式走 ``askAgent``（SSE 流式端点）：旧 ``ask`` 保留不动，
 * 最终回答同样规范成 ConversationMessage 追加入历史，三入口依然共享同一份历史。
 */

export type AskScope = {
  /**
   * 会话归属：全局可查 / 整门课程 / 锁定一本 Notebook。
   *
   * 2026-11-01 复审 P1：新提问不再用遗留的 ``note`` 表达范围；旧会话的
   * ``note_id`` 快照只作为历史兼容读保留。
   */
  kind?: 'global' | 'course' | 'notebook'
  /** 锁定 Notebook 时的 Notebook id（kind === 'notebook'） */
  targetId?: string
  /** 锁定 Notebook 时的标题，用于历史分组与标签 */
  targetTitle?: string
}

/** agent 执行时间线的一行：wire 事件 + 本地掐表（running→done 的耗时由前端记，wire 不带时间戳） */
export type AgentRunStep = AgentStepEvent & { startedAt?: number; durationMs?: number }

/** agent 执行中的实时状态：思考流 + 步骤时间线 + 流式文本 + 最终事件 */
export type AgentRunState = {
  steps: AgentRunStep[]
  streamingText: string
  /** 思维链累计文本（ADR-0007 起服务端恢复实时外发；历史旧消息不含该数据时为空） */
  thinking: string
  notice?: string
  /** 服务端阶段状态（thinking/drafting/…/verified）：区分「还在核验」与「已核验」 */
  status?: AgentStatusEvent['status']
  final?: AgentFinalEvent
  /** 发布前核验摘要；用来在实时块里标注「已核实 / 部分未核实 / 未核验」 */
  verification?: AgentVerification
  /** 用户主动中断：保留已收到的正文，实时块改渲染成「已中断」而不是一直「执行中」 */
  aborted?: boolean
}

export type AgentAskOptions = {
  scope: AgentScope
  materialId?: string
  readingContext?: AgentReadingContext
  notebookContext?: AgentNotebookContext
  /** P4 发现开关：只有答疑页传 true；悬浮坞不传即行为不变 */
  allowNoteDiscovery?: boolean
  /** P10 出题开关：只有答疑页传 true */
  allowQuiz?: boolean
  /** P9 学习模式：答疑页可切「引导我」；悬浮坞不传即 direct */
  learningMode?: 'direct' | 'guided'
  /** 会话级权限：write 允许 Agent 提出待审笔记修改建议；默认 ask */
  permissionMode?: 'ask' | 'write'
}

export type ConversationState = {
  conversations: Conversation[]
  conversationId?: string
  /** 可直接渲染的消息列表；会话为空时给当前老师的开场白（本地注入，不入库） */
  messages: ConversationMessage[]
  /** 会话是否已有真实问答（不含本地开场白）。范围锁定等「是否已开始对话」的判断用这个，
      不能用 messages——空会话会被注入开场白而恒为非空 */
  hasMessages: boolean
  busy: boolean
  /** 会话与历史是否已就绪。首条问题宜等到就绪，避免与建会话竞态 */
  ready: boolean
  error?: string
  /** agent 执行中的实时状态；非 agent 提问时为 null */
  agentRun: AgentRunState | null
  /**
   * 本会话累计的 agent 产出建议，**按产生它的助手消息 id 分桶**：
   * 渲染时挂回对应那轮回答的下方（该是哪轮就是哪轮），而不是全部堆在对话底部。
   * 会话级而非单次提问级：继续提问不清空——agentRun 是单次提问的临时状态，
   * 挂在它上面的卡片会随下一次提问陪葬（v6 用户反馈 bug）。
   * 只有换会话/换课程/删会话才重置；刷新页面后仍会丢失（建议未持久化，属已知边界）。
   */
  agentSuggestionsByMessage: Record<string, AgentSuggestion[]>
  /** 当前会话的 ask/write 权限：无会话时为本地乐观值，首条消息落库 */
  permissionMode: 'ask' | 'write'
  /** 搜索命中消息带来的定位目标：历史加载完后由线程滚动高亮，消费后清除（P6） */
  pendingMessageId?: string
  selectConversation: (id: string, pendingMessageId?: string) => Promise<void>
  /** 线程完成定位高亮后调用，清掉定位目标 */
  consumePendingMessage: () => void
  /** 重命名会话（右键菜单）；成功更新本地列表标题，返回是否成功 */
  renameConversation: (id: string, title: string) => Promise<boolean>
  /** 使用 AI 根据会话内容自动命名主题；成功更新本地列表标题，返回是否成功 */
  autoTitleConversation?: (id: string) => Promise<boolean>
  /** 删除整段会话（右键菜单）；删的是当前会话时切换到剩余最近一条，或清空等待下次新建 */
  deleteConversation: (id: string) => Promise<boolean>
  /** 开一段新对话（悬浮坞的「新建对话」）。后端没有删除接口，所以用新建代替清空 */
  startNewConversation: (ownership?: ConversationOwnership) => Promise<void>
  /** 发送提问；返回 false 表示未发出（调用方可把文本还回输入框） */
  ask: (text: string, scope?: AskScope) => Promise<boolean>
  /** agent 流式提问（悬浮坞专用）；成功把回答追加入历史时返回 true */
  askAgent: (text: string, options: AgentAskOptions) => Promise<boolean>
  /** 中断正在进行的 agent 回答：中止本次请求，保留已收到的正文（标记「已中断」） */
  stopAgent: () => void
  /** 切换当前会话 ask/write 权限；无会话时仅返回 false（调用方先建会话） */
  setPermissionMode: (mode: 'ask' | 'write') => Promise<boolean>
}

function greetingMessage(conversationId: string | undefined, content: string): ConversationMessage {
  return {
    id: 'local-greeting',
    conversation_id: conversationId ?? '',
    role: 'assistant',
    content,
    learning_goal: null,
    status: 'completed',
    model_version: null,
    failure_type: null,
    created_at: '',
    evidence: [],
    mode: null,
    sources: [],
  }
}

export function useConversation(courseId?: string, notebookId?: string): ConversationState {
  const courseRef = useRef(courseId)
  courseRef.current = courseId
  const greeting = teacherPersonaMeta().greeting

  const [conversations, setConversations] = useState<Conversation[]>([])
  const [conversationId, setConversationId] = useState<string>()
  /* ask/write 权限：会话未建立时先存本地乐观值，首条消息随请求落库；有会话后以落库值为准 */
  const [permissionMode, setPermissionModeState] = useState<'ask' | 'write'>('ask')
  const [history, setHistory] = useState<ConversationMessage[]>([])
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const [agentRun, setAgentRun] = useState<AgentRunState | null>(null)
  const [agentSuggestionsByMessage, setAgentSuggestionsByMessage] = useState<Record<string, AgentSuggestion[]>>({})

  /* 历史消息携带的建议（随消息落库）→ 种入分桶：刷新/重进会话后技能卡可还原。
      与实时路径的桶合并时按建议 id 去重，两路来源互不覆盖。 */
  const seedSuggestionsFromMessages = useCallback((loaded: ConversationMessage[]) => {
    setAgentSuggestionsByMessage((current) => {
      let changed = false
      const next = { ...current }
      for (const message of loaded) {
        const suggestions = message.suggestions
        if (!suggestions?.length) continue
        const existing = next[message.id]
        if (!existing) {
          next[message.id] = suggestions
          changed = true
          continue
        }
        const seen = new Set(existing.map((item) => item.id))
        const fresh = suggestions.filter((item) => !seen.has(item.id))
        if (fresh.length) {
          next[message.id] = [...existing, ...fresh]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [])
  const [pendingMessageId, setPendingMessageId] = useState<string>()
  const busyRef = useRef(false)
  const creatingRef = useRef<Promise<string> | null>(null)
  const historyRequestRef = useRef(0)
  /** 当前 agent 请求的中断器：用户点「停止」时 abort 掉它 */
  const abortRef = useRef<AbortController | null>(null)
  const titleRequestRef = useRef(new Map<string, number>())

  /** fetch 被 abort 时抛的是 AbortError（DOMException）；部分实现把它包在 cause 里 */
  function isAbortError(cause: unknown): boolean {
    if (!cause || typeof cause !== 'object') return false
    if ((cause as { name?: unknown }).name === 'AbortError') return true
    const inner = (cause as { cause?: unknown }).cause
    return Boolean(inner && typeof inner === 'object' && (inner as { name?: unknown }).name === 'AbortError')
  }

  /* 切换课程：重建会话上下文。空课程建立首个会话，保证后续提问总有落点 */
  useEffect(() => {
    let active = true
    const request = ++historyRequestRef.current
    abortRef.current?.abort()
    abortRef.current = null
    setConversations([])
    setConversationId(undefined)
    setHistory([])
    setError(undefined)
    setAgentRun(null)
    setAgentSuggestionsByMessage({})
    setPendingMessageId(undefined)
    setReady(false)
    setBusy(false)
    creatingRef.current = null
    if (notebookId) {
      void api.listNotebookConversations(notebookId).then(async (items) => {
        if (!active || historyRequestRef.current !== request) return
        setConversations(items)
        const first = items[0]
        if (first) {
          const loaded = await api.listConversationMessages(first.id)
          if (!active || historyRequestRef.current !== request) return
          setHistory(loaded)
          seedSuggestionsFromMessages(loaded)
          setConversationId(first.id)
        } else {
          setHistory([])
          setConversationId(undefined)
        }
        if (!active || historyRequestRef.current !== request) return
        setReady(true)
      }).catch((cause: unknown) => {
        if (!active || historyRequestRef.current !== request) return
        setError(cause instanceof Error ? cause.message : 'Notebook 会话读取失败')
        setReady(true)
      })
      return () => { active = false }
    }
    if (!courseId) {
      setReady(true)
      return () => { active = false }
    }
    void api.listConversations(courseId).then(async (items) => {
      if (!active || historyRequestRef.current !== request) return
      /* 没有历史就不建空会话：保持 conversationId 为空，发第一条消息时由 ensureConversation 创建 */
      setConversations(items)
      const first = items[0]
      if (first) {
        const loaded = await api.listConversationMessages(first.id)
        if (!active || historyRequestRef.current !== request) return
        setHistory(loaded)
        seedSuggestionsFromMessages(loaded)
        setConversationId(first.id)
      } else {
        setHistory([])
        setConversationId(undefined)
      }
      if (!active || historyRequestRef.current !== request) return
      setReady(true)
    }).catch((cause: unknown) => {
      if (!active || historyRequestRef.current !== request) return
      setError(cause instanceof Error ? cause.message : '会话读取失败')
      setReady(true)
    })
    return () => { active = false }
  }, [courseId, notebookId])

  const selectConversation = useCallback(async (id: string, pendingMessageId?: string) => {
    const request = ++historyRequestRef.current
    const requestCourseId = courseRef.current
    /* 切会话先中止进行中的回答（v6 P1）：旧流的 final 会被本请求的门丢弃，留着只会产生
       僵尸实时块与 busy 错位；abort 后旧流的收尾分支会因请求门失效而不再触碰状态 */
    abortRef.current?.abort()
    abortRef.current = null
    setAgentRun(null)
    setAgentSuggestionsByMessage({})
    setConversationId(id)
    /* 权限是会话级属性：切会话时同步该会话的落库值 */
    const target = conversations.find((item) => item.id === id)
    setPermissionModeState(target?.permission_mode ?? 'ask')
    /* P6：带消息命中的跳转记录定位目标；普通切换传 undefined 顺带清掉遗留目标 */
    setPendingMessageId(pendingMessageId)
    setHistory([])
    setBusy(true)
    setError(undefined)
    try {
      const loaded = await api.listConversationMessages(id)
      if (historyRequestRef.current === request && courseRef.current === requestCourseId) {
        setHistory(loaded)
        seedSuggestionsFromMessages(loaded)
      }
    } catch (cause) {
      if (historyRequestRef.current === request && courseRef.current === requestCourseId) {
        setError(cause instanceof Error ? cause.message : '会话读取失败')
      }
    } finally {
      if (historyRequestRef.current === request && courseRef.current === requestCourseId) {
        setBusy(false)
        setReady(true)
      }
    }
  }, [conversations])

  /* 线程完成滚动高亮后消费定位目标 */
  const consumePendingMessage = useCallback(() => setPendingMessageId(undefined), [])

  const renameConversation = useCallback(async (id: string, title: string): Promise<boolean> => {
    const trimmed = title.trim()
    if (!trimmed) return false
    const request = (titleRequestRef.current.get(id) ?? 0) + 1
    titleRequestRef.current.set(id, request)
    try {
      const updated = await api.renameConversation(id, trimmed)
      if (courseRef.current === courseId && titleRequestRef.current.get(id) === request) {
        setConversations((current) => current.map((item) => (item.id === id ? { ...item, title: updated.title } : item)))
      }
      return true
    } catch (cause) {
      if (courseRef.current === courseId) setError(cause instanceof Error ? cause.message : '重命名失败')
      return false
    }
  }, [courseId])

  const autoTitleConversation = useCallback(async (id: string): Promise<boolean> => {
    const request = (titleRequestRef.current.get(id) ?? 0) + 1
    titleRequestRef.current.set(id, request)
    try {
      const updated = await api.autoTitleConversation(id)
      if (courseRef.current === courseId && titleRequestRef.current.get(id) === request) {
        setConversations((current) => current.map((item) => (item.id === id ? { ...item, title: updated.title } : item)))
      }
      return true
    } catch (cause) {
      if (courseRef.current === courseId) setError(cause instanceof Error ? cause.message : 'AI 自动命名失败')
      return false
    }
  }, [courseId])

  const deleteConversation = useCallback(async (id: string): Promise<boolean> => {
    const requestCourseId = courseId
    if (!requestCourseId && !notebookId) return false
    try {
      await api.deleteConversation(id)
      if (courseRef.current !== requestCourseId) return true
      setConversations((current) => current.filter((item) => item.id !== id))
      // 删的是当前会话：切到剩余最近一条，或清空（下次提问时 ensureConversation 会新建）
      if (id === conversationId) {
        const remaining = conversations.filter((item) => item.id !== id)
        if (remaining.length > 0) await selectConversation(remaining[0].id)
        else { setConversationId(undefined); setHistory([]) }
      }
      return true
    } catch (cause) {
      if (courseRef.current === requestCourseId) setError(cause instanceof Error ? cause.message : '删除失败')
      return false
    }
  }, [courseId, notebookId, conversationId, conversations, selectConversation])

  /* 「新对话」只清空当前会话、不落库、不进历史；会话在用户发出第一条消息时
     由 ensureConversation 创建并加入历史。空会话期间显示欢迎主界面。
     ownership 参数保留兼容调用方：会话归属改由首条消息的发送口径决定。 */
  const startNewConversation = useCallback(async (_ownership?: ConversationOwnership): Promise<void> => {
    if ((!courseId && !notebookId) || busyRef.current) return
    setError(undefined)
    /* 中止进行中的回答，与 selectConversation 同一套清理 */
    abortRef.current?.abort()
    abortRef.current = null
    setBusy(false)
    setAgentRun(null)
    setAgentSuggestionsByMessage({})
    setPendingMessageId(undefined)
    setConversationId(undefined)
    setHistory([])
  }, [courseId, notebookId])

  /* 会话尚未建立就发问时补建一个（悬浮坞可能在异步建会话完成前就提交） */
  const ensureConversation = useCallback(async (ownership?: ConversationOwnership): Promise<string | undefined> => {
    if (!courseId && !notebookId) return undefined
    if (conversationId) return conversationId
    if (creatingRef.current) return creatingRef.current
    const pending = (notebookId
      ? api.createNotebookConversation(notebookId)
      : api.createConversation(courseId!, '新对话', ownership)).then((created) => {
      if (courseRef.current === courseId) {
        setConversations((current) => [created, ...current.filter((item) => item.id !== created.id)])
        setConversationId(created.id)
      }
      creatingRef.current = null
      return created.id
    }).catch((cause: unknown) => {
      creatingRef.current = null
      throw cause
    })
    creatingRef.current = pending
    return pending
  }, [courseId, notebookId, conversationId])

  const ask = useCallback(async (text: string, scope: AskScope = {}): Promise<boolean> => {
    const question = text.trim()
    const requestCourseId = courseId
    /* Notebook 范围必须走 agent 流式通道（它才带 notebook_context 与核验后发布），
       课程 JSON 通道不接受 Notebook 归属，不能在这里偷偷降级成课程范围。 */
    if (scope.kind === 'notebook') return false
    if (!requestCourseId || notebookId || !question || busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    /* 范围是会话级属性：建会话时定，首条消息落库，之后锁定。
       course 也显式传，避免与「未指定」混淆（未指定时由调用方决定默认值）。 */
    const ownership = scope.kind === 'global'
      ? { scope: 'global' as const }
      : { scope: 'course' as const }
    let localUserId = ''
    try {
      const targetId = await ensureConversation(ownership)
      if (!targetId || courseRef.current !== requestCourseId) return false
      const askedAt = Date.now()
      localUserId = `local-user-${askedAt}`
      setHistory((current) => [...current, {
        id: localUserId,
        conversation_id: targetId,
        role: 'user',
        content: question,
        learning_goal: null,
        status: 'completed',
        model_version: null,
        failure_type: null,
        created_at: new Date(askedAt).toISOString(),
        evidence: [],
        mode: null,
        sources: [],
      }])
      const answer = await api.sendConversationMessage(targetId, {
        question,
        teacher_persona: TEACHER_PERSONA.id,
        /* 刻意不传 learning_goal：留空后由后端 discipline.infer_context 按问题关键词
           推断（怎么做→解决练习、区别→比较方法…）。此前界面恒定发送「理解概念」，
           会把这条推断分支短路掉，反而更差。 */
        allow_web: true,
        scope: ownership?.scope,
        idempotency_key: `${targetId}-${askedAt}`,
      })
      if (courseRef.current !== requestCourseId) return true
      setHistory((current) => [...current, answer])
      // 首条问题后端已把标题从「新对话」改写；据此刷新历史列表。
      // 归属（scope/note 快照）是会话级属性：后端只在首条消息落库时锁定，
      // 后续轮次忽略 scope，所以这里也只允许首轮按本次发送的范围同步列表字段。
      const firstTurn = !history.some((message) => message.role === 'user')
      if (firstTurn || answer.conversation_title) {
        setConversations((current) => current.map((item) => {
          if (item.id !== targetId) return item
          const next = { ...item, title: answer.conversation_title ?? item.title }
          if (firstTurn && ownership?.scope) {
            next.scope = ownership.scope
            next.default_scope = ownership.scope
            /* 新提问不再产生 note 归属；旧会话的 note_id 快照是只读历史，这里只清空本会话的新值 */
            next.note_id = null
            next.note_title = null
          }
          return next
        }))
      }
      return true
    } catch (cause) {
      if (courseRef.current === requestCourseId) {
        setError(cause instanceof Error ? cause.message : '问答请求失败')
        /* 乐观插入的本地提问气泡随失败回滚（v6 P5）：服务端没有这条消息，
            留着会与刷新后的历史不一致 */
        setHistory((current) => current.filter((message) => message.id !== localUserId))
      }
      return false
    } finally {
      busyRef.current = false
      if (courseRef.current === requestCourseId) setBusy(false)
    }
  }, [courseId, notebookId, ensureConversation])

  /* agent 流式提问：本地插入用户消息 → 逐步更新 agentRun → final 规范成消息入历史 */
  const askAgent = useCallback(async (text: string, options: AgentAskOptions): Promise<boolean> => {
    const question = text.trim()
    const requestCourseId = courseId
    if ((!requestCourseId && !notebookId) || !question || busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    setAgentRun({ steps: [], streamingText: '', thinking: '' })
    let targetId = ''
    const historyRequest = historyRequestRef.current
    /* 首轮判定：归属（scope/笔记快照）是会话级属性，后端在首条消息落库时锁定，
       之后不再改写。所以只有首轮才允许按本次参数同步列表字段。 */
    const firstTurn = !history.some((message) => message.role === 'user')
    const isCurrentRequest = () => courseRef.current === requestCourseId
      && historyRequestRef.current === historyRequest
    /* 归属同步只做一次：final 事件带标题时一并更新，其余情况由首轮判定兜底 */
    let ownershipSynced = false
    const acceptOwnership = (title?: string) => {
      if (!isCurrentRequest() || (ownershipSynced && !title)) return
      ownershipSynced = true
      setConversations((current) => current.map((item) => item.id !== targetId ? item : {
        ...item,
        ...(title ? { title } : {}),
        ...(firstTurn ? {
          scope: options.scope,
          default_scope: options.scope,
          notebook_id: options.scope === 'notebook' ? options.notebookContext?.notebook_id ?? notebookId ?? null : null,
          note_id: options.scope === 'note' ? options.notebookContext?.notebook_id ?? null : null,
          note_title: options.scope === 'note' || options.scope === 'notebook'
            ? options.notebookContext?.title ?? options.readingContext?.note_title ?? item.note_title
            : null,
        } : {}),
      }))
    }
    /* 从服务端读回权威状态：会话归属（scope/笔记快照）与消息历史。
       后端在首条消息落库时就锁定了归属，中断或失败也可能已经落库，
       此时前端的本地推测不可信，必须以服务端为准。
       reloadHistory=false 时只刷新归属，保留已经收到的本地正文。 */
    const refreshSavedConversation = async (reloadHistory: boolean) => {
      if (!targetId || !isCurrentRequest()) return
      const [savedConversations, savedMessages] = await Promise.allSettled([
        notebookId
          ? api.listNotebookConversations(notebookId)
          : api.listConversations(requestCourseId!),
        reloadHistory ? api.listConversationMessages(targetId) : Promise.resolve(undefined),
      ])
      if (!isCurrentRequest()) return
      if (savedConversations.status === 'fulfilled') {
        const saved = savedConversations.value.find((item) => item.id === targetId)
        if (saved) setConversations((current) => current.map((item) => item.id === targetId ? saved : item))
      }
      if (savedMessages.status === 'fulfilled' && savedMessages.value) {
        setHistory(savedMessages.value)
        seedSuggestionsFromMessages(savedMessages.value)
      }
    }
    /* 中断器：用户点「停止」时 abort 本次请求（signal 铺在 fetch 上，见 api/agent.ts） */
    const controller = new AbortController()
    abortRef.current = controller
    try {
      targetId = await ensureConversation() ?? ''
      if (!targetId || courseRef.current !== requestCourseId) {
        /* 提问链路没走通：清掉置好的空实时块，避免线程残留「Agent 执行中」（v6 P5） */
        setAgentRun(null)
        return false
      }
      const askedAt = Date.now()
      setHistory((current) => [...current, {
        id: `local-user-${askedAt}`,
        conversation_id: targetId,
        role: 'user',
        content: question,
        learning_goal: null,
        status: 'completed',
        model_version: null,
        failure_type: null,
        created_at: new Date(askedAt).toISOString(),
        evidence: [],
        mode: null,
        sources: [],
      }])
      await streamAgentMessage(targetId, {
        question,
        scope: options.scope,
        teacher_persona: TEACHER_PERSONA.id,
        material_id: options.materialId,
        allow_web: true,
        idempotency_key: `${targetId}-${askedAt}`,
        reading_context: options.readingContext,
        notebook_context: options.notebookContext,
        allow_note_discovery: options.allowNoteDiscovery,
        allow_quiz: options.allowQuiz,
        learning_mode: options.learningMode,
        permission_mode: options.permissionMode ?? permissionMode,
      }, {
      /* 三个实时分支都必须过双守门（v6 P1）：否则切会话后旧流继续写 agentRun，
          在新会话线程里渲染旧会话的流式块 */
      onStep: (event: AgentStepEvent) => {
        if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
        setAgentRun((current) => {
          if (!current) return current
          if (event.status === 'running') {
            return { ...current, steps: [...current.steps, { ...event, startedAt: Date.now() }] }
          }
          /* done：替换最后一个同名 running 行并记耗时（并行同名工具按完成顺序对号，展示够用）；
              没有对应 running（异常重放等）就原样追加 */
          const steps = [...current.steps]
          for (let index = steps.length - 1; index >= 0; index -= 1) {
            const running = steps[index]
            if (running.status === 'running' && running.tool === event.tool) {
              steps[index] = { ...event, durationMs: running.startedAt ? Date.now() - running.startedAt : undefined }
              return { ...current, steps }
            }
          }
          return { ...current, steps: [...steps, event] }
        })
      },
      onThinking: (event: AgentThinkingEvent) => {
        if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
        setAgentRun((current) => current ? { ...current, thinking: current.thinking + event.text } : current)
      },
      onDelta: (event: AgentDeltaEvent) => {
        if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
        setAgentRun((current) => current ? { ...current, streamingText: current.streamingText + event.text } : current)
      },
      onNotice: (event: AgentNoticeEvent) => {
        if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
        /* 回退标准问答：清掉未核验草稿，避免旧 agent 的草稿文本与 fallback 回答混在一起 */
        setAgentRun((current) => current ? { ...current, notice: event.text, streamingText: '' } : current)
      },
      onStatus: (event: AgentStatusEvent) => {
        if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
        const labels: Partial<Record<AgentStatusEvent['status'], string>> = {
          thinking: '正在思考',
          reading_notebook: '正在读取当前笔记', drafting: '正在组织答案',
          checking_sources: '正在逐条核对资料', searching_web: '正在检索外部来源',
          finalizing: '正在整理核验结果',
          verified: '已通过证据核验',
          partially_verified: '部分主张未核实（已标注）',
          verified_no_claims: '无需核验的表达性回答',
          unverified_no_evidence: '本轮没有可引用来源（未核验）',
          verification_unavailable: '核验暂不可用（未核验）',
        }
        setAgentRun((current) => current
          ? { ...current, status: event.status, notice: labels[event.status] ?? current.notice }
          : current)
      },
        onError: (event: AgentErrorEvent) => {
          if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
          setError(event.message)
          /* 失败即丢弃未核验草稿：正文从未发布，界面不留残句（ADR-0007） */
          setAgentRun((current) => current ? { ...current, streamingText: '' } : current)
        },
        onFinal: (final: AgentFinalEvent) => {
          if (courseRef.current !== requestCourseId || historyRequestRef.current !== historyRequest) return
          setAgentRun((current) => current
            ? { ...current, final, verification: final.verification ?? undefined }
            : current)
          /* 建议按产生它的助手消息 id 分桶累计（桶内按 id 去重）：技能卡跟随对应那轮回答渲染，
              生命周期跟随会话，不随下一次提问的 agentRun 重置而消失。
              key 与下方入历史消息的 id 同源，历史重载（服务端 id）后依然对得上。 */
          if (final.suggestions?.length) {
            const bucketKey = final.message_id ?? `local-agent-${askedAt}`
            setAgentSuggestionsByMessage((current) => {
              const seen = new Set((current[bucketKey] ?? []).map((item) => item.id))
              const fresh = final.suggestions?.filter((item) => !seen.has(item.id)) ?? []
              if (!fresh.length) return current
              return { ...current, [bucketKey]: [...(current[bucketKey] ?? []), ...fresh] }
            })
          }
          setHistory((current) => [...current, {
            id: final.message_id ?? `local-agent-${askedAt}`,
            conversation_id: targetId,
            role: 'assistant',
            content: final.answer,
            learning_goal: null,
            status: 'completed',
            model_version: final.model_version ?? null,
            failure_type: null,
            created_at: new Date().toISOString(),
            evidence: [],
            mode: final.mode,
            sources: final.sources ?? [],
            process: final.process ?? null,
            verification: final.verification ?? null,
          }])
          // 同步后端回写的标题，并在首轮同步归属（scope/笔记快照）。
          // 归属是会话级属性：只在首轮落库时确定，后续轮次不得按本轮参数改写。
          acceptOwnership(final.conversation_title)
        },
      }, controller.signal)
      await refreshSavedConversation(true)
      return true
    } catch (cause) {
      /* 用户中断：不是错误。保留已收到的正文并打「已中断」标记；
         不弹错误、不重载消息历史（重载会把这段本地正文冲掉）；只刷新会话归属。 */
      if (isAbortError(cause)) {
        if (courseRef.current === requestCourseId && historyRequestRef.current === historyRequest) {
          setAgentRun((current) => current ? { ...current, aborted: true } : current)
        }
        await refreshSavedConversation(false)
        return true
      }
      if (courseRef.current === requestCourseId && historyRequestRef.current === historyRequest) {
        setError(cause instanceof Error ? cause.message : '智能问答请求失败')
        setAgentRun(null)
        await refreshSavedConversation(true)
      }
      return false
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      busyRef.current = false
      /* busy 归还必须过请求门（v6 P1）：切会话触发的 abort 会让本分支在历史加载期间
          抢先 setBusy(false)，吞掉加载态；门内表示仍是本会话的本请求，正常复位 */
      if (courseRef.current === requestCourseId && historyRequestRef.current === historyRequest) setBusy(false)
    }
  }, [courseId, notebookId, ensureConversation, permissionMode])

  /* 中断正在进行的回答：abort 当前请求，已收到的正文保留（实时块改渲染成「已中断」） */
  const stopAgent = useCallback(() => {
    const controller = abortRef.current
    if (!controller) return
    controller.abort()
    setAgentRun((current) => current ? { ...current, aborted: true } : current)
  }, [])

  /* 切换当前会话的 ask/write 权限：立即落库并同步本地会话列表。
     没有会话时返回 false，由调用方先建会话再切换。 */
  const setPermissionMode = useCallback(async (mode: 'ask' | 'write'): Promise<boolean> => {
    setPermissionModeState(mode)
    const id = conversationId
    /* 尚无会话：只改本地乐观值，首条消息经 AgentMessageCreate.permission_mode 落库 */
    if (!id) return true
    try {
      const updated = await api.setPermissionMode(id, mode)
      setConversations((current) => current.map((item) => item.id === updated.id ? updated : item))
      return true
    } catch {
      return false
    }
  }, [conversationId])

  /* 会话为空时由前端补一条开场白（不入库）；已有历史则原样展示。
     注意：messages 因此永远非空，判断「会话是否已有真实问答」必须用 hasMessages。 */
  const messages = useMemo(
    () => (history.length > 0 ? history : [greetingMessage(conversationId, greeting)]),
    [history, conversationId, greeting],
  )

  return { conversations, conversationId, messages, hasMessages: history.length > 0, busy, ready, error, permissionMode, agentRun, agentSuggestionsByMessage, pendingMessageId, selectConversation, consumePendingMessage, renameConversation, autoTitleConversation, deleteConversation, startNewConversation, ask, askAgent, stopAgent, setPermissionMode }
}
