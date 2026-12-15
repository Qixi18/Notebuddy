import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('../src/api', () => ({
  ApiError: class ApiError extends Error { status = 0 },
  api: {
    getWebSearchStatus: vi.fn(async () => ({ configured: true, provider: 'tavily', status: 'ok' })),
    saveFeedback: vi.fn(async () => ({ id: 'fb1' })),
    explainTerm: vi.fn(async () => ({
      original: 'red-black tree', common_translations: ['红黑树'], discipline: '数据结构',
      explanation: '一种自平衡二叉搜索树。', source_note: '课程资料', uncertain: false, sources: [],
    })),
    /* P4：答疑页挂载即按课程拉待确认建议（空列表即可） */
    listCourseSuggestions: vi.fn(async () => []),
    getNote: vi.fn(),
    /* Notebook 范围选择：答疑页挂载时会拉当前课程的 Notebook 列表 */
    listNotebooks: vi.fn(async () => []),
    getNotebookDocument: vi.fn(async () => ({ revision: 0, content: { type: 'doc', content: [] } })),
    /* P6：消息全文搜索 */
    searchMessages: vi.fn(async () => []),
    /* P10：自测卷 */
    listQuizzes: vi.fn(async () => []),
    submitAttempts: vi.fn(async () => ({ quiz_id: 'q1', status: 'completed', results: [], score: '0/1' })),
  },
}))

import { api } from '../src/api'
import type { ConversationMessage } from '../src/types'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
import { AssistantPage } from '../src/pages/AssistantPage'
import { PET_STORAGE_KEY } from '../src/features/pet/petStorage'

afterEach(cleanup)

