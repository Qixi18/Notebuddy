import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { memo, useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { WorkspaceProvider } from '../src/components/AppLayout'
import { AssistantDock } from '../src/features/assistant/AssistantDock'
import { AssistantPage } from '../src/pages/AssistantPage'
import { NotebookBridgeProvider, useNotebookBridge, useRegisterNotebookBridge, type NotebookBridgeValue } from '../src/features/notebook-editor/NotebookBridge'
import { useWorkspaceState } from '../src/features/workspace/useWorkspaceState'
import { streamAgentMessage } from '../src/api/agent'

vi.mock('../src/api/agent', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/api/agent')>(),
  streamAgentMessage: vi.fn(async () => undefined),
}))

vi.mock('../src/api', () => ({
  api: {
    listCourses: vi.fn(async () => [
      { id: 'c1', name: '逻辑电路' }, { id: 'c2', name: '数学' },
    ]),
    listMaterials: vi.fn(async () => []),
    listConversations: vi.fn(async (courseId: string) => [
      { id: `conv-${courseId}`, course_id: courseId, title: '整门课的对话', scope: 'course' },
    ]),
    listNotebookEditSuggestions: vi.fn(async () => []),
    getWebSearchStatus: vi.fn(async () => ({ configured: false, provider: 'none', status: 'ok' })),
    listNotebooks: vi.fn(async (courseId: string) => courseId === 'c1' ? [
      { id: 'book-1', course_id: 'c1', title: '真实编辑上下文' },
      { id: 'nb1', course_id: 'c1', title: '组合逻辑笔记' },
    ] : [{ id: 'nb2', course_id: 'c2', title: '极限笔记' }]),
    listNotebookConversations: vi.fn(async () => [{
      id: 'conv-nb', course_id: null, notebook_id: 'nb1', title: '新对话',
      scope: 'notebook', default_scope: 'notebook',
    }, {
      id: 'conv-older', course_id: null, notebook_id: 'nb1', title: '较早的对话',
      scope: 'notebook', default_scope: 'notebook',
    }]),
    listConversationMessages: vi.fn(async (id: string) => id === 'conv-older' ? [{
      id: 'old-answer', conversation_id: id, role: 'assistant', status: 'completed',
      content: '较早的笔记答疑回复', evidence: [], created_at: '2026-01-01T00:00:00Z',
    }] : []),
    getNotebookDocument: vi.fn(async () => ({ revision: 7, content: { type: 'doc', content: [] } })),
  },
}))

const askAgent = vi.fn(async () => true)
const bridgeProbeRender = vi.fn()
const notebook: NotebookBridgeValue = {
  courseId: 'c1', notebookId: 'book-1', title: '真实编辑上下文', revision: 3, editVersion: 1,
  excerpt: '已保存的笔记正文', selection: null,
  isDirty: () => false, adoptDocument: () => true, insertAI: () => true,
}

function NotebookEditorContext() {
  useRegisterNotebookBridge(notebook)
  return null
}

const BridgeProbe = memo(function BridgeProbe() {
  useNotebookBridge()
  bridgeProbeRender()
  return null
})

function BridgeRerenderHarness() {
  const [revision, setRevision] = useState(0)
  return <>
    <button type="button" onClick={() => setRevision((value) => value + 1)}>重渲染 {revision}</button>
    <NotebookBridgeProvider>
      <NotebookEditorContext />
      <BridgeProbe />
    </NotebookBridgeProvider>
  </>
}

function Harness({ locked = false }: { locked?: boolean }) {
  return <MemoryRouter initialEntries={['/courses/c1/notebooks/book-1']}><WorkspaceProvider value={{
    courseId: 'c1', conversationCourseId: 'c1', courses: [{ id: 'c1', name: '逻辑电路' }],
    assistantNotebookId: 'book-1',
    materials: [], teacherPersona: 'elf', openMaterialSource: () => {},
    conversation: {
      messages: [], conversations: [{ id: 'a', scope: 'notebook', notebook_id: 'book-1' }], conversationId: 'a',
      hasMessages: locked, busy: false, ready: true, askAgent,
    },
  } as never}><NotebookBridgeProvider>
    <NotebookEditorContext />
    <AssistantDock width={360} onWidthChange={() => {}} onClose={() => {}} onResizeStateChange={() => {}} />
  </NotebookBridgeProvider></WorkspaceProvider></MemoryRouter>
}

beforeEach(() => { localStorage.clear(); askAgent.mockClear(); bridgeProbeRender.mockClear(); vi.mocked(streamAgentMessage).mockClear() })
afterEach(cleanup)

test('Notebook Bridge context stays stable on unrelated parent renders', async () => {
  render(<BridgeRerenderHarness />)
  await waitFor(() => expect(bridgeProbeRender).toHaveBeenCalledTimes(2))
  const rendersAfterRegistration = bridgeProbeRender.mock.calls.length

  fireEvent.click(screen.getByRole('button', { name: '重渲染 0' }))

  expect(screen.getByRole('button', { name: '重渲染 1' })).toBeTruthy()
  expect(bridgeProbeRender).toHaveBeenCalledTimes(rendersAfterRegistration)
})

