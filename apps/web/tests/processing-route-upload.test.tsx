import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { SourceUploadPanel } from '../src/features/notebook-workspace/SourceUploadPanel'

vi.mock('../src/api', () => ({ api: {
  getSettings: vi.fn(),
  uploadNotebookAsset: vi.fn().mockResolvedValue({}),
  closeNotebookUploadBatch: vi.fn().mockResolvedValue({ id: 'b', status: 'completed', inputs: [] }),
  listNotebookGenerationJobs: vi.fn().mockResolvedValue([]), getNotebookUploadBatch: vi.fn(),
  listNotebookUploadBatches: vi.fn().mockResolvedValue([]),
  cancelNotebookGenerationJob: vi.fn(),
} }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

test('reopening an unbound notebook resumes page progress and lets the user cancel generation', async () => {
  vi.mocked(api.listNotebookUploadBatches).mockResolvedValueOnce([{
    id: 'running', status: 'parsing', inputs: [{
      asset_id: 'asset', status: 'parsing', material_id: 'material', completed_pages: 3, total_pages: 10,
    }], generation_jobs: [], relation_jobs: [],
  }] as Awaited<ReturnType<typeof api.listNotebookUploadBatches>>)
  const job = { id: 'job', status: 'processing', base_document_revision: 0 }
  vi.mocked(api.listNotebookGenerationJobs).mockResolvedValueOnce([job] as Awaited<ReturnType<typeof api.listNotebookGenerationJobs>>)
  vi.mocked(api.cancelNotebookGenerationJob).mockResolvedValueOnce({ ...job, status: 'cancel_requested' } as Awaited<ReturnType<typeof api.cancelNotebookGenerationJob>>)
  render(<SourceUploadPanel notebookId="book" onDocumentUpdated={() => {}} />)

  const progress = await screen.findByRole('progressbar', { name: '资料解析进度' })
  expect(progress.getAttribute('value')).toBe('3')
  expect(progress.getAttribute('max')).toBe('10')
  expect(screen.getByText('3 / 10 页')).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '取消生成' }))
  await waitFor(() => expect(api.cancelNotebookGenerationJob).toHaveBeenCalledWith('book', 'job'))
})

test('keeps the picker closed and offers AI settings when the model cannot read originals', async () => {
  vi.mocked(api.getSettings).mockResolvedValue({
    deepseek: { configured: true, model: 'deepseek-chat', base_url: 'https://api.deepseek.com' },
  } as Awaited<ReturnType<typeof api.getSettings>>)
  const onOpenSettings = vi.fn()
  const { container } = render(<SourceUploadPanel notebookId="book" onDocumentUpdated={() => {}} onOpenSettings={onOpenSettings} />)
  const picker = vi.spyOn(container.querySelector('input[type=file]') as HTMLInputElement, 'click')

  fireEvent.click(screen.getByRole('button', { name: '上传资料' }))
  fireEvent.click(await screen.findByRole('button', { name: '设置 AI' }))
  expect(picker).not.toHaveBeenCalled()
  expect(onOpenSettings).toHaveBeenCalledOnce()
  expect(screen.getByText(/原文件会发送给 DeepSeek/)).toBeTruthy()
})

test('source upload sends the original file without a route selector or override', async () => {
  vi.mocked(api.getSettings).mockResolvedValue({
    deepseek: { configured: true, model: 'deepseek-flash', base_url: 'https://api.deepseek.com/v1/' },
  } as Awaited<ReturnType<typeof api.getSettings>>)
  const { container } = render(<SourceUploadPanel notebookId="book" onDocumentUpdated={() => {}} />)
  expect(screen.queryByRole('combobox')).toBeNull()
  const input = container.querySelector('input[type=file]') as HTMLInputElement
  const picker = vi.spyOn(input, 'click')
  fireEvent.click(screen.getByRole('button', { name: '上传资料' }))
  await waitFor(() => expect(picker).toHaveBeenCalledOnce())
  const file = new File(['pdf'], 'source.pdf', { type: 'application/pdf' })
  fireEvent.change(input, { target: { files: [file] } })
  await waitFor(() => expect(api.uploadNotebookAsset).toHaveBeenCalledWith('book', file, expect.any(String)))
})
