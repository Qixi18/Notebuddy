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

import { AppLayout, WorkspaceProvider } from '../src/components/AppLayout'
import { DOCK_STORAGE, DOCK_WIDTH_DEFAULT } from '../src/features/assistant/dockLayout'

afterEach(cleanup)
beforeEach(() => localStorage.clear())

const course = { id: 'c1', name: '软件工程', created_at: '2026-01-01T00:00:00Z' }
const note = {
  id: 'n1', course_id: 'c1', title: '依赖注入笔记', content_markdown: '已有正文。',
  material_id: null, section_key: null, section_order: 0, knowledge_node_id: '',
  content_origin: 'user', user_locked: false, revision_number: 3,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}
const idleConversation = {
  messages: [], busy: false, ready: true, error: undefined, agentRun: null,
  ask: async () => true, askAgent: async () => true, startNewConversation: async () => {},
}
/** 一轮已完成的问答：一条提问 + 一条带来源的回答，用于验证来源清单与回写 */
const answeredConversation = {
  ...idleConversation,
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

test.each(['/', '/forest'])('打开悬浮坞后可就地切课，历史入口只列出所选课程 (%s)', async (path) => {
  const otherCourse = { ...course, id: 'c2', name: '高等数学' }
  const past = { id: 'v1', course_id: 'c1', title: '设计模式对话' }
  const older = { id: 'v0', course_id: 'c1', title: '较早对话' }
  const otherPast = { id: 'v2', course_id: 'c2', title: '数学对话' }
  const selectAssistantCourse = vi.fn()
  const selectConversation = vi.fn()
  const router = await renderShell(path, {
    courseId: undefined, course: undefined, courses: [course, otherCourse], selectAssistantCourse,
    conversation: { ...idleConversation, conversations: [past, older, otherPast], conversationId: past.id, selectConversation },
  })
  fireEvent.click(screen.getByRole('button', { name: '打开课程学习助手' }))

  expect(await screen.findByRole('textbox', { name: '快速提问' })).toBeTruthy()
  const courses = screen.getByRole('combobox', { name: '切换答疑课程' })
  expect(courses).toHaveProperty('value', 'c1')
  expect(screen.getByRole('option', { name: '设计模式对话' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: '数学对话' })).toBeNull()
  fireEvent.change(screen.getByRole('combobox', { name: '选择历史对话' }), { target: { value: 'v0' } })
  expect(selectConversation).toHaveBeenCalledWith('v0')
  fireEvent.change(courses, { target: { value: 'c2' } })
  expect(selectAssistantCourse).toHaveBeenCalledWith('c2')
  expect(router.state.location.pathname).toBe(path)
})

test('输入区无快捷提示或占位文案，关闭重开悬浮框后保留未发送内容', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1/notebook')
  const input = screen.getByRole('textbox', { name: '快速提问' }) as HTMLTextAreaElement
  expect(input.value).toBe('')

  expect(screen.queryByRole('button', { name: '解释概念' })).toBeNull()
  expect(input.hasAttribute('placeholder')).toBe(false)
  expect(input.form?.contains(screen.getByRole('combobox', { name: '切换答疑课程' }))).toBe(true)
  expect(input.form?.contains(screen.getByRole('combobox', { name: '本次提问的作用范围' }))).toBe(true)
  fireEvent.change(input, { target: { value: '这是一段未发送的草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '收起答疑坞' }))
  fireEvent.click(screen.getByRole('button', { name: '打开课程学习助手' }))
  expect(await screen.findByRole('textbox', { name: '快速提问' })).toHaveProperty('value', '这是一段未发送的草稿')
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
    conversation: { ...idleConversation, askAgent },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  fireEvent.change(screen.getByRole('combobox', { name: '本次提问的作用范围' }), { target: { value: 'm1' } })
  expect(screen.getByRole('combobox', { name: '本次提问的作用范围' })).toHaveProperty('value', 'm1')

  fireEvent.change(screen.getByRole('textbox', { name: '快速提问' }), { target: { value: '这个概念怎么理解' } })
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

test('课程会话已提问后仍可在整门课和课件间切换，跨课程范围从新对话设置', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: true,
      conversationId: 'v1', conversations: [{ id: 'v1', course_id: 'c1', scope: 'course' }], messages: [
      { id: 'u1', conversation_id: 'v1', role: 'user', content: '什么是依赖注入？', evidence: [], status: 'completed', created_at: '' },
    ] },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  const select = screen.getByRole('combobox', { name: '本次提问的作用范围' }) as HTMLSelectElement
  const options = Array.from(select.options)
  expect(options.find((option) => option.value === '')?.disabled).toBe(false)
  expect(options.find((option) => option.value === '__global__')).toBeUndefined()
  expect(options.find((option) => option.value === 'm1')?.disabled).toBe(false)
  fireEvent.change(select, { target: { value: 'm1' } })
  fireEvent.change(select, { target: { value: '' } })
  expect(select.value).toBe('')
})

test('还没提问时：范围三档都能选', async () => {
  localStorage.setItem(DOCK_STORAGE.open, 'true')
  await renderShell('/courses/c1', {
    conversation: { ...idleConversation, hasMessages: false },
    materials: [{ id: 'm1', course_id: 'c1', lecture_title: '第 3 讲 · 设计模式' }],
  })

  const select = screen.getByRole('combobox', { name: '本次提问的作用范围' }) as HTMLSelectElement
  const options = Array.from(select.options)
  expect(options.find((option) => option.value === '')?.disabled).toBe(false)
  expect(options.find((option) => option.value === '__global__')?.disabled).toBe(false)
  expect(screen.queryByText(/范围已锁定/)).toBeNull()
})