const course = { id: 'c1', name: '数据结构与算法', description: null, created_at: '2026-01-01T00:00:00Z' }
function CurrentPath() { return <output data-testid="assistant-path">{useLocation().pathname}</output> }
const material = { id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 树与二叉树', topic_title: null, original_filename: 'l3.pptx', media_type: 'pptx', size_bytes: 1, status: 'completed', page_count: 30, created_at: '2026-01-01T00:00:00Z' }
const page = { id: 'p1', material_id: 'm1', page_number: 1, title: '红黑树', raw_text: '', parse_status: 'ok', warning: null, location_type: 'page', location_label: null, stable_location_key: null, extraction_method: 'text', confidence: 1 }

const greeting: ConversationMessage = {
  id: 'local-greeting', conversation_id: 'conv-1', role: 'assistant',
  content: '你好，我是莉艾尔。我会先在当前课程已解析的页面中寻找依据，再陪你一步步把原理梳理清楚。',
  learning_goal: null, status: 'completed', model_version: null, failure_type: null,
  created_at: '', evidence: [], mode: null, sources: [],
}

const answered: ConversationMessage = {
  id: 'msg-1', conversation_id: 'conv-1', role: 'assistant',
  content: '先说结论：插入最多两次旋转就能恢复平衡。[课程资料：第 3 讲 树与二叉树 | 第 18 页]',
  learning_goal: null, status: 'completed', model_version: null, failure_type: null,
  created_at: '2026-10-20T14:02:00Z', evidence: [], mode: 'deepseek-rag',
  sources: [
    { source_type: 'course_material', material_id: 'm1', lecture_title: '第 3 讲 树与二叉树', page_number: 18, snippet: '插入只会破坏性质 4', support_level: 'direct' },
  ],
}

const asked: ConversationMessage = {
  id: 'u1', conversation_id: 'conv-1', role: 'user',
  content: '红黑树插入最多旋转几次？',
  learning_goal: null, status: 'completed', model_version: null, failure_type: null,
  created_at: '2026-10-20T14:01:00Z', evidence: [], mode: null, sources: [],
}

const failed: ConversationMessage = {
  id: 'msg-failed', conversation_id: 'conv-1', role: 'assistant',
  content: '刚才没答上来。',
  learning_goal: null, status: 'failed', model_version: null, failure_type: null,
  created_at: '2026-10-20T14:02:00Z', evidence: [], mode: null, sources: [],
}

function renderPage(overrides: {
  courses?: (typeof course)[]
  messages?: ConversationMessage[]
  materials?: unknown[]
  conversations?: Array<{ id: string; title: string; updated_at: string; created_at: string; course_id: string; default_scope: string; scope?: string; note_id?: string | null; note_title?: string | null }>
  conversationId?: string
  hasMessages?: boolean
  busy?: boolean
  agentRun?: unknown
  agentSuggestionsByMessage?: unknown
  messages?: unknown
  stopAgent?: ReturnType<typeof vi.fn>
  ask?: ReturnType<typeof vi.fn>
  askAgent?: ReturnType<typeof vi.fn>
} = {}) {
  /* 时间戳相对当下生成，分组断言不随运行日期/时区漂移 */
  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString()
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()
  const conversation = {
    conversations: overrides.conversations ?? [
      { id: 'conv-1', course_id: 'c1', title: '红黑树的旋转规则', default_scope: 'course', created_at: hourAgo, updated_at: hourAgo },
      { id: 'conv-0', course_id: 'c1', title: '堆排序的时间复杂度', default_scope: 'course', created_at: threeDaysAgo, updated_at: threeDaysAgo },
    ],
    conversationId: 'conversationId' in overrides ? overrides.conversationId : 'conv-1' as string | undefined,
    messages: overrides.messages ?? [greeting],
    /* 与 useConversation 一致：hasMessages = 有真实历史消息（不含本地开场白） */
    hasMessages: overrides.hasMessages ?? (overrides.messages ?? [greeting]).some((item) => item.id !== 'local-greeting'),
    busy: overrides.busy ?? false,
    ready: true,
    error: undefined as string | undefined,
    agentRun: (overrides.agentRun ?? null) as never,
    agentSuggestionsByMessage: (overrides.agentSuggestionsByMessage ?? {}) as never,
    selectConversation: vi.fn(async () => {}),
    renameConversation: vi.fn(async (_id: string, _title: string) => true),
    autoTitleConversation: vi.fn(async (_id: string) => true),
    deleteConversation: vi.fn(async (_id: string) => true),
    startNewConversation: vi.fn(async () => {}),
    ask: overrides.ask ?? vi.fn(async () => true),
    askAgent: overrides.askAgent ?? vi.fn(async () => true),
    stopAgent: overrides.stopAgent ?? vi.fn(),
  }
  const workspace = {
    courses: overrides.courses ?? [course],
    courseId: 'c1',
    conversationCourseId: 'c1',
    course,
    coursesLoading: false,
    courseContentLoading: false,
    materials: 'materials' in overrides ? overrides.materials : [material],
    selectedMaterialId: undefined,
    setSelectedMaterialId: vi.fn(),
    pages: [page],
    selectedPageNumber: undefined,
    setSelectedPageNumber: vi.fn(),
    openMaterialSource: vi.fn(),
    notes: [],
    upsertNotes: vi.fn(),
    noteDraft: '',
    setNoteDraft: vi.fn(),
    editingNote: false,
    setEditingNote: vi.fn(),
    graph: { nodes: [], edges: [] },
    teacherPersona: 'elf',
    setTeacherPersona: vi.fn(),
    conversation,
    busy: false,
    noteSaving: false,
    noteDirty: false,
    reloadNote: vi.fn(async () => {}),
    error: undefined,
    setError: vi.fn(),
    createCourse: vi.fn(),
    uploadMaterial: vi.fn(),
    retryMaterial: vi.fn(),
    reparseMaterial: vi.fn(),
    requestOCR: vi.fn(),
    saveNote: vi.fn(async () => {}),
    refreshCourses: vi.fn(async () => {}),
    refreshCurrentMaterials: vi.fn(async () => {}),
    refreshCurrentNotes: vi.fn(async () => {}),
  } as never as WorkspaceContextValue

  const renderResult = render(
    <MemoryRouter initialEntries={['/courses/c1/assistant']}>
      <WorkspaceProvider value={workspace}>
        <AssistantPage />
        <CurrentPath />
      </WorkspaceProvider>
    </MemoryRouter>,
  )
  return { ...renderResult, conversation }
}

test('会话范围锁定后仍能从顶栏切换课程', () => {
  renderPage({ courses: [course, { ...course, id: 'c2', name: '最优化理论' }], hasMessages: true })
  const picker = screen.getByRole('button', { name: '切换课程' })
  expect(picker.textContent).toContain('数据结构与算法')
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('menuitemradio', { name: /最优化理论/ }))
  expect(screen.getByTestId('assistant-path').textContent).toBe('/courses/c2/assistant')
})

