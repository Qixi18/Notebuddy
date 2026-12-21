import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { api } from '../src/api'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
import { NotebookPage } from '../src/pages/NotebookPage'

const editorControl = vi.hoisted(() => ({
  focusBlock: vi.fn(),
  focus: vi.fn(),
  replaceContent: vi.fn(),
}))

vi.mock('../src/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(message: string, public status: number) { super(message) }
  },
  api: {
    getSettings: vi.fn(),
    getNotebookById: vi.fn(),
    getNotebookDocument: vi.fn(),
    saveNotebookDocument: vi.fn(),
    renameNotebook: vi.fn(),
    listNotebookAssets: vi.fn(),
    listDetachedNotebookAssets: vi.fn(),
    listNotebookUploadBatches: vi.fn(),
    getNotebookUploadBatch: vi.fn(),
    closeNotebookUploadBatch: vi.fn(),
    createNotebookGenerationJob: vi.fn(),
    getNotebookGenerationJob: vi.fn(),
    listNotebookGenerationJobs: vi.fn(),
    listNotebookAssetJobs: vi.fn(),
    listDeletedMaterials: vi.fn(),
    listNotebookRevisions: vi.fn(),
    listNotebookEditSuggestions: vi.fn(),
    getReadingPosition: vi.fn(),
    putReadingPosition: vi.fn(),
    listAssetParseRuns: vi.fn(),
    getAssetDocument: vi.fn(),
    getAssetCoverage: vi.fn(),
    getAssetPageEvidence: vi.fn(),
    listMaterialWebSources: vi.fn(),
    listPages: vi.fn(),
    assetPageRenderUrl: vi.fn(() => '/render/1'),
  },
}))

vi.mock('../src/features/notebook-editor/NotebookEditor', async () => {
  const React = await import('react')
  return {
    NotebookEditor: React.forwardRef(function FakeNotebookEditor({ initialContent, onChange, onReady }: {
      initialContent: { type: string; content: unknown[] }
      onChange: (content: unknown) => void
      onReady: (editor: unknown) => void
    }, ref) {
      const content = React.useRef(initialContent)
      const editor = React.useRef({ getJSON: () => content.current, view: { dom: document.createElement('div') } })
      React.useImperativeHandle(ref, () => ({
        editor: editor.current,
        replaceContent: (next: typeof initialContent) => {
          editorControl.replaceContent(next)
          content.current = next
        },
        focusBlock: editorControl.focusBlock,
        focus: editorControl.focus,
        getCurrentBlockId: () => 'block-1',
        undo: vi.fn(),
        redo: vi.fn(),
      }))
      React.useEffect(() => { onReady(editor.current) }, [])
      return <button type="button" onClick={() => {
        content.current = { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: 'edited' }, content: [{ type: 'text', text: '手动修改' }] }] }
        onChange(content.current)
      }}>模拟编辑</button>
    }),
  }
})

const outline = {
  id: 'book', course_id: 'course', title: '线性代数', tree_slot: 0, order_revision: 0,
  chapters: [], historical_sections: [], removed_chapters: [],
}

const sampleMaterial = {
  id: 'mat-1', course_id: 'course', notebook_id: 'book', asset_id: 'asset-1',
  lecture_title: '特征值与特征向量', topic_title: '', original_filename: '特征值讲义.pdf',
  media_type: 'application/pdf', size_bytes: 2048, status: 'completed', page_count: 5,
  created_at: '2026-12-12T10:00:00Z',
}

const sampleAsset = {
  id: 'asset-1', source_type: 'upload', media_type: 'document', mime_type: 'application/pdf',
  original_name: '特征值讲义.pdf', byte_size: 2048, sha256: null, state: 'ready',
  role: 'source_material', content_url: '/api/v1/notebooks/book/assets/asset-1/content',
  created_at: '2026-12-12T10:00:00Z',
}

