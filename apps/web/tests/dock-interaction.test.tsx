import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'


vi.mock('../src/components/SettingsPanel', () => ({ SettingsPanel: () => null }))
/* 悬浮坞在非课程页会自己拉一份资料列表；测试里不打真实请求 */

vi.mock('../src/api', () => ({
  ApiError: class ApiError extends Error { status = 0 },
  api: {
    listMaterials: vi.fn(async () => []),
    listNotebooks: vi.fn(async () => []),
    updateNote: vi.fn(async () => ({ title: '依赖注入笔记' })),
    listSuggestions: vi.fn(async () => []),
    reviewSuggestion: vi.fn(async () => ({ title: '依赖注入笔记' })),
  },
}))

import { api } from '../src/api'
import { AppLayout, WorkspaceProvider } from '../src/components/AppLayout'
import { DOCK_STORAGE, DOCK_WIDTH_DEFAULT } from '../src/features/assistant/dockLayout'

afterEach(cleanup)
beforeEach(() => {
  localStorage.clear()
  /* 恢复 api mock 的默认实现，避免某用例的 mockImplementation 泄漏到后续用例 */
  vi.mocked(api.listNotebooks).mockImplementation(async () => [] as never)
})

const course = { id: 'c1', name: '软件工程', created_at: '2026-01-01T00:00:00Z' }
const note = {
  id: 'n1', course_id: 'c1', title: '依赖注入笔记', content_markdown: '已有正文。',
  material_id: null, section_key: null, section_order: 0, knowledge_node_id: '',
  content_origin: 'user', user_locked: false, revision_number: 3,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}
const idleConversation = {
  messages: [], busy: false, ready: true, hasMessages: false, error: undefined, agentRun: null,
  ask: async () => true, askAgent: async () => true, startNewConversation: async () => {},
}
/** 一轮已完成的问答：一条提问 + 一条带来源的回答，用于验证来源清单与回写 */
const answeredConversation = {
  ...idleConversation,
  hasMessages: true,
  messages: [
    { id: 'u1', conversation_id: 'v1', role: 'user', content: '什么是依赖注入？', evidence: [], status: 'completed', created_at: '' },
    {
      id: 'a1', conversation_id: 'v1', role: 'assistant', content: '依赖注入是一种……', evidence: [],
      status: 'completed', created_at: '', mode: 'deepseek-rag',
      sources: [
        { source_type: 'course_material', material_id: 'm1', lecture_title: '第 3 讲 · 设计模式', page_number: 3, snippet: '课件公式 $x^2$' },
        { source_type: 'web', url: 'https://example.com/di', site_name: 'Example', title: '依赖注入概览', snippet: '网络补充说明' },
      ],
    },
  ],
}
const workspace = {
  courseId: 'c1',
  course,
  courses: [course],
  conversationCourseId: 'c1',
  materials: [],
  selectedNote: undefined,
  noteDirty: false,
  noteSaving: false,
  openMaterialSource: () => {},
  refreshCurrentNotes: async () => {},
  teacherPersona: 'elf',
  conversation: idleConversation,
  error: undefined,
  setError: () => {},
  setEditingNote: () => {},
} as never

async function renderShell(initialEntry: string, overrides: Record<string, unknown> = {}) {
  const value = { ...(workspace as Record<string, unknown>), ...overrides }
  const router = createMemoryRouter(
    [{ path: '*', element: <WorkspaceProvider value={value as never}><AppLayout /></WorkspaceProvider> }],
    { initialEntries: [initialEntry] },
  )
  render(<RouterProvider router={router} />)
  const dockExpected = initialEntry !== '/recycle' && !initialEntry.endsWith('/assistant')
  if (dockExpected && localStorage.getItem(DOCK_STORAGE.open) === 'true') {
    await screen.findByRole('complementary', { name: '课程学习助手' }, { timeout: 5000 })
  }
  return router
}

function shell() {
  return document.querySelector('.app-shell') as HTMLElement
}

/** jsdom 不做布局，clientWidth 恒为 0；上限按外壳宽度算，所以给它一个真实值 */
function stubShellWidth(width: number) {
  Object.defineProperty(shell(), 'clientWidth', { configurable: true, value: width })
}

