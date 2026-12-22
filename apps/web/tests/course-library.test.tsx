import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

const { createNotebook, createCourse, refreshCourses, listNotebooks, listUnboundNotebooks, setNotebookAssociations, deleteNotebook, bulkManageNotebooks } = vi.hoisted(() => ({
  createNotebook: vi.fn(), createCourse: vi.fn(), refreshCourses: vi.fn().mockResolvedValue(undefined),
  listNotebooks: vi.fn(), listUnboundNotebooks: vi.fn().mockResolvedValue([]),
  setNotebookAssociations: vi.fn(), deleteNotebook: vi.fn(), bulkManageNotebooks: vi.fn(),
}))

vi.mock('../src/api', () => ({ api: { getCourseOverview: async () => ({ counts: { materials: 0 } }), createNotebook, listNotebooks, listUnboundNotebooks, setNotebookAssociations, deleteNotebook, bulkManageNotebooks } }))
vi.mock('../src/components/AppLayout', () => {
  const courses = [
    { id: 'math', name: '数学分析', description: null, created_at: '2026-10-07T07:07:57' },
    { id: 'physics', name: '大学物理', description: null, created_at: '2026-10-07T07:07:49' },
  ]
  return { useWorkspace: () => ({
    courses,
    coursesLoading: false,
    createCourse,
    refreshCourses,
  }) }
})

import { CourseLibraryPage } from '../src/pages/CourseLibraryPage'

afterEach(() => {
  cleanup()
  createNotebook.mockReset(); createCourse.mockReset(); refreshCourses.mockClear(); listNotebooks.mockReset()
  listUnboundNotebooks.mockReset().mockResolvedValue([])
  setNotebookAssociations.mockReset(); deleteNotebook.mockReset(); bulkManageNotebooks.mockReset()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

function renderPage(initialEntry: string | { pathname: string; state: object } = '/courses') {
  render(<MemoryRouter initialEntries={[initialEntry]}>
    <Routes>
      <Route path="/courses" element={<CourseLibraryPage />} />
      <Route path="/courses/:courseId" element={<div>课程页面</div>} />
      <Route path="/courses/:courseId/notebooks/:notebookId" element={<div>笔记页面</div>} />
    </Routes>
  </MemoryRouter>)
}

function mockNotes() {
  listNotebooks.mockImplementation(async (courseId: string) => courseId === 'math'
    ? [{ id: 'n1', updated_at: '2026-01-01', course_id: 'math', title: '一元微积分' }, { id: 'n2', updated_at: '2026-01-01', course_id: 'math', title: '导数' }]
    : [{ id: 'n3', updated_at: '2026-01-01', course_id: 'physics', title: '波动光学' }])
}

test('课程与笔记页通过同一页面切换课程和笔记视图', async () => {
  mockNotes()
  renderPage()
  await screen.findByRole('link', { name: '进入课程：数学分析' })
  expect(screen.getByRole('tab', { name: '全部课程' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: '全部笔记' }))
  await screen.findByRole('link', { name: '打开笔记：导数' })
  expect(screen.getByRole('tab', { name: '全部笔记' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryAllByRole('link', { name: '打开笔记：导数' })).toHaveLength(1)
  expect(screen.getByRole('searchbox').getAttribute('placeholder')).toBe('搜索笔记…')
})

test('搜索课程无结果时带关键词转到笔记，保留相同 ID 的唯一卡片', async () => {
  listNotebooks.mockResolvedValue([{ id: 'n1', updated_at: '2026-01-01', title: '导数' }])
  renderPage()
  await screen.findByRole('link', { name: '进入课程：数学分析' })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '导数' } })
  fireEvent.click(screen.getByText('搜索全部笔记'))
  expect(screen.getByDisplayValue('导数')).toBeTruthy()
  expect(screen.getAllByRole('link', { name: '打开笔记：导数' })).toHaveLength(1)
  expect(screen.getByText('+1')).toBeTruthy()
})

test('空课程可进入独立详情', async () => {
  listNotebooks.mockResolvedValue([])
  renderPage()
  fireEvent.click(await screen.findByRole('link', { name: '进入课程：大学物理' }))
  expect(await screen.findByText('课程页面')).toBeTruthy()
})

test('新建第四篇笔记时仍能选择原课程', async () => {
  listNotebooks.mockResolvedValue([1,2,3].map(id => ({ id: String(id), title: String(id), updated_at: '2026-01-01' })))
  renderPage('/courses?view=notes')
  await screen.findByRole('link', { name: '打开笔记：3' })
  fireEvent.click(screen.getByText(/新建 ▾/))
  fireEvent.click(screen.getByText('新建笔记'))
  fireEvent.click(within(screen.getByRole('group', { name: '课程（可选）' })).getByLabelText('数学分析'))
  expect((within(screen.getByRole('group', { name: '课程（可选）' })).getByLabelText('数学分析') as HTMLInputElement).checked).toBe(true)
})

test('侧边栏创建课程状态仍由课程页处理', async () => {
  mockNotes()
  createCourse.mockResolvedValue({ id: 'new', name: '软件工程' })
  renderPage({ pathname: '/courses', state: { openCreateCourse: true } })
  fireEvent.change(await screen.findByLabelText('课程名称'), { target: { value: '软件工程' } })
  fireEvent.click(screen.getByRole('button', { name: '确认新建' }))
  await waitFor(() => expect(createCourse).toHaveBeenCalledWith('软件工程', 'book', 'sage'))
  await waitFor(() => expect(refreshCourses).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.queryByLabelText('课程名称')).toBeNull())
})