test('真实 Notebook 上下文固定使用 Notebook 范围，答疑不修改正文', async () => {
  render(<Harness />)
  expect((await screen.findByRole('button', { name: '选择范围' })).textContent).toContain('真实编辑上下文')
  fireEvent.change(screen.getByLabelText('课程问题'), { target: { value: '这份笔记的核心内容是什么？' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(askAgent).toHaveBeenCalled())
  expect(askAgent.mock.calls[0]?.[1]).toMatchObject({
    scope: 'notebook', notebookContext: { course_id: 'c1', notebook_id: 'book-1', revision: 3 },
  })
  expect(screen.queryByRole('button', { name: '插入到选区后' })).toBeNull()
})

test('当前笔记有历史消息时，范围选择仍显示当前笔记并可选同课的其他笔记', async () => {
  render(<Harness locked />)
  fireEvent.click(screen.getByRole('button', { name: '选择范围' }))
  fireEvent.click(screen.getByRole('button', { name: '查看逻辑电路的笔记' }))
  expect(await screen.findByRole('menuitemradio', { name: '组合逻辑笔记' })).toBeTruthy()
  expect((await screen.findByRole('button', { name: '选择范围' })).textContent).toContain('真实编辑上下文')
})

test('森林悬浮答疑选择具体笔记后，历史与提问均使用该笔记，切课清除旧范围', async () => {
  function WorkspaceHarness() {
    const workspace = useWorkspaceState()
    return <WorkspaceProvider value={workspace}><NotebookBridgeProvider>
      <AssistantDock width={360} onWidthChange={() => {}} onClose={() => {}} onResizeStateChange={() => {}} />
    </NotebookBridgeProvider></WorkspaceProvider>
  }
  render(<MemoryRouter initialEntries={['/forest']}><WorkspaceHarness /></MemoryRouter>)
  const courseSelect = await screen.findByRole('button', { name: '选择范围' })
  fireEvent.click(courseSelect)
  fireEvent.click(await screen.findByRole('button', { name: '查看逻辑电路的笔记' }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: '组合逻辑笔记' }))
  fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
  const older = await screen.findByText('较早的对话')
  expect(screen.queryByText('整门课的对话')).toBeNull()
  fireEvent.click(older)
  expect(await screen.findByText('较早的笔记答疑回复')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('课程问题'), { target: { value: '整理组合逻辑的重点' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(streamAgentMessage).toHaveBeenCalledWith('conv-older', expect.objectContaining({
    scope: 'notebook',
    notebook_context: { course_id: 'c1', notebook_id: 'nb1', revision: 7, title: '组合逻辑笔记' },
  }), expect.any(Object), expect.any(AbortSignal)))
  await waitFor(() => expect(courseSelect).toHaveProperty('disabled', false))
  fireEvent.click(courseSelect)
  fireEvent.click(screen.getByRole('menuitemradio', { name: '数学' }))
  await waitFor(() => expect(courseSelect.textContent).toContain('数学'))
  fireEvent.click(courseSelect)
  fireEvent.click(screen.getByRole('button', { name: '查看数学的笔记' }))
  expect(await screen.findByRole('menuitemradio', { name: '极限笔记' })).toBeTruthy()
  expect(screen.queryByRole('menuitemradio', { name: '组合逻辑笔记' })).toBeNull()
  expect(screen.queryByText('较早的笔记答疑回复')).toBeNull()
})

test('Notebook 页悬浮坞提供「在完整答疑页打开」，课程场景入口文案不变', () => {
  render(<Harness />)
  const jump = screen.getByText('在完整答疑页打开')
  expect(jump.getAttribute('href')).toBe('/courses/c1/assistant')
  expect(screen.queryByText('打开完整答疑')).toBeNull()
})

test('答疑页消费悬浮坞跳转 state，直接进入该 Notebook 范围面板', async () => {
  /* AssistantPage 的桌宠宽视口 hook 依赖 matchMedia，jsdom 没有 */
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })))
  /* 模拟真实时序：课程会话列表异步到达（conversationId 从无到有），
     验证范围 chip 对齐 effect 不会把跳转 state 进入的 Notebook 范围冲掉 */
  function JumpHarness() {
    const [conversationId, setConversationId] = useState<string | undefined>(undefined)
    const [conversations, setConversations] = useState<Array<{ id: string; scope: string }>>([])
    useEffect(() => {
      const timer = setTimeout(() => {
        setConversations([{ id: 'conv-c1', scope: 'course' }])
        setConversationId('conv-c1')
      }, 40)
      return () => clearTimeout(timer)
    }, [])
    return (
      <MemoryRouter initialEntries={[{
        pathname: '/courses/c1/assistant',
        state: { notebookScope: { id: 'nb1', title: '极限笔记', conversationId: 'conv-older' } },
      }]}>
        <WorkspaceProvider value={{
          courseId: 'c1', conversationCourseId: 'c1', courses: [{ id: 'c1', name: '逻辑电路' }],
          materials: [], openMaterialSource: () => {},
          conversation: {
            messages: [], conversations, conversationId, ready: true,
            busy: false, hasMessages: false, agentRun: null, error: undefined,
            askAgent, stopAgent: vi.fn(), renameConversation: vi.fn(), deleteConversation: vi.fn(),
            startNewConversation: vi.fn(async () => undefined),
            agentSuggestionsByMessage: {}, pendingMessageId: undefined, consumePendingMessage: () => {},
          },
        } as never}>
          <AssistantPage />
        </WorkspaceProvider>
      </MemoryRouter>
    )
  }
  render(<JumpHarness />)
  /* NotebookScopePanel 读取已保存正文 revision 后渲染，说明跳转 state 已被消费 */
  await waitFor(() => expect(screen.getByText(/revision 7/)).toBeTruthy())
  expect(await screen.findByText('较早的笔记答疑回复')).toBeTruthy()
  /* 会话列表异步到达、conversationId 变化后，Notebook 面板仍然在（不被对齐 effect 冲掉） */
  await new Promise((resolve) => setTimeout(resolve, 120))
  expect(screen.getByText(/revision 7/)).toBeTruthy()
})