function mount(path = '/courses/course/notebooks/book', materials: unknown[] = []) {
  const uploadMaterial = vi.fn().mockResolvedValue({ material: sampleMaterial, job: { id: 'j1', status: 'pending' } })
  const refreshCurrentMaterials = vi.fn().mockResolvedValue(undefined)
  const workspace = {
    course: { id: 'course', name: '高等代数' },
    materials,
    busy: false,
    uploadMaterial,
    refreshCurrentMaterials,
    setDocumentDirty: vi.fn(),
  } as unknown as WorkspaceContextValue
  const rendered = render(
    <MemoryRouter initialEntries={[path]}>
      <WorkspaceProvider value={workspace}>
        <Routes>
          <Route path="/courses/:courseId/notebooks/:notebookId" element={<NotebookPage />} />
        </Routes>
      </WorkspaceProvider>
    </MemoryRouter>,
  )
  return { ...rendered, uploadMaterial, refreshCurrentMaterials }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getSettings).mockResolvedValue({
    deepseek: { configured: true, model: 'deepseek-flash', base_url: 'https://api.deepseek.com' },
  } as never)
  vi.mocked(api.getNotebookById).mockResolvedValue(outline as never)
  vi.mocked(api.getNotebookDocument).mockResolvedValue({
    schema_version: 2, content: { type: 'doc', content: [] }, revision: 1,
    updated_at: '2026-12-12T10:00:00Z',
  } as never)
  vi.mocked(api.saveNotebookDocument).mockImplementation(async (_c, _b, next, rev) => ({
    schema_version: 2, content: next, revision: rev + 1, updated_at: '2026-12-12T10:05:00Z',
  } as never))
  vi.mocked(api.listNotebookAssets).mockResolvedValue([])
  vi.mocked(api.listDetachedNotebookAssets).mockResolvedValue([])
  vi.mocked(api.listNotebookUploadBatches).mockResolvedValue([])
  vi.mocked(api.listNotebookGenerationJobs).mockResolvedValue([])
  vi.mocked(api.listNotebookAssetJobs).mockResolvedValue([])
  vi.mocked(api.listDeletedMaterials).mockResolvedValue([])
  vi.mocked(api.listNotebookRevisions).mockResolvedValue([])
  vi.mocked(api.listNotebookEditSuggestions).mockResolvedValue([])
  vi.mocked(api.getReadingPosition).mockResolvedValue(null)
  vi.mocked(api.putReadingPosition).mockResolvedValue({ revision: 1 } as never)
  vi.mocked(api.listAssetParseRuns).mockResolvedValue([{
    id: 'run-1', asset_id: 'asset-1', status: 'completed', is_current: true, file_level_source: true,
    page_count: 1, text_chars: 120, quality_status: 'complete', quality: { status: 'complete' },
    created_at: '2026-12-12T10:00:00Z',
  }] as never)
  vi.mocked(api.getAssetDocument).mockResolvedValue({
    run: {
      id: 'run-1', asset_id: 'asset-1', status: 'completed', is_current: true, file_level_source: true,
      page_count: 1, text_chars: 120, quality_status: 'complete', quality: { status: 'complete' },
      created_at: '2026-12-12T10:00:00Z',
    },
    pages: [{ page_number: 1, status: 'parsed', extraction: 'vision', confidence: null, warnings: [], text_chars: 120, render_url: null }],
    sections: [],
  } as never)
  vi.mocked(api.getAssetCoverage).mockRejectedValue(new Error('skip'))
  vi.mocked(api.getAssetPageEvidence).mockResolvedValue([])
  vi.mocked(api.listMaterialWebSources).mockResolvedValue([])
  vi.mocked(api.listPages).mockResolvedValue([])
})

afterEach(cleanup)