function dockWidthVar() {
  return shell().style.getPropertyValue('--dock-w')
}

function grip() {
  return screen.getByRole('separator', { name: /拖拽调整答疑坞宽度/ })
}

test('抽屉收起时，右下角悬浮球是唯一入口；点开后悬浮球让位给抽屉', async () => {
  await renderShell('/courses/c1/notebook')
  const fab = screen.getByRole('button', { name: '打开课程学习助手' })
  expect(document.querySelector('.assistant-dock')).toBeNull()

  fireEvent.click(fab)
  await screen.findByRole('complementary', { name: '课程学习助手' }, { timeout: 5000 })
  expect(document.querySelector('.assistant-dock')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '打开课程学习助手' })).toBeNull()
  expect(localStorage.getItem(DOCK_STORAGE.open)).toBe('true')
})

test('抽屉里的收起按钮把入口还给悬浮球，并记住收起状态', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook')
  expect(document.querySelector('.assistant-dock')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '收起答疑坞' }))
  expect(document.querySelector('.assistant-dock')).toBeNull()
  expect(screen.getByRole('button', { name: '打开课程学习助手' })).toBeTruthy()
  expect(localStorage.getItem(DOCK_STORAGE.open)).toBe('false')
})

test('悬浮球全局常驻：首页、知识森林、课程页都能唤起抽屉', async () => {
  for (const pathname of ['/', '/forest', '/courses/c1/notebook']) {
    localStorage.clear() // 每轮都从「收起」起步，否则上一轮的展开状态会让悬浮球不再渲染
    await renderShell(pathname)
    fireEvent.click(screen.getByRole('button', { name: '打开课程学习助手' }))
    await screen.findByRole('complementary', { name: '课程学习助手' }, { timeout: 5000 })
    expect(document.querySelector('.assistant-dock'), pathname).toBeTruthy()
    expect(localStorage.getItem(DOCK_STORAGE.open), pathname).toBe('true')
    cleanup()
  }
})

test('回收站不提供悬浮球与抽屉，且不改变记住的展开状态', async () => {
  await renderShell('/recycle')
  expect(screen.queryByRole('button', { name: '打开课程学习助手' })).toBeNull()
  expect(document.querySelector('.assistant-dock')).toBeNull()
  cleanup()

  // 展开态进入回收站也只是不显示，不写回开关；离开后原样恢复
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/recycle')
  expect(screen.queryByRole('button', { name: '打开课程学习助手' })).toBeNull()
  expect(document.querySelector('.assistant-dock')).toBeNull()
  expect(localStorage.getItem(DOCK_STORAGE.open)).toBe('true')
  cleanup()

  await renderShell('/courses/c1/notebook')
  expect(document.querySelector('.assistant-dock')).toBeTruthy()
})

test('答疑页整页不提供悬浮球与抽屉（那一页本身就是完整助手）', async () => {
  await renderShell('/courses/c1/assistant')
  expect(screen.queryByRole('button', { name: '打开课程学习助手' })).toBeNull()
  expect(document.querySelector('.assistant-dock')).toBeNull()
  cleanup()

  // 已记录为展开态时也不能在该页弹出抽屉
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/assistant')
  expect(document.querySelector('.assistant-dock')).toBeNull()
})

