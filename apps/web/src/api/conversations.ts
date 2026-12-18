import type { Conversation, ConversationMessage } from '../types'
import { request } from './http'

export type ConversationOwnership = {
  /** 归属：course / global / notebook；note 仅兼容旧会话 */
  scope?: 'course' | 'global' | 'notebook' | 'note'
  notebookId?: string
  noteId?: string | null
  noteTitle?: string | null
}

/** P6 消息全文搜索的命中项：snippet 已按关键词截窗，前端负责高亮渲染 */
export type ConversationMessageHit = {
  conversation_id: string
  conversation_title: string
  message_id: string
  message_role: string
  snippet: string
  created_at: string
}

export const conversationApi = {
  listNotebookConversations: (notebookId: string) => request<Conversation[]>(`/api/v1/notebooks/${notebookId}/conversations`),
  listConversations: (courseId: string) => request<Conversation[]>(`/api/v1/courses/${courseId}/conversations`),
  searchMessages: (courseId: string, q: string) =>
    request<ConversationMessageHit[]>(`/api/v1/courses/${courseId}/conversations/search?q=${encodeURIComponent(q)}`),
  renameConversation: (conversationId: string, title: string) =>
    request<Conversation>(`/api/v1/conversations/${conversationId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  autoTitleConversation: (conversationId: string) =>
    request<Conversation>(`/api/v1/conversations/${conversationId}/auto-title`, {
      method: 'POST',
    }),
  setPermissionMode: (conversationId: string, permissionMode: 'ask' | 'write') =>
    request<Conversation>(`/api/v1/conversations/${conversationId}/permission-mode`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permission_mode: permissionMode }),
    }),
  deleteConversation: (conversationId: string) =>
    request<void>(`/api/v1/conversations/${conversationId}`, { method: 'DELETE' }),
  createNotebookConversation: (notebookId: string, title = '新对话') =>
    request<Conversation>(`/api/v1/notebooks/${notebookId}/conversations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  createConversation: (courseId: string, title = '新对话', ownership?: ConversationOwnership) => {
    const scope = ownership?.scope ?? 'course'
    return request<Conversation>(`/api/v1/courses/${courseId}/conversations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        default_scope: scope,
        scope,
        /* 只有锁定笔记的会话才带快照，其余由后端忽略 */
        note_id: scope === 'note' ? ownership?.noteId ?? null : null,
        note_title: scope === 'note' ? ownership?.noteTitle ?? null : null,
      }),
    })
  },
  listConversationMessages: (conversationId: string) => request<ConversationMessage[]>(`/api/v1/conversations/${conversationId}/messages`),
  sendConversationMessage: (conversationId: string, payload: { question: string; teacher_persona?: 'vodyanitsa'; material_id?: string; page_number?: number; learning_goal?: string; allow_web?: boolean; idempotency_key?: string; scope?: 'course' | 'global' | 'note'; note_id?: string | null; note_title?: string | null }) =>
    request<ConversationMessage>(`/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teacher_persona: 'vodyanitsa', ...payload }),
    }),
}
