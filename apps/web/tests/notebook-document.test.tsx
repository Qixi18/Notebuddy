import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
import { NotebookPage } from '../src/pages/NotebookPage'

vi.mock('../src/api', () => ({
  ApiError: class ApiError extends Error { constructor(message: string, public status: number) { super(message) } },
  api: {
    getNotebookBlockSources: vi.fn(),
    createNotebookSelectionRevision: vi.fn(), listNotebookEditSuggestions: vi.fn(),
    reviewNotebookEditSuggestion: vi.fn(),
    getNotebookById: vi.fn(), getNotebookDocument: vi.fn(), saveNotebookDocument: vi.fn(),
    renameNotebook: vi.fn(), getNotebookChapter: vi.fn(), getNote: vi.fn(),
    uploadNotebookAttachment: vi.fn(), listNotebookRevisions: vi.fn(), getNotebookRevision: vi.fn(),
    restoreNotebookRevision: vi.fn(), listNotebookAssets: vi.fn().mockResolvedValue([]), listDetachedNotebookAssets: vi.fn().mockResolvedValue([]),
    restoreNotebookAsset: vi.fn(), removeNotebookAsset: vi.fn(),
    listNotebookUploadBatches: vi.fn().mockResolvedValue([]), getNotebookUploadBatch: vi.fn(),
    closeNotebookUploadBatch: vi.fn(), getNotebookGenerationJob: vi.fn(),
    listNotebookAssetJobs: vi.fn().mockResolvedValue([]), retryMaterial: vi.fn(),
    listDeletedMaterials: vi.fn().mockResolvedValue([]),
    retryNotebookGenerationJob: vi.fn(), retryAssetParse: vi.fn(), uploadNotebookAsset: vi.fn(),
    useAssetInline: vi.fn(),
    getReadingPosition: vi.fn().mockResolvedValue(null), putReadingPosition: vi.fn().mockResolvedValue({ revision: 1 }),
  },
}))

const outline = { id: 'book', course_id: 'course', title: '一元微积分', tree_slot: 0, order_revision: 0, chapters: [], historical_sections: [], removed_chapters: [] }
const content = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1, blockId: 'heading' }, content: [{ type: 'text', text: '极限与连续' }] },
    { type: 'paragraph', attrs: { blockId: 'body' }, content: [
      { type: 'text', text: '原来的正文' },
      { type: 'text', text: '加粗内容', marks: [{ type: 'bold' }] },
    ] },
  ],
}
const setDocumentDirty = vi.fn()

beforeAll(async () => {
  // Keep the real editor while avoiding a cold KaTeX bundle import racing
  // the DOM assertion when the backend and browser suites run together.
  await import('../src/features/notebook-editor/NotebookEditor')
})

function mount(state?: { sceneReturn: string; sceneEntry: string }) {
  const uploadMaterial = vi.fn().mockResolvedValue(undefined)
  const refreshCurrentMaterials = vi.fn().mockResolvedValue(undefined)
  const workspace = {
    course: { id: 'course', name: '数学分析（上）' }, materials: [], busy: false,
    uploadMaterial, refreshCurrentMaterials, setDocumentDirty,
  } as unknown as WorkspaceContextValue
  return { ...render(<MemoryRouter initialEntries={[{ pathname: '/courses/course/notebooks/book', state }]}><WorkspaceProvider value={workspace}><Routes><Route path="/courses/:courseId/notebooks/:notebookId" element={<NotebookPage />} /></Routes></WorkspaceProvider></MemoryRouter>), uploadMaterial, refreshCurrentMaterials }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getNotebookById).mockResolvedValue(outline as never)
  vi.mocked(api.getNotebookDocument).mockResolvedValue({
    schema_version: 2, content, blocks: [], revision: 2, updated_at: '2026-10-20',
  } as never)
  vi.mocked(api.saveNotebookDocument).mockImplementation(async (_course, _book, next, revision) => ({
    schema_version: 2, content: next, blocks: [], revision: revision + 1, updated_at: '2026-10-20',
  }))
  vi.mocked(api.listNotebookRevisions).mockResolvedValue([])
  vi.mocked(api.closeNotebookUploadBatch).mockImplementation(async (_book, id) => ({
    id, status: 'waiting_parse', inputs: [], generation_jobs: [],
  } as Awaited<ReturnType<typeof api.closeNotebookUploadBatch>>))
})
afterEach(cleanup)

