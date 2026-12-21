/** AI 画布的数据契约（阶段 2：前端本地数据）。 */

export type CanvasNodeKind = 'root' | 'concept' | 'deep'

/** 用户可设定的标签：文字 + 颜色（预置色板 key）。kind 只作内部逻辑，不再渲染成徽章。 */
export interface NodeLabel {
  text: string
  color: string
}

/** 预置标签颜色（CSS 类后缀，取值见 ai-canvas.css .ac-node-label--*） */
export const LABEL_COLORS = ['forest', 'sage', 'amber', 'clay', 'blue', 'purple'] as const

/** 按父子深度生成默认标签：根=资料，子=一级节点，孙=二级节点… */
export function defaultLabel(depth: number, kind: CanvasNodeKind): NodeLabel {
  const palette = ['forest', 'sage', 'blue', 'amber', 'purple', 'clay']
  if (kind === 'root') return { text: '资料', color: 'forest' }
  const level = depth  // depth=1 表示根的孩子
  return { text: `${['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'][level] || level}级节点`, color: palette[(level - 1) % palette.length] }
}

export type CanvasNodeRole = 'topic' | 'material' | 'note' | 'synthesis'
export type CanvasNodeDisplay = 'compact' | 'summary'
export type MessageRunStatus = 'queued' | 'thinking' | 'answering' | 'done' | 'stopped' | 'failed'

export interface CanvasNode {
  id: string
  parent: string | null
  /** 仅内部逻辑：root 可建子节点、concept/deep 深挖建 deep；不用于显示 */
  kind: CanvasNodeKind
  /** 语义角色（V2 增量扩展，与 kind 正交兼容） */
  role?: CanvasNodeRole
  /** 卡片显示密度：compact（紧凑）| summary（摘要，默认） */
  display?: CanvasNodeDisplay
  /** 是否折叠后代分支（仅影响视觉显示，不改变 AI 继承） */
  collapsed?: boolean
  /** 标题由用户设置；空字符串表示"未命名" */
  title: string
  /** 用户设定的标签（左上角徽章）；默认按父子深度生成"资料/一级节点/二级节点…" */
  label: NodeLabel
  summary: string
  /** 独立便签正文（预留 V2 字段，由 codec 完整透传） */
  noteText?: string
  /** 本节点对话沉淀的记忆摘要（供子节点继承） */
  memory?: string
  /** memory 已覆盖到 chats[nodeId] 的第几条（从 0 计），用于增量补齐 */
  memoryUpTo?: number
  /** 资料根节点来源的资料 id（m-/n- 前缀），AI 建议据此读真实解析内容 */
  sourceMaterialId?: string
  /** 框选 AI 回答建立的追问节点：存选中的文字，本节点对话始终以它解释重点 */
  focusText?: string
  x: number
  y: number
  children: string[]
  /** AI 按语义建议的父节点 id；仅用于导图修正演示，不是 AI 命名 */
  aiSuggestParent?: string | null
}

export interface ChatMessage {
  /** 稳定消息 ID（V2 新增；旧消息由 codec 生成确定性兼容 ID） */
  id?: string
  /** 发起本次生成的请求标识（用于并发归属与防串写） */
  requestId?: string
  who: 'me' | 'ai'
  text: string
  /** 用户上传的图片（base64 data URL，含 mime），随消息一起展示并传给 AI 读图 */
  images?: string[]
  /** 用户上传的文件元数据（内容解析留空，暂只展示文件名） */
  files?: Array<{ name: string; size: number }>
  /** 思考模式的思维链（仅 AI 消息，流式增量累积） */
  thinking?: string
  /** 该条消息是否仍在流式生成中（瞬态，持久化时剥离） */
  streaming?: boolean
  /** 结构化生成状态 */
  status?: MessageRunStatus
  /** 独立错误说明（不伪装为 AI 正文） */
  errorText?: string
}

/** 一份画布 = 一棵节点树 = 一个学习主题 */
export interface Canvas {
  id: string
  title: string
  /** JSON 数据形状版本（无版本号的旧记录视为 1，新保存为 2） */
  schemaVersion?: number
  /** 服务端乐观锁版本 */
  revision?: number
  /** 新建防重客户端幂等键 */
  clientCreateId?: string
  /** 遇到未来版本或损坏数据时标记只读原因 */
  readOnlyReason?: string
  nodes: Record<string, CanvasNode>
  chats: Record<string, ChatMessage[]>
  /** 总结笔记：AI 根据全部历史整理，存在画布内，可随时查看 */
  note?: string
  noteUpdatedAt?: number
  /** 最终 AI 知识导图：综合资料+节点+对话生成，存在画布内可回看 */
  mindmap?: import('../../api/aiCanvas').Mindmap
  mindmapUpdatedAt?: number
  /** 预留 V2 扩展字段，codec 透传不丢 */
  references?: unknown[]
  frames?: unknown[]
  artifacts?: unknown[]
  view: { x: number; y: number; scale: number }
  updatedAt: number
}

export interface CanvasStore {
  currentId: string
  canvases: Canvas[]
}

/** AI 从资料提炼的思维导图层级节点（最多三级），label 由 AI 写好 */
export interface SuggestTreeNode {
  title: string
  label: { text: string; color: string }
  children?: SuggestTreeNode[]
}

export interface ScopePick {
  kind: 'global' | 'course' | 'notebook'
  courseId?: string
  notebookId?: string
  title: string
}