test('旧会话的菜单和删除确认都锚定该行，取消后恢复焦点', async () => {
  const { conversation } = renderPage()
  const trigger = screen.getByRole('button', { name: '“堆排序的时间复杂度”的会话操作' })
  const row = trigger.closest('.workspace-conv-row')!
  row.getBoundingClientRect = () => new DOMRect(220, 370, 160, 32)
  fireEvent.click(trigger)
  const menu = screen.getByRole('menu', { name: '堆排序的时间复杂度 操作菜单' })
  expect(menu.parentElement).toBe(document.body)
  expect(menu.style.top).toBe('370px')
  fireEvent.click(screen.getByRole('menuitem', { name: '删除会话' }))
  const dialog = screen.getByRole('dialog', { name: '删除会话' })
  expect(dialog.style.top).toBe('370px')
  expect(dialog.textContent).toContain('堆排序的时间复杂度')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(document.activeElement).toBe(trigger)
  expect(conversation.deleteConversation).not.toHaveBeenCalled()

  fireEvent.contextMenu(row.querySelector('.workspace-conv-item')!)
  fireEvent.click(screen.getByRole('menuitem', { name: 'AI 自动命名' }))
  await waitFor(() => expect(conversation.autoTitleConversation).toHaveBeenCalledExactlyOnceWith('conv-0'))
  expect(screen.queryByRole('menu', { name: '堆排序的时间复杂度 操作菜单' })).toBeNull()

  fireEvent.contextMenu(row.querySelector('.workspace-conv-item')!)
  fireEvent.click(screen.getByRole('menuitem', { name: '删除会话' }))
  fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除会话' })).toBeNull())
  expect(conversation.deleteConversation).toHaveBeenCalledExactlyOnceWith('conv-0')
})

test('a floating pet keeps its identity visible on narrow screens and returns to floating when widened', () => {
  let wide = true
  const listeners = new Set<(event: { matches: boolean }) => void>()
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    get matches() { return query.includes('min-width') && wide },
    media: query,
    addEventListener: (_name: string, callback: (event: { matches: boolean }) => void) => { if (query.includes('min-width')) listeners.add(callback) },
    removeEventListener: (_name: string, callback: (event: { matches: boolean }) => void) => { listeners.delete(callback) },
  })))
  localStorage.setItem(PET_STORAGE_KEY, JSON.stringify({ version: 1, mode: 'float', xRatio: .5, yRatio: .5 }))
  try {
    const view = renderPage()
    expect(document.querySelector('.workspace-petfloat')).toBeTruthy()
    expect(view.container.querySelector('.workspace-pet-anchor')).toBeTruthy()

    act(() => { wide = false; for (const listener of listeners) listener({ matches: false }) })
    expect(document.querySelector('.workspace-petfloat')).toBeNull()
    expect(view.container.querySelector('.workspace-pet-identity-avatar')).toBeTruthy()
    expect(view.container.querySelector('.workspace-pet-anchor')).toBeNull()
    expect(JSON.parse(localStorage.getItem(PET_STORAGE_KEY)!).mode).toBe('float')

    act(() => { wide = true; for (const listener of listeners) listener({ matches: true }) })
    expect(document.querySelector('.workspace-petfloat')).toBeTruthy()
    expect(view.container.querySelector('.workspace-pet-anchor')).toBeTruthy()
  } finally {
    cleanup()
    localStorage.removeItem(PET_STORAGE_KEY)
    vi.unstubAllGlobals()
  }
})

test('助手页面渲染主对话区且隐藏旧的建议改动栏', () => {
  renderPage()
  expect(screen.getByLabelText('桌宠与会话')).toBeTruthy()
  expect(screen.getByLabelText('课程答疑对话')).toBeTruthy()
  expect(screen.queryByLabelText('待确认改动')).toBeNull()
  /* 上下文条：可见的「上下文」二字已去掉，靠 aria-label 定位 */
  expect(screen.getByLabelText('提问上下文')).toBeTruthy()
  expect(screen.getByRole('button', { name: '切换课程' }).textContent).toContain('数据结构与算法')
  expect(screen.getAllByText('整门课程').length).toBeGreaterThan(0)
  /* 新会话未输入时显示欢迎主界面 */
  expect(screen.getByText('按提示开始')).toBeTruthy()
})