test.each(['/', '/forest'])('打开悬浮坞后总范围选择器可切课，历史入口只列出所选课程 (%s)', async (path) => {
  const otherCourse = { ...course, id: 'c2', name: '高等数学' }
  const past = { id: 'v1', course_id: 'c1', title: '设计模式对话' }
  const older = { id: 'v0', course_id: 'c1', title: '较早对话' }
  const otherPast = { id: 'v2', course_id: 'c2', title: '数学对话' }
  const selectConversation = vi.fn()
  const selectAssistantCourse = vi.fn()
  const startNewConversation = vi.fn(async () => {})
  const router = await renderShell(path, {
    courseId: undefined, course: undefined, courses: [course, otherCourse], selectAssistantCourse,
    conversation: { ...idleConversation, hasMessages: true, conversations: [past, older, otherPast], conversationId: past.id, selectConversation, startNewConversation },
  })
  fireEvent.click(screen.getByRole('button', { name: '打开课程学习助手' }))

  expect(await screen.findByRole('textbox', { name: '课程问题' })).toBeTruthy()
  const scopeTrigger = screen.getByRole('button', { name: '选择范围' })
  expect(scopeTrigger.textContent).toContain('软件工程')
  /* 历史默认折叠，点顶栏「历史」才展开；面板只列所选课程的会话 */
  expect(screen.queryByRole('button', { name: /^设计模式对话/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
  expect(screen.getByRole('button', { name: /^设计模式对话/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^数学对话/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^较早对话/ }))
  expect(selectConversation).toHaveBeenCalledWith('v0')
  /* 总范围选择器选另一门课 → 一律进入新对话 */
  fireEvent.click(scopeTrigger)
  fireEvent.click(screen.getByRole('menuitemradio', { name: /高等数学/ }))
  expect(startNewConversation).toHaveBeenCalled()
  expect(router.state.location.pathname).toBe(path)
})

test('关闭重开悬浮框后保留未发送草稿，输入区与欢迎页同款', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook', { conversation: { ...idleConversation, hasMessages: true } })
  const input = screen.getByRole('textbox', { name: '课程问题' }) as HTMLTextAreaElement
  expect(input.value).toBe('')
  expect(document.querySelector('.assistant-dock-compose .workspace-composer.is-compact')).toBeTruthy()
  expect(screen.getByRole('button', { name: '选择范围' })).toBeTruthy()

  fireEvent.change(input, { target: { value: '这是一段未发送的草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '收起答疑坞' }))
  fireEvent.click(screen.getByRole('button', { name: '打开课程学习助手' }))
  expect(await screen.findByRole('textbox', { name: '课程问题' })).toHaveProperty('value', '这是一段未发送的草稿')
})

test('回答后展示来源清单与回答模式，检索结果显性化', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook', { conversation: answeredConversation })

  expect(screen.getByText('回答依据 · 2 条')).toBeTruthy()
  const sources = document.querySelector('.assistant-dock-sources')
  expect(sources?.textContent).toContain('第 3 讲 · 设计模式')
  expect(sources?.textContent).toContain('依赖注入概览')
  expect(sources?.querySelector('.katex math')).toBeTruthy()
  expect(document.querySelector('.assistant-dock-mode')?.textContent).toContain('依据课程课件')
})

test('作用范围可收窄到某份课件，并随提问一起带给后端', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const askAgent = vi.fn(async () => true)
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: true, askAgent },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  fireEvent.click(screen.getByRole('button', { name: /课件/ }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: '第 3 讲 · 设计模式' }))

  fireEvent.change(screen.getByRole('textbox', { name: '课程问题' }), { target: { value: '这个概念怎么理解' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(askAgent).toHaveBeenCalledWith('这个概念怎么理解', {
    scope: 'course', materialId: 'm1', notebookContext: undefined,
  }))
})

test('资料页与 Notebook 页都不显示旧 Note/正文写回入口', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/materials', { conversation: answeredConversation, selectedNote: note })
  expect(screen.queryByRole('button', { name: '写入当前笔记' })).toBeNull()
  cleanup()

  await renderShell('/courses/c1/notebook', { conversation: answeredConversation, selectedNote: note })
  expect(screen.queryByRole('button', { name: '写入当前笔记' })).toBeNull()
  expect(screen.queryByRole('button', { name: '插入到选区后' })).toBeNull()
})

test('拖分界条实时改宽：往左拖变宽，宽度写进 CSS 变量并落进 localStorage', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook')
  stubShellWidth(1400)

  fireEvent.pointerDown(grip(), { clientX: 300, pointerId: 1 })
  expect(shell().className).toContain('app-shell-dock-resizing')
  fireEvent.pointerMove(window, { clientX: 180, pointerId: 1 })
  expect(dockWidthVar()).toBe('460px')
  fireEvent.pointerUp(window, { pointerId: 1 })

  expect(shell().className).not.toContain('app-shell-dock-resizing')
  expect(localStorage.getItem(DOCK_STORAGE.width)).toBe('460')
})

test('宽度上限是外壳总宽的 72%，拖过头只停在边界', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook')
  stubShellWidth(1000)

  fireEvent.pointerDown(grip(), { clientX: 300, pointerId: 1 })
  fireEvent.pointerMove(window, { clientX: -2000, pointerId: 1 })
  expect(dockWidthVar()).toBe('720px')
  fireEvent.pointerUp(window, { pointerId: 1 })
})