test('shows course ownership, rich document and generated outline', async () => {
  mount()
  expect(await screen.findByRole('textbox', { name: '笔记名称' })).toHaveProperty('value', '一元微积分')
  expect(screen.getAllByText('数学分析（上）').length).toBeGreaterThan(0)
  expect(screen.getByRole('link', { name: '返回课程详情' })).toHaveProperty('pathname', '/courses/course')
  expect(screen.getByRole('button', { name: '数学分析（上）的笔记本目录' }).textContent).toContain('数学分析（上）')
  await waitFor(() => expect(screen.getByRole('navigation', { name: '笔记目录' }).textContent).toContain('极限与连续'))
  const editor = await waitFor(() => {
    const element = document.querySelector('.nb-prosemirror') as HTMLElement | null
    expect(element).toBeTruthy()
    return element!
  })
  expect(editor.textContent).toContain('原来的正文')
  expect(editor.querySelector('strong')?.textContent).toBe('加粗内容')
  expect(screen.getByRole('button', { name: '本篇资料' }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('button', { name: /笔记目录/ }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('navigation', { name: '笔记目录' }).compareDocumentPosition(screen.getByRole('button', { name: '本篇资料' }))
    & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByRole('button', { name: '打开 AI 助手' })).toBeNull()
})

test('a notebook opened through a forest link offers a return to its originating scene', async () => {
  mount({ sceneReturn: '/forest?course=course', sceneEntry: 'forest-entry' })
  const back = await screen.findByRole('link', { name: '返回森林' })
  expect(back.getAttribute('href')).toBe('/forest?course=course')
  expect(screen.getByRole('button', { name: '数学分析（上）的笔记本目录' }).textContent).toContain('数学分析（上）')
})

test.each([
  ['empty', []],
  ['formula-ending', [{ type: 'blockMath', attrs: { blockId: 'formula', latex: 'x^2' } }]],
] as const)('opening and focusing a %s notebook does not autosave editor scaffolding', async (_name, blocks) => {
  vi.mocked(api.getNotebookDocument).mockResolvedValueOnce({
    schema_version: 2, content: { type: 'doc', content: [...blocks] }, blocks: [], revision: 0, updated_at: '2026-10-20',
  })
  mount()
  const editor = await screen.findByRole('textbox', { name: '笔记正文编辑器' })
  act(() => editor.focus())
  await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 1600)) })
  expect(api.saveNotebookDocument).not.toHaveBeenCalled()
})

