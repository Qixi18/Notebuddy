import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { resolveActiveNav } from '../src/features/navigation/sidebarNav'

const {
  listCourses, getCourseOverview, listNotebooks, listUnboundNotebooks,
  bulkManageNotebooks, createUnboundNotebook, removeNotebookAssociation,
  linkMaterialToNotebook, listPages, visitCourse, uploadNotebookCover,
} = vi.hoisted(() => ({
  listCourses: vi.fn(),
  getCourseOverview: vi.fn(),
  listNotebooks: vi.fn(),
  listUnboundNotebooks: vi.fn(),
  bulkManageNotebooks: vi.fn(),
  createUnboundNotebook: vi.fn(),
  removeNotebookAssociation: vi.fn(),
  linkMaterialToNotebook: vi.fn(),
  listPages: vi.fn(),
  uploadNotebookCover: vi.fn(),
  visitCourse: vi.fn().mockResolvedValue({ last_opened_at: '2026-12-21T10:00:00Z' }),
}))

vi.mock('../src/api', () => ({
  api: {
    listCourses, getCourseOverview, listNotebooks, listUnboundNotebooks,
    bulkManageNotebooks, createUnboundNotebook, removeNotebookAssociation,
    linkMaterialToNotebook, listPages, visitCourse, uploadNotebookCover,
    setNotebookAssociations: vi.fn(),
    deleteNotebook: vi.fn(),
    deleteMaterial: vi.fn(),
    uploadMaterial: vi.fn(),
    retryMaterial: vi.fn(),
    removeMaterialFromCourse: vi.fn(),
    listCourseResources: vi.fn().mockResolvedValue({ items: [], folders: [], tags: [] }),
  },
}))

import { api } from '../src/api'
import { CourseDetailPage } from '../src/pages/CourseDetailPage'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.clearAllMocks()
})

function setupCourseMocks() {
  listCourses.mockResolvedValue([
    { id: 'c1', name: '数据结构与算法', description: null, created_at: '2026-01-01' },
    { id: 'c2', name: '离散数学', description: null, created_at: '2026-01-01' },
  ])
  getCourseOverview.mockResolvedValue({
    course_id: 'c1',
    name: '数据结构与算法',
    counts: { notebooks: 1, sections: 2, materials: 1, materials_needing_attention: 0, generation_running: 0, generation_failed: 0 },
    notebooks: [],
    materials: [{
      id: 'm1', title: '01 线性表', filename: '01-linear.pdf', status: 'completed',
      size_bytes: 2048, download_url: '/api/v1/materials/m1/download',
      linked_notebooks: [], page_count: 1, asset_id: 'm1', parse_run_id: null,
      quality_status: null, generation_allowed: true, quality_reason: null, deleted_at: null,
    }],
    generation_jobs: [],
  })
  listNotebooks.mockImplementation(async (cid: string) => cid === 'c1'
    ? [{ id: 'n1', course_id: 'c1', title: '线性表', updated_at: '2026-12-21', created_at: '2026-12-20' }]
    : [{ id: 'n2', course_id: 'c2', title: '图的遍历', updated_at: '2026-12-21', created_at: '2026-12-20' }])
  listUnboundNotebooks.mockResolvedValue([
    { id: 'n3', title: '排序实验', updated_at: '2026-12-21', created_at: '2026-12-20' },
  ])
}

function renderDetail() {
  render(<MemoryRouter initialEntries={['/courses/c1']}>
    <Routes>
      <Route path="/courses/:courseId" element={<CourseDetailPage />} />
      <Route path="/courses/:courseId/notebooks/:notebookId" element={<div>编辑器页面</div>} />
    </Routes>
  </MemoryRouter>)
}

test('侧边栏导航对直达单篇笔记 /notebooks/:id 保持高亮', () => {
  expect(resolveActiveNav('/notebooks/nb-123')).toBe('courses')
  expect(resolveActiveNav('/notebooks/unbound/nb-123')).toBe('courses')
  expect(resolveActiveNav('/courses/c1')).toBe('courses')
})