test('宽屏课程菜单紧贴实际触发按钮，按 Escape 返回按钮', async () => {
  vi.stubGlobal('innerWidth', 2505)
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.course-notes-group-heading')) return new DOMRect(236, 152, 2215, 58)
    if (this.matches('.course-group-menu-trigger')) return new DOMRect(2413, 164, 38, 34)
    if (this.matches('#course-group-menu')) return new DOMRect(0, 0, 164, 94)
    return originalRect.call(this)
  })
  mockNotes()
  renderPage()
  const trigger = await screen.findByRole('button', { name: '课程“数学分析”的更多操作' })
  fireEvent.click(trigger)
  const menu = screen.getByRole('menu')
  const right = parseFloat(menu.style.left) + menu.getBoundingClientRect().width
  expect(Math.abs(right - trigger.getBoundingClientRect().right)).toBeLessThanOrEqual(8)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test.each([
  ['课程“数学分析”的更多操作', '编辑课程', '编辑课程'],
  ['“一元微积分”的更多操作', '重命名', '重命名笔记'],
])('%s 打开的重命名遮罩挂载在窗口根部', async (triggerName, menuItemName, dialogName) => {
  mockNotes()
  renderPage(menuItemName === '重命名' ? '/courses?view=notes' : '/courses')
  fireEvent.click(await screen.findByRole('button', { name: triggerName }))
  fireEvent.click(screen.getByRole('menuitem', { name: menuItemName }))

  const dialog = screen.getByRole('dialog', { name: dialogName })
  const backdrop = dialog.closest('.course-notes-dialog-backdrop')
  expect(backdrop?.parentElement).toBe(document.body)
  fireEvent.mouseDown(dialog)
  expect(screen.getByRole('dialog', { name: dialogName })).toBe(dialog)
  fireEvent.mouseDown(backdrop!)
  expect(screen.queryByRole('dialog', { name: dialogName })).toBeNull()
})

test('单篇笔记添加标签保留原课程', async () => {
  mockNotes()
  renderPage('/courses?view=notes')
  fireEvent.click(await screen.findByRole('button', { name: '“一元微积分”的更多操作' }))
  fireEvent.click(screen.getByText('管理课程标签'))
  fireEvent.click(within(screen.getByRole('dialog')).getByLabelText('大学物理'))
  fireEvent.click(screen.getByText('保存课程标签'))
  await waitFor(() => expect(setNotebookAssociations).toHaveBeenCalledWith('n1', ['math','physics']))
})

test('单篇删除成功后提供回收站入口', async () => {
  mockNotes()
  deleteNotebook.mockResolvedValue(undefined)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  renderPage('/courses?view=notes')
  fireEvent.click(await screen.findByRole('button', { name: '“一元微积分”的更多操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '移入回收站' }))
  const status = await screen.findByRole('status')
  expect(status.textContent).toContain('已移入回收站')
  expect(within(status.parentElement!).getByRole('link', { name: '前往回收站' }).getAttribute('href')).toBe('/recycle')
  expect(screen.queryByRole('link', { name: '打开笔记：一元微积分' })).toBeNull()
})

test('批量删除成功不因后续列表不可读而报告失败', async () => {
  mockNotes()
  bulkManageNotebooks.mockImplementation(async () => {
    listUnboundNotebooks.mockRejectedValue(new Error('列表暂时不可读取'))
    return { action: 'delete', affected: 2 }
  })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  renderPage('/courses?view=notes')
  await screen.findByRole('link', { name: '打开笔记：一元微积分' })
  fireEvent.click(screen.getByRole('button', { name: '批量管理' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '选择笔记：一元微积分' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '选择笔记：波动光学' }))
  fireEvent.click(screen.getByRole('button', { name: '批量删除' }))
  expect((await screen.findByRole('status')).textContent).toContain('已将 2 篇笔记移入回收站')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('link', { name: '打开笔记：一元微积分' })).toBeNull()
  expect(screen.queryByRole('link', { name: '打开笔记：波动光学' })).toBeNull()
  expect(screen.getByRole('link', { name: '打开笔记：导数' })).toBeTruthy()
})

test('全部笔记忽略旧链接的课程筛选，仍可搜索和切换显示方式', async () => {
  mockNotes()
  renderPage('/courses?view=notes&course=math')
  await screen.findByRole('link', { name: '打开笔记：波动光学' })
  expect(screen.getByRole('link', { name: '打开笔记：导数' })).toBeTruthy()
  expect(screen.queryByText('按课程筛选')).toBeNull()
  expect(screen.queryByLabelText('笔记筛选')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '列表' }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '不存在的笔记' } })
  expect(await screen.findByText('没有匹配的笔记')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
  expect(await screen.findByRole('link', { name: '打开笔记：波动光学' })).toBeTruthy()
})