test('无会话时显示欢迎主界面，分类卡点击后填入输入框', () => {
  renderPage({ conversationId: undefined, conversations: [] })
  expect(screen.getByText(/问我任何关于「数据结构与算法」的问题/)).toBeTruthy()
  expect(screen.getByText('按提示开始')).toBeTruthy()
  /* 双层结构：顶部深色课程条（范围）+ 下方紧凑输入框 */
  expect(document.querySelector('.workspace-context.is-scope-bar')).toBeTruthy()
  expect(document.querySelector('.workspace-composer.is-compact')).toBeTruthy()
  /* 范围条与输入框在同一个容器内、紧贴（不再分离在页面顶部） */
  const group = document.querySelector('.assistant-welcome-compose-group')!
  expect(group.querySelector('.workspace-context.is-scope-bar')).toBeTruthy()
  expect(group.querySelector('.workspace-composer.is-compact')).toBeTruthy()
  expect(document.querySelector('.workspace-scope-course')?.textContent).toBe('数据结构与算法')
  fireEvent.click(screen.getByRole('button', { name: /这门课最重要的三个概念是什么/ }))
  const textarea = screen.getByLabelText('课程问题') as HTMLTextAreaElement
  expect(textarea.value).toBe('这门课最重要的三个概念是什么？')
})

test('会话侧栏可收起与展开，状态持久化到 localStorage', () => {
  localStorage.clear()
  const { container } = renderPage()
  const page = container.querySelector('.assistant-page')!
  expect(page.classList.contains('is-rail-collapsed')).toBe(false)

  const toggle = screen.getByRole('button', { name: '收起会话侧栏' })
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(toggle)

  expect(page.classList.contains('is-rail-collapsed')).toBe(true)
  expect(screen.getByRole('button', { name: '展开会话侧栏' }).getAttribute('aria-expanded')).toBe('false')
  expect(localStorage.getItem('notebuddy.assistant-rail-collapsed')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: '展开会话侧栏' }))
  expect(page.classList.contains('is-rail-collapsed')).toBe(false)
  expect(localStorage.getItem('notebuddy.assistant-rail-collapsed')).toBe('false')
  localStorage.clear()
})

test('Enter 直接发送并走 agent 流式通道；Shift+Enter 只换行', async () => {
  const askAgent = vi.fn(async () => true)
  renderPage({ askAgent, conversationId: undefined, conversations: [] })
  const textarea = screen.getByLabelText('课程问题') as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: '为什么红黑树插入最多两次旋转？' } })
  fireEvent.keyDown(textarea, { key: 'Enter' })
  await waitFor(() => expect(askAgent).toHaveBeenCalled())
  expect(askAgent.mock.calls[0][0]).toBe('为什么红黑树插入最多两次旋转？')
  /* 未明确切换时仅按当前课程范围提问。 */
  expect(askAgent.mock.calls[0][1]).toMatchObject({ scope: 'course' })
  expect(askAgent.mock.calls[0][1]).not.toHaveProperty('learningGoal')
})

test('新会话范围默认当前课程，全局检索必须显式选择', () => {
  renderPage({ conversationId: undefined, conversations: [], messages: [] })

  expect(screen.getAllByText('整门课程').length).toBeGreaterThan(0)
  fireEvent.click(screen.getAllByTitle('修改提问范围')[0])
  expect(screen.getByRole('menu')).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitemradio', { name: '全局可查' }))
  expect(screen.getAllByText('全局可查').length).toBeGreaterThan(0)
})

test('会话一旦有消息，范围锁定：点击只给提示，菜单不再打开', () => {
  renderPage({ messages: [greeting, { ...greeting, id: 'u1', role: 'user', content: '红黑树是什么？' }], hasMessages: true })

  const trigger = screen.getByTitle('对话已开始回答，范围已锁定；点「＋新对话」可重新选择')
  expect(trigger.className).toContain('is-locked')
  fireEvent.click(trigger)
  expect(screen.getByText(/对话已开始回答，范围已锁定/)).toBeTruthy()
  expect(screen.queryByRole('menuitemradio')).toBeNull()
})

test('旧 Note 会话历史可见，但范围选择器不再提供 Note 写入入口', () => {
  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString()
  renderPage({
    conversationId: 'conv-9',
    conversations: [{ id: 'conv-9', course_id: 'c1', title: '锁定笔记会话', default_scope: 'note', scope: 'note', note_id: 'n1', note_title: '红黑树笔记', created_at: hourAgo, updated_at: hourAgo }],
    messages: [greeting],
  })
  expect(screen.getAllByText('红黑树笔记').length).toBeGreaterThan(0)
  expect(screen.queryByText('锁定笔记', { exact: true })).toBeNull()
})