test('课程详情添加已有笔记弹窗灰显已在课程内笔记，并支持按课程筛选与添加', async () => {
  setupCourseMocks()
  bulkManageNotebooks.mockResolvedValue({ action: 'associate', affected: 1 })
  renderDetail()

  await screen.findByRole('heading', { name: '数据结构与算法' })
  fireEvent.click(screen.getByRole('button', { name: '添加已有笔记' }))
  const dialog = await screen.findByRole('dialog', { name: '添加笔记到「数据结构与算法」' })

  const existingCheckbox = within(dialog).getByLabelText(/线性表/) as HTMLInputElement
  expect(existingCheckbox.disabled).toBe(true)

  const targetCheckbox = within(dialog).getByLabelText(/排序实验/) as HTMLInputElement
  expect(targetCheckbox.disabled).toBe(false)
  fireEvent.click(targetCheckbox)
  fireEvent.click(within(dialog).getByRole('button', { name: '添加 1 篇' }))

  await waitFor(() => expect(bulkManageNotebooks).toHaveBeenCalledWith(['n3'], 'associate', 'c1'))
})

test('课程详情资料预览支持下载、关联已有笔记且不改课程标签', async () => {
  setupCourseMocks()
  listPages.mockResolvedValue([{ id: 'p1', material_id: 'm1', page_number: 1, title: '第 1 页', raw_text: '线性表定义' }])
  linkMaterialToNotebook.mockResolvedValue({ notebook_id: 'n1', material_id: 'm1', asset_id: 'm1', linked: true })
  renderDetail()

  fireEvent.click(await screen.findByRole('button', { name: '01 线性表' }))
  const dialog = await screen.findByRole('dialog', { name: /资料预览/ })
  expect(within(dialog).getByRole('link', { name: '下载' }).getAttribute('href')).toBe('/api/v1/materials/m1/download')

  fireEvent.click(within(dialog).getByRole('button', { name: '关联已有笔记' }))
  fireEvent.change(within(dialog).getByLabelText('选择要关联的笔记'), { target: { value: 'n1' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '确认关联' }))
  await waitFor(() => expect(linkMaterialToNotebook).toHaveBeenCalledWith('n1', 'm1'))
})

test('课程内可以给单篇笔记从九张封面中任选一张', async () => {
  setupCourseMocks()
  uploadNotebookCover.mockResolvedValue({ cover_url: '/covers/n1' })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('image')))
  try {
    renderDetail()
    fireEvent.click(await screen.findByRole('button', { name: '设置封面' }))
    const gallery = screen.getByRole('group', { name: '内置封面' })
    expect(within(gallery).getAllByRole('button')).toHaveLength(9)
    fireEvent.click(within(gallery).getByRole('button', { name: /羽毛笔/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存封面' }))
    await waitFor(() => expect(uploadNotebookCover).toHaveBeenCalledWith('n1', expect.objectContaining({ name: 'literature.webp' })))
    await waitFor(() => expect(document.querySelector('.course-note-cover-image')?.getAttribute('src')).toContain('/covers/n1?v='))
  } finally {
    vi.unstubAllGlobals()
  }
})

test('失败的 PDF 展示原因，禁止空生成，批量本地重试只处理失败项', async () => {
  setupCourseMocks()
  const items = ['failed', 'completed'].map((status, i) => ({
    id: 'm' + i, asset_id: 'a' + i, title: '课件' + i, filename: i + '.pdf', tags: [],
    status, generation_allowed: i === 1, quality_reason: i ? null : '原件读取超时',
  }))
  const overview = await getCourseOverview()
  getCourseOverview.mockResolvedValue({ ...overview, materials: items })
  vi.mocked(api.listCourseResources).mockResolvedValue({ items, folders: [], tags: [] } as never)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  try {
    renderDetail()
    await screen.findByText('原件读取超时')
    for (const item of items) fireEvent.click(await screen.findByLabelText('选择 ' + item.title))
    expect(screen.getByText('关联并综合整理（2）').hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByText('本地重试 PDF（1）'))
    await waitFor(() => expect(api.retryMaterial).toHaveBeenCalledWith('m0', true))
    expect(api.retryMaterial).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByText('从课程移除（2）'))
    await waitFor(() => expect(api.removeMaterialFromCourse).toHaveBeenCalledTimes(2))
    expect(api.removeMaterialFromCourse).toHaveBeenCalledWith('c1', 'm1', false)
  } finally { confirm.mockRestore() }
})