test('resource and outline groups collapse; upload targets the current notebook', async () => {
  const { uploadMaterial, refreshCurrentMaterials } = mount()
  await screen.findByRole('textbox', { name: '笔记名称' })
  await waitFor(() => expect(screen.getByRole('navigation', { name: '笔记目录' })).toBeTruthy())
  fireEvent.click(screen.getByRole('button', { name: /笔记目录/ }))
  expect(screen.queryByRole('navigation', { name: '笔记目录' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /笔记目录/ }))
  expect(screen.getByRole('navigation', { name: '笔记目录' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('选择课程资料'), { target: { files: [new File(['sample'], '第一讲.pdf', { type: 'application/pdf' })] } })
  await waitFor(() => expect(uploadMaterial).toHaveBeenCalledWith(expect.any(File), '第一讲', 'book', '', false, expect.any(String)))
  await waitFor(() => expect(refreshCurrentMaterials).toHaveBeenCalled())
})

test('opens the recorded source for the selected notebook block', async () => {
  vi.mocked(api.getNotebookBlockSources).mockResolvedValue([{
    asset_name: '第一讲.pdf', quote: '定义原文', page_number: 2, parse_run_id: 'run', status: 'active',
    original_url: '/api/v1/notebooks/book/assets/asset/content#page=2',
  }])
  mount()
  await screen.findByRole('textbox', { name: '笔记正文编辑器' })
  fireEvent.click(screen.getByRole('button', { name: '更多笔记操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '查看此段来源' }))
  expect((await screen.findByRole('link', { name: '第 2 页' })).getAttribute('href'))
    .toBe('/api/v1/notebooks/book/assets/asset/content#page=2')
  expect(api.getNotebookBlockSources).toHaveBeenCalledWith('book', 'heading')
})

test('previews an AI revision and writes it only after explicit confirmation', async () => {
  vi.mocked(api.createNotebookSelectionRevision).mockResolvedValue({
    id: 'suggestion', notebook_id: 'book', base_revision: 2, rationale: '说明更清楚了。',
    operations: [{ op: 'replace_selection', before: '极限与连续', content: '==极限==与连续', sources: [] }],
    proposed_content: null, status: 'pending', created_at: '2026-11-30', reviewed_at: null,
  })
  const edited = { ...content, content: [
    { ...content.content[0], content: [
      { type: 'text', text: '极限', marks: [{ type: 'highlight' }] }, { type: 'text', text: '与连续' },
    ] }, content.content[1],
  ] }
  vi.mocked(api.reviewNotebookEditSuggestion).mockResolvedValue({
    content: edited, revision: 3, schema_version: 2, blocks: [], updated_at: '2026-11-30',
  })
  mount()
  const editor = await screen.findByRole('textbox', { name: '笔记正文编辑器' })
  fireEvent.click(screen.getByRole('button', { name: '更多笔记操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'AI 修订' }))
  fireEvent.click(await screen.findByRole('radio', { name: '高亮重点' }))
  fireEvent.click(await screen.findByRole('button', { name: '生成修改建议' }))
  const confirm = await screen.findByRole('button', { name: '确认应用' })
  expect(editor.textContent).toContain('极限与连续')
  expect(api.reviewNotebookEditSuggestion).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'AI 修订' }).querySelector('mark')?.textContent).toBe('极限')
  expect(api.createNotebookSelectionRevision).toHaveBeenCalledWith('book', expect.objectContaining({
    expected_revision: 2, block_id: 'heading', intent: 'custom', instruction: expect.stringContaining('==重点=='),
  }))
  fireEvent.click(confirm)
  await waitFor(() => expect(editor.querySelector('mark')?.textContent).toBe('极限'))
})

test('view notebook resources re-opens the sidebar and explains the empty state near the menu', async () => {
  mount()
  await screen.findByRole('textbox', { name: '笔记名称' })
  fireEvent.click(screen.getByRole('button', { name: '本篇资料' }))
  fireEvent.click(screen.getByRole('button', { name: '收起资料与目录' }))
  fireEvent.click(screen.getByRole('button', { name: '更多笔记操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '查看本篇资料' }))
  const materials = screen.getByRole('button', { name: '本篇资料' })
  expect(materials.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('这篇笔记还没有上传原始资料。')).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(materials))
})

test('Notebook upload preserves the explicit duplicate-as-new-item choice', async () => {
  const { uploadMaterial } = mount()
  await screen.findByRole('textbox', { name: '笔记名称' })
  fireEvent.click(screen.getByLabelText('相同文件也作为新资料导入'))
  const file = new File(['pdf'], '同名讲义.pdf', { type: 'application/pdf' })
  fireEvent.change(screen.getByLabelText('选择课程资料'), { target: { files: [file] } })
  await waitFor(() => expect(uploadMaterial).toHaveBeenCalledWith(
    file, '同名讲义', 'book', '', true, expect.any(String),
  ))
})

test('restores a detached Asset through its Notebook scoped resource list', async () => {
  const asset = {
    id: 'asset-restore', source_type: 'upload', media_type: 'image', mime_type: 'image/png',
    original_name: '题目.png', byte_size: 1024, sha256: null, state: 'ready',
    role: 'source_material', content_url: '/api/v1/notebooks/book/assets/asset-restore/content',
    created_at: '2026-10-27T00:00:00Z',
  }
  vi.mocked(api.listNotebookAssets).mockResolvedValueOnce([]).mockResolvedValue([asset] as never)
  vi.mocked(api.listDetachedNotebookAssets).mockResolvedValueOnce([asset] as never).mockResolvedValue([])
  vi.mocked(api.restoreNotebookAsset).mockResolvedValue(asset as never)
  mount()
  await screen.findByRole('textbox', { name: '笔记名称' })
  fireEvent.click(await screen.findByText('可恢复资源 · 1'))
  fireEvent.click(screen.getByRole('button', { name: '恢复' }))
  await waitFor(() => expect(api.restoreNotebookAsset).toHaveBeenCalledWith('book', 'asset-restore'))
  await waitFor(() => expect(screen.getByText('题目.png')).toBeTruthy())
})

test('document save status starts from the server revision', async () => {
  mount()
  await screen.findByRole('textbox', { name: '笔记名称' })
  expect(document.querySelector('.notebook-document-save-status')?.textContent).toContain('已保存')
  expect(api.saveNotebookDocument).not.toHaveBeenCalled()
})

test('an edited title is not reported as saved', async () => {
  mount()
  const title = await screen.findByRole('textbox', { name: '笔记名称' })
  fireEvent.change(title, { target: { value: '新的笔记名称' } })
  expect(document.querySelector('.notebook-document-save-status')?.textContent).toContain('名称待保存')
})

test('existing sections cannot overwrite a document that already has body text', async () => {
  vi.mocked(api.getNotebookById).mockResolvedValue({
    ...outline, chapters: [{ id: 'chapter', title: '第一章', sections: [{ id: 'section' }] }],
  } as never)
  vi.mocked(api.getNotebookDocument).mockResolvedValue({
    schema_version: 2,
    content: { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: '已经写好的正文' }] }] },
    blocks: [], revision: 2, updated_at: '2026-10-20',
  } as never)
  mount()
  expect(await screen.findByRole('textbox', { name: '笔记名称' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '导入已有分节笔记' })).toBeNull()
})
