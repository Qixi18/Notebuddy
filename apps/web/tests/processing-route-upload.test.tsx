import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { SourceUploadPanel } from '../src/features/notebook-workspace/SourceUploadPanel'

vi.mock('../src/api', () => ({ api: {
  uploadNotebookAsset: vi.fn().mockResolvedValue({}),
  closeNotebookUploadBatch: vi.fn().mockResolvedValue({ id: 'b', status: 'completed', inputs: [] }),
  listNotebookGenerationJobs: vi.fn().mockResolvedValue([]), getNotebookUploadBatch: vi.fn(),
} }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

test('source upload sends the original file without a route selector or override', async () => {
  const { container } = render(<SourceUploadPanel notebookId="book" onDocumentUpdated={() => {}} />)
  expect(screen.queryByRole('combobox')).toBeNull()
  const file = new File(['pdf'], 'source.pdf', { type: 'application/pdf' })
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } })
  await waitFor(() => expect(api.uploadNotebookAsset).toHaveBeenCalledWith('book', file, expect.any(String)))
})
