import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

const { createNotebook, createCourse, refreshCourses, listNotebooks, listUnboundNotebooks, moveNotebook, deleteNotebook, bulkManageNotebooks } = vi.hoisted(() => ({
  createNotebook: vi.fn(), createCourse: vi.fn(), refreshCourses: vi.fn().mockResolvedValue(undefined),
  listNotebooks: vi.fn(), listUnboundNotebooks: vi.fn().mockResolvedValue([]),
  moveNotebook: vi.fn(), deleteNotebook: vi.fn(), bulkManageNotebooks: vi.fn(),
}))

vi.mock('../src/api', () => ({ api: { createNotebook, listNotebooks, listUnboundNotebooks, moveNotebook, deleteNotebook, bulkManageNotebooks } }))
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
  moveNotebook.mockReset(); deleteNotebook.mockReset(); bulkManageNotebooks.mockReset()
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
    ? [{ id: 'n1', course_id: 'math', title: '一元微积分' }, { id: 'n2', course_id: 'math', title: '导数' }]
    : [{ id: 'n3', course_id: 'physics', title: '波动光学' }])
}

test('课程与笔记页通过同一页面切换课程和笔记视图', async () => {
  mockNotes()
  renderPage()
  await screen.findByRole('heading', { name: '数学分析' })
  expect(screen.getByRole('tab', { name: '全部课程' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: '全部笔记' }))
  await screen.findByRole('link', { name: '打开笔记：导数' })
  expect(screen.getByRole('tab', { name: '全部笔记' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryAllByRole('link', { name: '打开笔记：导数' })).toHaveLength(1)
  expect(screen.getByRole('searchbox').getAttribute('placeholder')).toBe('搜索笔记…')
})

test('已有三本时仍能从搜索结果创建第四本笔记', async () => {
  listNotebooks.mockImplementation(async (courseId: string) => courseId === 'math'
    ? ['导数', '积分', '极限'].map((title, index) => ({ id: `n${index}`, course_id: 'math', title }))
    : [])
  renderPage()
  await screen.findByRole('link', { name: '打开笔记：导数' })
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索笔记或课程' }), { target: { value: '导数' } })
  const math = screen.getByRole('region', { name: '数学分析' })
  expect(within(math).getByText('3 本笔记本')).toBeTruthy()
  createNotebook.mockResolvedValue({ id: 'fourth' })
  fireEvent.click(within(math).getByRole('button', { name: '在数学分析中新建空白笔记' }))
  expect(await screen.findByText('笔记页面')).toBeTruthy()
  expect(createNotebook).toHaveBeenCalledExactlyOnceWith('math', '未命名笔记')
})

test('按课程分组显示真实笔记数量，点击整张卡片进入笔记', async () => {
  mockNotes()
  renderPage()
  const math = await screen.findByRole('region', { name: '数学分析' })
  const physics = screen.getByRole('region', { name: '大学物理' })
  expect(within(math).getByText('2 本笔记本')).toBeTruthy()
  expect(within(physics).getByText('1 本笔记本')).toBeTruthy()
  fireEvent.click(within(math).getByRole('link', { name: '打开笔记：导数' }))
  expect(await screen.findByText('笔记页面')).toBeTruthy()
})

test('搜索笔记名时只显示匹配卡片，搜索课程名时显示该课程全部笔记', async () => {
  mockNotes()
  renderPage()
  await screen.findByRole('link', { name: '打开笔记：导数' })
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索笔记或课程' }), { target: { value: '导数' } })
  expect(screen.getByRole('link', { name: '打开笔记：导数' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: '打开笔记：一元微积分' })).toBeNull()
  expect(screen.queryByRole('region', { name: '大学物理' })).toBeNull()
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索笔记或课程' }), { target: { value: '大学物理' } })
  expect(screen.getByRole('link', { name: '打开笔记：波动光学' })).toBeTruthy()
})

test('侧边栏创建课程状态仍由课程页处理', async () => {
  mockNotes()
  createCourse.mockResolvedValue({ id: 'new', name: '软件工程' })
  renderPage({ pathname: '/courses', state: { openCreateCourse: true } })
  fireEvent.change(await screen.findByLabelText('课程名称'), { target: { value: '软件工程' } })
  fireEvent.click(screen.getByRole('button', { name: '确认新建' }))
  await waitFor(() => expect(createCourse).toHaveBeenCalledWith('软件工程'))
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
  ['课程“数学分析”的更多操作', '重命名课程', '重命名课程'],
  ['“一元微积分”的更多操作', '重命名', '重命名笔记'],
])('%s 打开的重命名遮罩挂载在窗口根部', async (triggerName, menuItemName, dialogName) => {
  mockNotes()
  renderPage()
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

test('单篇笔记移动成功后立即显示在目标课程', async () => {
  mockNotes()
  moveNotebook.mockResolvedValue({ id: 'n1', course_id: 'physics', title: '一元微积分', updated_at: '2026-10-07T07:07:57' })
  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: '“一元微积分”的更多操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '移动到其他课程' }))
  fireEvent.change(screen.getByLabelText('目标课程'), { target: { value: 'physics' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  const target = screen.getByRole('region', { name: '大学物理' })
  expect((await within(target).findByRole('link', { name: '打开笔记：一元微积分' })).getAttribute('href')).toBe('/courses/physics/notebooks/n1')
  expect(within(screen.getByRole('region', { name: '数学分析' })).queryByRole('link', { name: '打开笔记：一元微积分' })).toBeNull()
})

test('单篇删除成功后提供回收站入口', async () => {
  mockNotes()
  deleteNotebook.mockResolvedValue(undefined)
  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: '“一元微积分”的更多操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '删除' }))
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
  renderPage()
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