test('拖得太窄松手视为「我要关掉」：抽屉收合，宽度记回默认值', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook')
  stubShellWidth(1400)

  fireEvent.pointerDown(grip(), { clientX: 300, pointerId: 1 })
  fireEvent.pointerMove(window, { clientX: 820, pointerId: 1 })
  fireEvent.pointerUp(window, { pointerId: 1 })

  expect(document.querySelector('.assistant-dock')).toBeNull()
  expect(screen.getByRole('button', { name: '打开课程学习助手' })).toBeTruthy()
  expect(localStorage.getItem(DOCK_STORAGE.width)).toBe(String(DOCK_WIDTH_DEFAULT))
})

test('双击分界条复位到默认宽度', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  localStorage.setItem(DOCK_STORAGE.width, '520')
  await renderShell('/courses/c1/notebook')
  stubShellWidth(1400)
  expect(dockWidthVar()).toBe('520px')

  fireEvent.doubleClick(grip())
  expect(dockWidthVar()).toBe(`${DOCK_WIDTH_DEFAULT}px`)
})

test('方向键可以微调宽度，外壳宽度变量随之更新', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook')
  stubShellWidth(1400)

  fireEvent.keyDown(grip(), { key: 'ArrowLeft' })
  expect(dockWidthVar()).toBe('364px')
  fireEvent.keyDown(grip(), { key: 'ArrowRight' })
  expect(dockWidthVar()).toBe('340px')
})

/* ---- P1 中断：坞内也有停止入口 ---- */

test('回答进行中：坞里的发送键变「停止」，点它就中断', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const stopAgent = vi.fn()
  await renderShell('/courses/c1/notebook', {
    conversation: { ...idleConversation, busy: true, agentRun: { steps: [], streamingText: '' }, stopAgent },
  })

  expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '停止' }))
  expect(stopAgent).toHaveBeenCalled()
})

/* ---- P5b 悬浮坞锁定对齐 ---- */

test('对话中选范围但该范围无会话：进入新对话并把范围设为所选', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const startNewConversation = vi.fn(async () => {})
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: true, startNewConversation,
      conversationId: 'v1', conversations: [
        { id: 'v1', course_id: 'c1', scope: 'course', updated_at: '2026-12-14T09:00:00Z' },
      ], messages: [
      { id: 'u1', conversation_id: 'v1', role: 'user', content: '什么是依赖注入？', evidence: [], status: 'completed', created_at: '' },
    ] },
  })

  fireEvent.click(screen.getByRole('button', { name: '选择范围' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /全局可查/ }))
  /* 无匹配会话时走「新建对话」而非跳转（新建后范围由 fresh key 设为全局） */
  expect(startNewConversation).toHaveBeenCalled()
})

test('对话中选范围：即使该范围已有会话也进入新对话，不跳转', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const selectConversation = vi.fn()
  const startNewConversation = vi.fn(async () => {})
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: true, selectConversation, startNewConversation,
      conversationId: 'v1', conversations: [
        { id: 'v1', course_id: 'c1', scope: 'course', updated_at: '2026-12-14T09:00:00Z' },
        { id: 'g2', course_id: 'c1', scope: 'global', updated_at: '2026-12-14T10:00:00Z' },
      ], messages: [
      { id: 'u1', conversation_id: 'v1', role: 'user', content: '什么是依赖注入？', evidence: [], status: 'completed', created_at: '' },
    ] },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  fireEvent.click(screen.getByRole('button', { name: '选择范围' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /全局可查/ }))
  /* 一律新建，不跳到已有的 g2 */
  expect(startNewConversation).toHaveBeenCalled()
  expect(selectConversation).not.toHaveBeenCalled()
  /* 课件收窄仍在本轮可用 */
  expect(screen.getByRole('button', { name: /课件/ })).toBeTruthy()
})