test('顶栏显示当前会话标题，点击可重命名', async () => {
  const view = renderPage({ messages: [greeting, asked] })
  /* 显示当前会话标题，而非写死的「答疑桌宠」 */
  expect(screen.getByRole('button', { name: '红黑树的旋转规则' })).toBeTruthy()
  expect(document.querySelector('.workspace-title')?.textContent).toBe('红黑树的旋转规则')

  fireEvent.click(screen.getByRole('button', { name: '红黑树的旋转规则' }))
  const input = screen.getByLabelText('会话标题') as HTMLInputElement
  expect(input.value).toBe('红黑树的旋转规则')
  fireEvent.change(input, { target: { value: '新的标题' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(view.conversation.renameConversation).toHaveBeenCalledWith('conv-1', '新的标题'))
})

test('「＋新对话」以当前课程范围新建，不继承全局选择', () => {
  const view = renderPage({ conversationId: undefined, conversations: [], messages: [] })
  pickGlobalScope()
  fireEvent.click(screen.getAllByRole('button', { name: /＋ 新对话/ })[0])
  expect(view.conversation.startNewConversation).toHaveBeenCalledWith({ scope: 'course' })
})

test('进入对话后底栏输入框紧凑化：无「整门课程」按钮、范围仍在顶部可选', () => {
  renderPage({ messages: [greeting, answered] })
  const foot = document.querySelector('.workspace-chat-foot')!
  expect(foot.querySelector('.workspace-composer.is-compact.is-dense')).toBeTruthy()
  /* 底栏不再有「整门课程」范围按钮 */
  expect(foot.querySelector('.workspace-composer-tool')).toBeNull()
  /* 顶部上下文条仍保留（有消息后范围锁定，title 会变成锁定提示） */
  expect(document.querySelector('.workspace-context')).toBeTruthy()
  expect(document.querySelector('.workspace-scope-trigger')).toBeTruthy()
})

test('多轮会话：右侧历史轴显示每次提问，hover 展开、点击定位到对应消息', () => {
  const user2 = { ...asked, id: 'u2', content: '旋转的规则是什么？' }
  renderPage({ messages: [greeting, asked, answered, user2, { ...answered, id: 'a2' }] })

  const timeline = document.querySelector('.thread-timeline') as HTMLElement
  expect(timeline).toBeTruthy()
  /* 默认收起：只有刻度线，列表不展开 */
  expect(timeline.classList.contains('is-open')).toBe(false)
  expect(timeline.querySelectorAll('.thread-timeline-tick').length).toBe(2)
  const items = timeline.querySelectorAll('.thread-timeline-item')
  expect(items.length).toBe(2)
  expect(items[0].textContent).toContain(asked.content)
  expect(items[1].textContent).toContain(user2.content)
  /* 只有当前所在的一条带绿色高亮，其余中性 */
  expect(timeline.querySelectorAll('.thread-timeline-item.is-active').length).toBe(1)
  expect(items[1].classList.contains('is-active')).toBe(true)

  /* hover 展开 */
  fireEvent.mouseEnter(timeline)
  expect(timeline.classList.contains('is-open')).toBe(true)

  /* 点击第二条：定位到 u2 的消息节点并闪烁高亮 */
  fireEvent.click(items[1])
  const target = document.querySelector('[data-message-id="u2"]') as HTMLElement
  expect(target.classList.contains('is-flash')).toBe(true)
  expect(timeline.classList.contains('is-open')).toBe(false)
})

test('回答正文不露出机器标记，点角标会定位并展开卡底依据', () => {
  renderPage({ messages: [greeting, { ...greeting, id: 'u1', role: 'user', content: '问题' }, answered] })
  expect(screen.queryByText(/课程资料：/)).toBeNull()
  expect(screen.getByLabelText('回答依据')).toBeTruthy()
  expect(screen.getByRole('group', { name: '横向浏览回答依据' }).tabIndex).toBe(0)
  expect(document.querySelector('.workspace-msg-mark img')?.getAttribute('src')).toBe('/assets/pet/wake-portrait.png')
  /* 初始收起：原文不出现在 DOM 里 */
  expect(document.querySelector('.workspace-source-detail')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /查看依据 1：第 3 讲 树与二叉树/ }))
  const chip = document.querySelector('.workspace-source-chip.is-active')
  expect(chip).toBeTruthy()
  /* 点角标要直接把原文展开，否则依据在长回答底部、点了像没反应 */
  expect(document.querySelector('.workspace-source-detail')).toBeTruthy()
  expect(screen.getByText('插入只会破坏性质 4')).toBeTruthy()

  /* 展开后仍可手动收起 */
  fireEvent.click(screen.getByRole('button', { name: /收起原文/ }))
  expect(document.querySelector('.workspace-source-detail')).toBeNull()
  fireEvent.click(document.querySelector('.workspace-source-chip')!)
  expect(screen.getByText('插入只会破坏性质 4')).toBeTruthy()
})

