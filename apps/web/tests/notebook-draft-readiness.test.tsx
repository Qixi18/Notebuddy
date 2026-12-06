import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { setExpectedUserId } from '../src/api/http'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
import { writeDraft } from '../src/features/notebook-editor/draftStore'
import type { DocNode } from '../src/features/notebook-editor/document'
import { NotebookPage } from '../src/pages/NotebookPage'

const editorControl = vi.hoisted(() => ({ ready: undefined as (() => void) | undefined }))

vi.mock('../src/features/notebook-editor/NotebookEditor', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    NotebookEditor: forwardRef(function DelayedEditor(props: {
      initialContent: DocNode
      onReady: (editor: { getJSON: () => DocNode }) => void
    }, ref) {
      useImperativeHandle(ref, () => ({ replaceContent: () => {} }))
      editorControl.ready = () => props.onReady({ getJSON: () => props.initialContent })
      return <div>编辑器正在准备</div>
    }),
  }
})

vi.mock('../src/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    getNotebookById: vi.fn(), getNotebookDocument: vi.fn(), saveNotebookDocument: vi.fn(),
    getUnboundNotebook: vi.fn(), getUnboundNotebookDocument: vi.fn(), saveUnboundNotebookDocument: vi.fn(),
    listNotebookAssets: vi.fn().mockResolvedValue([]), listDetachedNotebookAssets: vi.fn().mockResolvedValue([]),
    listNotebookUploadBatches: vi.fn().mockResolvedValue([]), listNotebookGenerationJobs: vi.fn().mockResolvedValue([]),
    listDeletedMaterials: vi.fn().mockResolvedValue([]), getReadingPosition: vi.fn().mockResolvedValue(null),
  },
}))

const serverBody: DocNode = { type: 'doc', content: [{
  type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: '已保存的正文' }],
}] }
const draftBody: DocNode = { type: 'doc', content: [{
  type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: '等待恢复保存的草稿' }],
}] }

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.clearAllMocks()
  editorControl.ready = undefined
  setExpectedUserId(undefined)
})

test.each([null, 'course'])('editor readiness preserves a restored draft for courseId=%s', async (courseId) => {
  const outline = { id: 'book', course_id: 'course', title: '草稿验证', tree_slot: 0, order_revision: 0,
    chapters: [], historical_sections: [], removed_chapters: [] }
  vi.mocked(api.getNotebookById).mockResolvedValue(outline as never)
  vi.mocked(api.getUnboundNotebook).mockResolvedValue(outline as never)
  const serverDocument = { schema_version: 2 as const, content: serverBody, blocks: [], revision: 1, updated_at: '2026-11-16T10:00:00Z' }
  vi.mocked(api.getNotebookDocument).mockResolvedValue(serverDocument)
  vi.mocked(api.getUnboundNotebookDocument).mockResolvedValue(serverDocument)
  vi.mocked(api.saveNotebookDocument).mockImplementation(async (_course, _book, content, revision) => (
    { ...serverDocument, content, revision: revision + 1 }
  ))
  vi.mocked(api.saveUnboundNotebookDocument).mockImplementation(async (_book, content, revision) => (
    { ...serverDocument, content, revision: revision + 1 }
  ))
  await writeDraft(courseId, 'book', draftBody, 1)
  const workspace = { course: courseId ? { id: courseId, name: '验证课程' } : undefined,
    materials: [], busy: false, setDocumentDirty: vi.fn(), refreshCurrentMaterials: vi.fn(),
  } as unknown as WorkspaceContextValue
  const path = courseId ? '/courses/course/notebooks/book' : '/notebooks/unbound/book'
  render(<MemoryRouter initialEntries={[path]}><WorkspaceProvider value={workspace}><Routes>
    <Route path="/courses/:courseId/notebooks/:notebookId" element={<NotebookPage />} />
    <Route path="/notebooks/unbound/:notebookId" element={<NotebookPage />} />
  </Routes></WorkspaceProvider></MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '恢复草稿', exact: true }))
  await screen.findByText('编辑器正在准备')
  act(() => editorControl.ready!())
  expect(documentStatus()).toContain('待保存')

  await waitFor(() => expect(documentStatus()).toContain('已保存'), { timeout: 2_000 })
  if (courseId === null) expect(api.saveUnboundNotebookDocument).toHaveBeenCalledWith('book', draftBody, 1)
  else expect(api.saveNotebookDocument).toHaveBeenCalledWith(courseId, 'book', draftBody, 1)
})

test('does not offer a local draft owned by another account', async () => {
  const outline = { id: 'book', course_id: null, title: '账号隔离验证', tree_slot: 0, order_revision: 0,
    chapters: [], historical_sections: [], removed_chapters: [] }
  const serverDocument = { schema_version: 2 as const, content: serverBody, blocks: [], revision: 1, updated_at: '2026-11-16T10:00:00Z' }
  vi.mocked(api.getUnboundNotebook).mockResolvedValue(outline as never)
  vi.mocked(api.getUnboundNotebookDocument).mockResolvedValue(serverDocument)
  await writeDraft(null, 'book', draftBody, 1, 'account-b')
  setExpectedUserId('account-a')

  const workspace = { course: undefined, materials: [], busy: false, setDocumentDirty: vi.fn(), refreshCurrentMaterials: vi.fn(),
  } as unknown as WorkspaceContextValue
  render(<MemoryRouter initialEntries={['/notebooks/unbound/book']}><WorkspaceProvider value={workspace}><Routes>
    <Route path="/notebooks/unbound/:notebookId" element={<NotebookPage />} />
  </Routes></WorkspaceProvider></MemoryRouter>)

  await screen.findByText('编辑器正在准备')
  expect(screen.queryByRole('button', { name: '恢复草稿', exact: true })).toBeNull()
})

function documentStatus() {
  return document.querySelector('.notebook-document-save-status')?.textContent
}
