import type { AssistantSource } from '../types'

/**
 * agent SSE 帧解析（纯函数、零运行时依赖）。
 *
 * 单独成文件是为了让 ``node --test`` 能直接以 strip-types 方式导入测试；
 * ``agent.ts`` 的流式客户端与这里共享同一套事件类型与解析规则。
 */

export type AgentScope = 'notebook' | 'note' | 'course' | 'global'

export type AgentStepEvent = {
  type: 'step'
  tool: string
  detail: string
  status: 'running' | 'done'
}

export type AgentDeltaEvent = { type: 'delta'; text: string }

/** 旧版逐字思维链事件；服务端已不再外发，保留类型给旧历史/兼容消费者。 */
export type AgentThinkingEvent = { type: 'thinking'; text: string }

export type AgentNoticeEvent = { type: 'notice'; text: string }

/**
 * 服务端阶段状态。``verified`` 及之后的档位是「核验后发布」的发布门禁结果，
 * 前端据此区分「已核实 / 部分未核实 / 未核验」，不能把三者显示成同一个样子。
 */
export type AgentVerificationStatus =
  | 'verified'
  | 'partially_verified'
  | 'verified_no_claims'
  | 'unverified_no_evidence'
  | 'verification_unavailable'

export type AgentStatusEvent = {
  type: 'status'
  status:
    | 'thinking'
    | 'reading_notebook'
    | 'drafting'
    | 'checking_sources'
    | 'searching_web'
    | 'finalizing'
    | AgentVerificationStatus
}

/** 发布前证据核验摘要（不含思维链、不含内部提示词）。 */
export type AgentVerification = {
  status: AgentVerificationStatus
  /** 需要展示给用户的口径说明；已核实时为 null/undefined */
  notice?: string | null
  claims?: {
    claim: string
    verdict: 'supported' | 'contradicted' | 'insufficient'
    evidence_ids?: string[]
    source_ids?: string[]
  }[]
  evidence_count?: number
  web_source_count?: number
}

export type AgentSuggestion =
  | { type: 'note_suggestion'; id: string; note_id: string; note_title: string; impact: string }
  /** Notebook 结构化修改建议指针（ADR-0007）：完整操作列表经建议列表 API 加载后渲染 */
  | {
      type: 'notebook_edit_suggestion'
      id: string
      notebook_id: string
      notebook_title?: string
      base_revision?: number
      impact?: string
    }
  | { type: 'knowledge_proposal'; id: string; name: string }
  | { type: 'quiz'; id: string; quiz_id: string; title: string; item_count: number }
  | {
      type: 'review_outline'
      id: string
      /** 复习产物实体 id（技能产出已落库；旧消息里的建议没有此字段，收藏/删除按钮不渲染） */
      artifact_id?: string
      favorite?: boolean
      title: string
      module_count: number
      item_count: number
      modules: { title: string; priority: 'high' | 'medium' | 'low'; items: { point: string; ref?: string }[] }[]
    }
  | {
      type: 'concept_contrast'
      id: string
      artifact_id?: string
      favorite?: boolean
      pair_count: number
      pairs: {
        a: string
        b: string
        core: string
        dimensions: { name: string; a: string; b: string }[]
        anchor?: string
      }[]
    }

export type AgentProcessTrace = {
  thinking?: string
  thinking_ms?: number
  thinking_chars?: number
  steps: { tool: string; detail: string; duration_ms?: number | null }[]
}

export type AgentFinalEvent = {
  type: 'final'
  answer: string
  mode: string
  model_version?: string | null
  sources?: AssistantSource[]
  suggestions?: AgentSuggestion[]
  message_id?: string
  fallback?: boolean
  reason?: string
  /** 发布前核验摘要：前端必须据此标识「已核实 / 部分未核实 / 未核验」 */
  verification?: AgentVerification | null
  /** agent 过程轨迹（服务端计时持久化），前端随消息渲染成可展开折叠块 */
  process?: AgentProcessTrace | null
  /** 首条问题触发后由后端回写的会话标题；前端据此刷新历史列表 */
  conversation_title?: string
}

export type AgentErrorEvent = { type: 'error'; message: string }

export type AgentEvent =
  | AgentStepEvent
  | AgentDeltaEvent
  | AgentThinkingEvent
  | AgentNoticeEvent
  | AgentStatusEvent
  | AgentFinalEvent
  | AgentErrorEvent

export type AgentReadingContext = {
  note_id?: string
  note_title?: string
  section_title?: string
  excerpt?: string
}

export type AgentNotebookContext = {
  course_id?: string | null
  notebook_id: string
  revision: number
  title?: string
  selection?: string
  excerpt?: string
}

export type AgentQuestionPayload = {
  question: string
  scope: AgentScope
  teacher_persona?: string
  material_id?: string
  allow_web?: boolean
  idempotency_key?: string
  reading_context?: AgentReadingContext
  notebook_context?: AgentNotebookContext
  /** P4 发现开关：允许 agent 自主定位课程内任意笔记并提交修改建议；只有答疑页传 true */
  allow_note_discovery?: boolean
  /** P10 出题开关：允许 agent 调 generate_quiz 出自测卷；只有答疑页传 true */
  allow_quiz?: boolean
  /** P9 学习模式：guided=引导式答疑（先诊断再分步提示）；默认 direct */
  learning_mode?: 'direct' | 'guided'
  /** 会话级权限：write 允许 Agent 提出待审笔记修改建议；默认 ask */
  permission_mode?: 'ask' | 'write'
}

export type AgentStreamHandlers = {
  onStep?: (event: AgentStepEvent) => void
  onDelta?: (event: AgentDeltaEvent) => void
  onThinking?: (event: AgentThinkingEvent) => void
  onNotice?: (event: AgentNoticeEvent) => void
  onStatus?: (event: AgentStatusEvent) => void
  onFinal?: (event: AgentFinalEvent) => void
  onError?: (event: AgentErrorEvent) => void
}

/** SSE 帧边界：兼容 \n\n 与被中间层规范化成 \r\n\r\n 的行尾（v6 P2）。 */
const SSE_FRAME_BOUNDARY = /\r?\n\r?\n/

/** 解析一段 SSE 缓冲为事件列表，返回未成帧的余量。 */
export function parseAgentStream(buffer: string): { events: AgentEvent[]; rest: string } {
  const events: AgentEvent[] = []
  let rest = buffer
  let boundary = SSE_FRAME_BOUNDARY.exec(rest)
  while (boundary) {
    const frame = rest.slice(0, boundary.index).trim()
    rest = rest.slice(boundary.index + boundary[0].length)
    boundary = SSE_FRAME_BOUNDARY.exec(rest)
    if (!frame.startsWith('data:')) continue
    try {
      events.push(JSON.parse(frame.slice(5).trim()) as AgentEvent)
    } catch {
      // 单帧损坏只丢这一帧，不断流
    }
  }
  return { events, rest }
}

/** 把剩余缓冲当一帧解析（服务端保证以 \n\n 结尾，这里只作兜底）。 */
export function parseAgentRemainder(buffer: string): AgentEvent[] {
  const frame = buffer.trim()
  if (!frame.startsWith('data:')) return []
  try {
    return [JSON.parse(frame.slice(5).trim()) as AgentEvent]
  } catch {
    return []
  }
}