test('空笔记显示启动引导卡片，且带 ?upload=1 进入时自动打开生成工作台', async () => {
  mount('/courses/course/notebooks/book?upload=1')
  expect(await screen.findByRole('dialog', { name: '生成学习笔记' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭生成工作台' }))
  expect(screen.getByRole('region', { name: '开始整理这篇笔记' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '上传课件并生成笔记' })).toBeTruthy()
})

test('生成工作台支持选择风格、补充要求或仅上传不自动生成', async () => {
  vi.mocked(api.closeNotebookUploadBatch).mockImplementation(async (_book, id, options) => ({
    id, notebook_id: 'book', status: 'parsing', auto_generate: options?.auto_generate ?? true,
    inputs: [{ asset_id: 'asset-1', status: 'parsing', stage_label: 'AI 正在读取资料', progress_percent: 40 }],
    generation_jobs: [], relation_jobs: [],
  } as never))
  vi.mocked(api.getNotebookUploadBatch).mockResolvedValue({
    id: 'batch', notebook_id: 'book', status: 'parsing', auto_generate: true,
    inputs: [{ asset_id: 'asset-1', status: 'parsing', stage_label: 'AI 正在读取资料', progress_percent: 40 }],
    generation_jobs: [], relation_jobs: [],
  } as never)

  const { uploadMaterial } = mount()
  fireEvent.click(await screen.findByRole('button', { name: '上传课件并生成笔记' }))
  const dialog = screen.getByRole('dialog', { name: '生成学习笔记' })

  const file = new File(['pdf-bytes'], '特征值讲义.pdf', { type: 'application/pdf' })
  fireEvent.change(within(dialog).getByLabelText('工作台选择资料'), { target: { files: [file] } })
  expect((within(dialog).getByRole('radio', { name: /仅上传并解析/ }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(within(dialog).getByText('上传并自动生成笔记'))
  fireEvent.click(within(dialog).getByText('考前速览'))
  fireEvent.change(within(dialog).getByPlaceholderText(/重点展开推导步骤/), { target: { value: '重点总结性质与判别法' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '上传并生成（1 份）' }))

  await waitFor(() => expect(uploadMaterial).toHaveBeenCalledOnce())
  await waitFor(() => expect(api.closeNotebookUploadBatch).toHaveBeenCalledWith(
    'book',
    expect.any(String),
    expect.objectContaining({
      auto_generate: true,
      style: 'concise',
      custom_instruction: '重点总结性质与判别法',
    }),
  ))
})

test('可从本篇已有资料手动触发生成，并支持顶栏待审修订角标与分屏资料对照', async () => {
  vi.mocked(api.listNotebookAssets).mockResolvedValue([sampleAsset] as never)
  vi.mocked(api.listNotebookEditSuggestions).mockResolvedValue([{
    id: 's-1', notebook_id: 'book', base_revision: 1, rationale: '补充条件',
    operations: [{ op: 'replace_selection', before: 'A', content: 'B', sources: [] }],
    proposed_content: null, status: 'pending', created_at: '2026-12-12T10:00:00Z', reviewed_at: null,
  }] as never)
  vi.mocked(api.createNotebookGenerationJob).mockResolvedValue({
    id: 'gen-1', notebook_id: 'book', status: 'processing', base_document_revision: 1,
    model: 'deepseek-flash', prompt_version: 'reviewed-markdown-v2', attempt_count: 1,
    error_code: null, error_message: null, created_at: '', updated_at: '', finished_at: null,
    stage_label: '正在编写第 1/2 批 · 特征值定义', progress_percent: 45, candidate: null,
  } as never)

  mount('/courses/course/notebooks/book', [sampleMaterial])
  // 待审修订角标
  expect(await screen.findByRole('button', { name: /待审修订\s*1/ })).toBeTruthy()
  // 顶栏资料对照按钮 -> 分屏预览
  fireEvent.click(screen.getByRole('button', { name: /资料对照/ }))
  expect(await screen.findByRole('complementary', { name: '资料来源预览' })).toBeTruthy()
  // 切换为大图弹窗
  fireEvent.click(screen.getByRole('button', { name: '大图' }))
  expect(await screen.findByRole('dialog', { name: '资料来源预览' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭资料预览' }))

  // 从本篇资料手动生成
  expect(screen.queryByRole('button', {name:'上传资料'})).toBeNull()
  fireEvent.click(screen.getByRole('button', {name:/^资料( \d+)?$/}))
  fireEvent.click(screen.getByRole('button', { name: '生成笔记' }))
  const dialog = screen.getByRole('dialog', { name: '生成学习笔记' })
  fireEvent.click(within(dialog).getByText('例题强化'))
  fireEvent.click(within(dialog).getByRole('button', { name: '开始生成笔记（1 份）' }))

  await waitFor(() => expect(api.createNotebookGenerationJob).toHaveBeenCalledWith(
    'book',
    ['asset-1'],
    expect.objectContaining({ style: 'exam', idempotencyNonce: expect.any(String) }),
  ))
  expect(await screen.findByText('正在编写第 1/2 批 · 特征值定义 · 45%')).toBeTruthy()
})