test('课程没有资料时给出上传引导，而不是空屏', () => {
  renderPage({ materials: [] })
  expect(screen.getByText(/这门课还没有可检索的资料/)).toBeTruthy()
  expect(screen.getByRole('link', { name: /去上传课程资料/ })).toBeTruthy()
})

test('旧会话依据渲染行内和独立公式，并在截断的公式前标记省略', () => {
  const { container } = renderPage({ messages: [{
    ...answered,
    sources: [{ ...answered.sources![0], snippet: String.raw`若 $x^*>0$，则 $$f(x^*) \le f(x)$$。另有 \(y=x^*\)。末尾 $$\frac{a}{` }],
  }] })
  fireEvent.click(screen.getByRole('button', { name: /查看原文/ }))
  const excerpt = container.querySelector('.workspace-source-snippet')!
  const formulas = Array.from(excerpt.querySelectorAll('.katex-mathml annotation'), (node) => node.textContent)
  expect(formulas).toEqual(['x^*>0', String.raw`f(x^*) \le f(x)`, 'y=x^*'])
  expect(excerpt.querySelectorAll('.katex-display')).toHaveLength(1)
  expect(excerpt.querySelector('.katex-error')).toBeNull()
  expect(excerpt.textContent).toContain('末尾…')
  expect(excerpt.textContent).not.toContain('frac')
})

test('点击会话历史切换会话；顶栏搜索按钮打开命令面板并按标题过滤', async () => {
  const { conversation } = renderPage()
  fireEvent.click(screen.getByRole('button', { name: /^堆排序的时间复杂度/ }))
  await waitFor(() => expect(conversation.selectConversation).toHaveBeenCalledWith('conv-0'))

  fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
  const input = screen.getByLabelText('搜索会话标题') as HTMLInputElement
  fireEvent.change(input, { target: { value: '堆排序' } })
  expect(screen.getByRole('dialog', { name: '搜索会话' }).textContent).toContain('堆排序的时间复杂度')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.queryByRole('dialog', { name: '搜索会话' })).toBeNull()
})

/* ---- P1 中断 ---- */

test('回答进行中：发送键变「停止」，点它就中断这次回答', () => {
  const stopAgent = vi.fn()
  renderPage({ busy: true, stopAgent })
  const stop = screen.getByRole('button', { name: /停止/ })
  fireEvent.click(stop)
  expect(stopAgent).toHaveBeenCalled()
})

test('回答进行中：Esc 也能中断', () => {
  const stopAgent = vi.fn()
  renderPage({ busy: true, stopAgent })
  const textarea = screen.getByLabelText('课程问题') as HTMLTextAreaElement
  fireEvent.keyDown(textarea, { key: 'Escape' })
  expect(stopAgent).toHaveBeenCalled()
})

test('空闲时没有停止入口，发送键照常可用', () => {
  renderPage()
  expect(screen.queryByRole('button', { name: /停止/ })).toBeNull()
  expect(screen.getByRole('button', { name: /发送/ })).toBeTruthy()
})

test('被中断的实时块标「已中断」，不再显示「执行中」，已收到的正文保留', () => {
  renderPage({
    busy: false,
    agentRun: { steps: [], streamingText: '插入最多两次旋转', aborted: true },
  })
  expect(screen.getByText('已中断')).toBeTruthy()
  expect(screen.queryByText('Agent 执行中')).toBeNull()
  expect(screen.getByText(/插入最多两次旋转/)).toBeTruthy()
})

/* ---- P2 回答卡二次操作 ---- */

test('回答卡可以复制正文，复制后按钮变成「已复制」', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  renderPage({ messages: [greeting, asked, answered] })

  fireEvent.click(screen.getByRole('button', { name: '复制' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(answered.content))
  await waitFor(() => expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy())
})

test('失败的回答给出「重试」按钮，重发的是它前面那条原问题', async () => {
  const askAgent = vi.fn(async () => true)
  renderPage({ messages: [greeting, asked, failed], askAgent })

  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(askAgent).toHaveBeenCalled())
  expect(askAgent.mock.calls[0][0]).toBe('红黑树插入最多旋转几次？')
})