test('总范围选择器：一级全局+课程，悬浮课程展开该课程笔记二级', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  vi.mocked(api.listNotebooks).mockImplementation(async (courseId: string) => courseId === 'c2' ? [
    { id: 'nb1', course_id: 'c2', title: '组合数学笔记', tree_slot: 0, display_order: 0, order_revision: 0,
      is_default: false, created_at: '', updated_at: '' },
  ] as never : [] as never)
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: true },
    courses: [course, { ...course, id: 'c2', name: '高等数学' }],
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  fireEvent.click(screen.getByRole('button', { name: '选择范围' }))
  expect(screen.getByRole('menuitemradio', { name: /全局可查/ })).toBeTruthy()
  expect(screen.getByRole('menuitemradio', { name: /高等数学/ })).toBeTruthy()
  expect(screen.queryByText(/范围已锁定/)).toBeNull()
  /* 悬浮课程 → 200ms 后加载笔记，点笔记进入 notebook 范围 */
  const courseItem = screen.getByRole('menuitemradio', { name: /高等数学/ })
  fireEvent.mouseEnter(courseItem.parentElement!)
  expect(await screen.findByRole('menuitemradio', { name: '组合数学笔记' }, { timeout: 2000 })).toBeTruthy()
})

test('复习入口在输入框工具条（非顶栏），点击打开错题本', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: true },
    courses: [course, { ...course, id: 'c2', name: '高等数学' }],
  })

  const review = screen.getByRole('button', { name: '打开错题本' })
  expect(review.closest('.workspace-quick-actions')).toBeTruthy()
  expect(document.querySelector('.assistant-dock-topbar')?.textContent).not.toContain('复习')
})

/* ---- 空会话欢迎页（复用答疑页欢迎骨架） ---- */

test('空会话在悬浮坞显示欢迎页：桌宠、引导卡与历史会话', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const past = { id: 'v1', course_id: 'c1', title: '设计模式对话', updated_at: '2026-12-14T10:00:00Z' }
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, conversations: [past], conversationId: undefined },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  expect(screen.getByText('问我任何关于「软件工程」的问题')).toBeTruthy()
  expect(document.querySelector('.assistant-welcome.is-dock')).toBeTruthy()
  expect(document.querySelector('.assistant-welcome-mascot .teacher-character')).toBeTruthy()
  expect(screen.getByRole('button', { name: /这门课最重要的三个概念/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: '历史对话' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '选择范围' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '打开错题本' })).toBeTruthy()
  /* 历史默认折叠：未点「历史」时会话项不可见 */
  expect(screen.queryByRole('button', { name: /^设计模式对话/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
  expect(screen.getByRole('button', { name: /^设计模式对话/ })).toBeTruthy()
  expect(screen.queryByText('最近对话')).toBeNull()
  expect(screen.queryByText('暂无消息')).toBeNull()
})

test('欢迎页点引导卡：把示例问题填进输入框，不自动发送', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const askAgent = vi.fn(async () => true)
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, askAgent },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  fireEvent.click(screen.getByRole('button', { name: /这门课最重要的三个概念/ }))
  const input = screen.getByRole('textbox', { name: '课程问题' }) as HTMLTextAreaElement
  expect(input.value).toBe('这门课最重要的三个概念是什么？')
  expect(askAgent).not.toHaveBeenCalled()
})

test('欢迎页点历史会话：切到该会话并离开欢迎页', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const past = { id: 'v1', course_id: 'c1', title: '设计模式对话', updated_at: '2026-12-14T10:00:00Z' }
  const selectConversation = vi.fn()
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, conversations: [past], selectConversation },
  })

  fireEvent.click(screen.getByRole('button', { name: '历史对话' }))
  fireEvent.click(screen.getByRole('button', { name: /^设计模式对话/ }))
  expect(selectConversation).toHaveBeenCalledWith('v1')
})

test('欢迎页发问后交给坞内提交逻辑，带课程范围', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  const askAgent = vi.fn(async () => true)
  await renderShell('/courses/c1', { conversation: { ...idleConversation, askAgent } })

  const input = screen.getByRole('textbox', { name: '课程问题' })
  fireEvent.change(input, { target: { value: '这个概念怎么理解' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(askAgent).toHaveBeenCalledWith('这个概念怎么理解', {
    scope: 'course', materialId: undefined, notebookContext: undefined,
  }))
})