test('答疑页仅保留实际工具，不显示反馈、追问和快捷话术按钮', () => {
  renderPage({ messages: [greeting, asked, answered] })

  for (const name of ['有帮助', '需改进', '再展开讲讲', '能举个例子吗', '就这个内容考考我', '这和上一讲有什么关系', '考考我', '复习提纲', '易混概念']) {
    expect(screen.queryByRole('button', { name, exact: true })).toBeNull()
  }
  expect(screen.getByRole('button', { name: '复制' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '术语' })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: '课程问题' })).toBeTruthy()
})

test('用户气泡显示提问时间', () => {
  renderPage({ messages: [greeting, asked, answered] })
  /* 时间标签跟着运行环境时区走，这里只断言「提问气泡上确实有时间」 */
  expect(document.querySelectorAll('.workspace-msg-user time').length).toBe(1)
})

/* ---- P6 消息全文搜索 ---- */

test('搜索面板消息命中：显示命中片段，点击带定位目标切换会话', async () => {
  vi.mocked(api.searchMessages).mockResolvedValueOnce([
    {
      conversation_id: 'conv-0', conversation_title: '堆排序的时间复杂度',
      message_id: 'msg-hit-1', message_role: 'user',
      snippet: '……复杂度分析里提到的红黑树旋转可以类比……', created_at: '2026-10-20T14:01:00Z',
    },
  ])
  const { conversation } = renderPage()
  fireEvent.click(screen.getByRole('button', { name: '搜索会话' }))
  fireEvent.change(screen.getByLabelText('搜索会话标题'), { target: { value: '旋转' } })

  /* 标题不命中的关键词走消息级搜索：高亮关键词 + 显示会话名（标题命中的会话组照常显示） */
  await waitFor(() => {
    const mark = document.querySelector('.workspace-palette-snippet mark')
    expect(mark?.textContent).toBe('旋转')
  })
  const groups = document.querySelectorAll('.workspace-palette-group')
  expect([...groups].map((node) => node.textContent)).toEqual(['会话', '消息'])
  expect(document.querySelector('.workspace-palette-hit-title')?.textContent).toBe('堆排序的时间复杂度')

  fireEvent.click(document.querySelector('.workspace-palette-snippet')?.closest('button') as Element)
  expect(conversation.selectConversation).toHaveBeenCalledWith('conv-0', 'msg-hit-1')
})

/* ---- P3 课件收窄 ---- */
/* 「整门课程」是两步：先选档（展开课程子菜单），再点当前课程落档 */
function pickCourseScope() {
  fireEvent.click(screen.getAllByTitle('修改提问范围')[0])
  fireEvent.click(screen.getByRole('menuitemradio', { name: '整门课程' }))
  const coursePick = document.querySelector('.workspace-scope-pick')
  if (!coursePick) throw new Error('课程子菜单未展开')
  fireEvent.click(coursePick)
}

function pickGlobalScope() {
  fireEvent.click(screen.getAllByTitle('修改提问范围')[0])
  fireEvent.click(screen.getByRole('menuitemradio', { name: '全局可查' }))
}

test('课件收窄控件仅在「整门课程」档显示，点开列出当前课程课件', () => {
  renderPage()
  /* 默认课程范围：可按需收窄到本课的单份课件。 */
  const chip = screen.getByRole('button', { name: /课件 · / })
  expect(chip.textContent).toContain('全部')
  fireEvent.click(chip)
  const menu = screen.getByRole('menu', { name: '选择收窄课件' })
  expect(menu.textContent).toContain('全部课件')
  expect(menu.textContent).toContain('第 3 讲 树与二叉树')
})

test('选中课件后 payload 带消息级 material_id，范围仍是 course；切回全局档即复位', async () => {
  const askAgent = vi.fn(async () => true)
  renderPage({ askAgent, conversationId: undefined, conversations: [] })

  pickCourseScope()
  fireEvent.click(screen.getByRole('button', { name: /课件 · / }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: '第 3 讲 树与二叉树' }))
  /* 选中态：chip 标题切到该讲并高亮 */
  expect(screen.getByRole('button', { name: /课件 · 第 3 讲 树与二叉树/ }).className).toContain('is-active')

  const textarea = screen.getByLabelText('课程问题') as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: '这一讲的核心是什么？' } })
  fireEvent.keyDown(textarea, { key: 'Enter' })
  await waitFor(() => expect(askAgent).toHaveBeenCalled())
  expect(askAgent.mock.calls[0][1]).toMatchObject({ scope: 'course', materialId: 'm1' })

  /* 切回全局档：收窄复位，payload 不再带 materialId */
  pickGlobalScope()
  expect(screen.queryByRole('button', { name: /课件 · / })).toBeNull()
  fireEvent.change(textarea, { target: { value: '全局问题' } })
  fireEvent.keyDown(textarea, { key: 'Enter' })
  await waitFor(() => expect(askAgent).toHaveBeenCalledTimes(2))
  expect(askAgent.mock.calls[1][1]).toMatchObject({ scope: 'global' })
  expect(askAgent.mock.calls[1][1]).not.toHaveProperty('materialId')
})

test('没有已完成课件时不显示收窄控件', () => {
  renderPage({ materials: [{ ...material, status: 'processing' }] })
  pickCourseScope()
  expect(screen.queryByRole('button', { name: /课件 · / })).toBeNull()
})


/* ---- P9 学习模式 + P10 自测卷 ---- */

test('学习模式 chip 点击切换并随请求下发', async () => {
  const askAgent = vi.fn(async () => true)
  renderPage({ askAgent, conversationId: undefined, conversations: [] })
  const chip = screen.getByRole('button', { name: '直接答' })
  fireEvent.click(chip)
  expect(screen.getByRole('button', { name: '引导我' }).getAttribute('aria-pressed')).toBe('true')

  const textarea = screen.getByLabelText('课程问题') as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: '这个概念我搞不懂' } })
  fireEvent.keyDown(textarea, { key: 'Enter' })
  await waitFor(() => expect(askAgent).toHaveBeenCalled())
  expect(askAgent.mock.calls[0][1]).toMatchObject({ learningMode: 'guided' })
})

test('自测卷：拉题、作答、交卷判分', async () => {
  vi.mocked(api.listQuizzes).mockResolvedValueOnce([
    {
      id: 'q1', title: '行列式小测', status: 'active',
      items: [{ id: 'qi1', seq: 1, type: 'choice', stem: '行列式为零说明？', options: ['可逆', '不可逆'] }],
    },
  ])
  vi.mocked(api.submitAttempts).mockResolvedValueOnce({
    quiz_id: 'q1', status: 'completed',
    results: [{ item_id: 'qi1', seq: 1, correct: false, answer: '不可逆', explanation: '行列式为零等价于不可逆。', comment: '' }],
    score: '0/1',
  })
  renderPage({
    /* 技能卡按消息 id 分桶，挂在产生它的那轮回答下方（数据源 agentSuggestionsByMessage） */
    messages: [
      greeting,
      {
        id: 'msg-quiz-1', conversation_id: 'conv-1', role: 'assistant',
        content: '我出了一道题，请在卡片上作答。', learning_goal: null, status: 'completed',
        model_version: 'test', failure_type: null, created_at: new Date().toISOString(),
        evidence: [], mode: 'agent', sources: [],
      },
    ] as never,
    agentSuggestionsByMessage: {
      'msg-quiz-1': [{ type: 'quiz', id: 's1', quiz_id: 'q1', title: '行列式小测', item_count: 1 }],
    } as never,
    agentRun: {
      steps: [], streamingText: '',
      final: {
        type: 'final', answer: '我出了一道题，请在卡片上作答。', mode: 'agent', model_version: 'test',
        suggestions: [{ type: 'quiz', id: 's1', quiz_id: 'q1', title: '行列式小测', item_count: 1 }],
      },
    } as never,
  })

  await waitFor(() => expect(screen.getByText(/行列式为零说明/)).toBeTruthy())
  /* 点击即判：点选项立即出对错，答案区与题目分离 */
  fireEvent.click(screen.getByRole('radio', { name: /不可逆/ }))
  await waitFor(() => expect(screen.getByText(/✗ 答错了/)).toBeTruthy())
  expect(screen.getByText(/正确答案：不可逆/)).toBeTruthy()
  expect(screen.getByText(/得分 0\/1/)).toBeTruthy()
  /* 已判选项锁定：正确项高亮、其余淡化 */
  expect(document.querySelector('.quiz-item-option.is-correct')).toBeTruthy()
  expect(document.querySelector('.quiz-item-option.is-dim')).toBeTruthy()
})
