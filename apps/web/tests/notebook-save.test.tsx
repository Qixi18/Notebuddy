import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, ApiError } from '../src/api'
import { setExpectedUserId } from '../src/api/http'
import { useNotebookSave } from '../src/features/notebook-editor/useNotebookSave'
import type { DocNode } from '../src/features/notebook-editor/document'
import { clearDraft, readDraft, writeDraft } from '../src/features/notebook-editor/draftStore'

vi.mock('../src/api', () => ({
  ApiError: class ApiError extends Error {
    status: number
    constructor(message: string, status: number) { super(message); this.status = status }
  },
  api: {
    saveNotebookDocument: vi.fn(),
    getNotebookDocument: vi.fn(),
    saveUnboundNotebookDocument: vi.fn(),
    getUnboundNotebookDocument: vi.fn(),
  },
}))

const base: DocNode = {
  type: 'doc',
  content: [{ type: 'paragraph', attrs: { blockId: 'p' }, content: [{ type: 'text', text: '第一版' }] }],
}
const edited: DocNode = {
  type: 'doc',
  content: [{ type: 'paragraph', attrs: { blockId: 'p' }, content: [{ type: 'text', text: '第二版' }] }],
}
const editedAgain: DocNode = {
  type: 'doc',
  content: [{ type: 'paragraph', attrs: { blockId: 'p' }, content: [{ type: 'text', text: '保存期间继续输入' }] }],
}

function savedResponse(content: DocNode, revision: number) {
  return { schema_version: 2, content, blocks: [], revision, updated_at: '2026-10-24T10:00:00Z' }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.mocked(api.saveNotebookDocument).mockImplementation(async (_course, _book, content, revision) => savedResponse(content, revision + 1))
  vi.mocked(api.saveUnboundNotebookDocument).mockImplementation(async (_book, content, revision) => savedResponse(content, revision + 1))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  localStorage.clear()
  setExpectedUserId(undefined)
})

describe('unbound Notebook saving', () => {
  test('keeps local recovery drafts isolated between authenticated owners', async () => {
    await writeDraft(null, 'shared-book', edited, 2, 'account-a')
    await writeDraft(null, 'shared-book', base, 5, 'account-b')

    expect(await readDraft(null, 'shared-book', 'account-a')).toMatchObject({ content: edited, revision: 2 })
    expect(await readDraft(null, 'shared-book', 'account-b')).toMatchObject({ content: base, revision: 5 })

    await clearDraft(null, 'shared-book', undefined, 'account-a')

    expect(await readDraft(null, 'shared-book', 'account-a')).toBeNull()
    expect(await readDraft(null, 'shared-book', 'account-b')).toMatchObject({ content: base, revision: 5 })
  })

  test('keeps a pending draft under the identity that opened the editor', async () => {
    setExpectedUserId('account-a')
    const { result } = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'switching-book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))

    setExpectedUserId('account-b')
    await act(async () => { await vi.advanceTimersByTimeAsync(550) })

    expect(await readDraft(null, 'switching-book', 'account-a')).toMatchObject({ content: edited, revision: 1 })
    expect(await readDraft(null, 'switching-book', 'account-b')).toBeNull()
  })

  test('autosaves the body and clears its recovery draft after confirmation', async () => {
    const { result } = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))

    await act(async () => { await vi.advanceTimersByTimeAsync(550) })
    expect(await readDraft(null, 'book')).toMatchObject({
      key: 'notebook:unbound:book', content: edited, revision: 1,
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })

    expect(result.current.state).toBe('saved')
    expect(result.current.revision).toBe(2)
    expect(api.saveUnboundNotebookDocument).toHaveBeenCalledWith('book', edited, 1)
    expect(api.saveNotebookDocument).not.toHaveBeenCalled()
    expect(await readDraft(null, 'book')).toBeNull()
  })

  test('manual save persists edits before the autosave delay', async () => {
    const { result } = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => result.current.reset(base, 3))
    act(() => result.current.markEdited(edited))
    await act(async () => { expect(await result.current.saveNow()).toBe(true) })

    expect(result.current.state).toBe('saved')
    expect(result.current.revision).toBe(4)
    expect(api.saveUnboundNotebookDocument).toHaveBeenCalledWith('book', edited, 3)
  })

  test('keeps an offline draft readable after remount and clears it after retry', async () => {
    vi.mocked(api.saveUnboundNotebookDocument).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const first = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => first.result.current.reset(base, 2))
    act(() => first.result.current.markEdited(edited))
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(first.result.current.state).toBe('error')
    first.unmount()
    const draft = await readDraft(null, 'book')
    expect(draft).toMatchObject({ content: edited, revision: 2 })

    const second = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => second.result.current.reset(base, 2))
    act(() => second.result.current.restoreDraft(draft!))
    await act(async () => { await second.result.current.saveNow() })
    expect(second.result.current.state).toBe('saved')
    expect(second.result.current.revision).toBe(3)
    expect(await readDraft(null, 'book')).toBeNull()
  })

  test('restores the historical unbound draft key with its original conflict baseline', async () => {
    vi.mocked(api.saveUnboundNotebookDocument).mockImplementation(async (_book, content, revision) => {
      if (revision !== 6) throw new ApiError('stale', 409)
      return savedResponse(content, 7)
    })
    await writeDraft(null, 'book', edited, 1)
    const draft = await readDraft(null, 'book')
    const { result } = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => result.current.reset(base, 6))
    act(() => result.current.restoreDraft(draft!))
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })

    expect(result.current.state).toBe('conflict')
    expect(result.current.conflictOpen).toBe(true)
    expect(api.saveUnboundNotebookDocument).toHaveBeenCalledWith('book', edited, 1)
    expect(await readDraft(null, 'book')).toMatchObject({ content: edited, revision: 1 })
  })

  test('previews the server version and overwrites only after explicit conflict resolution', async () => {
    vi.mocked(api.saveUnboundNotebookDocument).mockRejectedValueOnce(new ApiError('stale', 409))
    vi.mocked(api.getUnboundNotebookDocument).mockResolvedValue(savedResponse(base, 5))
    const { result } = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { await result.current.saveNow() })
    expect(result.current.state).toBe('conflict')
    expect(await result.current.fetchServer()).toMatchObject({ content: base, revision: 5 })

    act(() => result.current.keepLocalDraft())
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(await readDraft(null, 'book')).toMatchObject({ content: edited, revision: 1 })
    expect(api.saveUnboundNotebookDocument).toHaveBeenCalledTimes(1)

    await act(async () => { await result.current.overwriteServer() })
    expect(api.saveUnboundNotebookDocument).toHaveBeenLastCalledWith('book', edited, 5)
    expect(result.current.state).toBe('saved')
    expect(result.current.revision).toBe(6)
    expect(await readDraft(null, 'book')).toBeNull()
    expect(api.getNotebookDocument).not.toHaveBeenCalled()
  })

  test('warns before leaving and flushes the draft on a fast Notebook switch', async () => {
    const { result, unmount } = renderHook(() => useNotebookSave({ courseId: null, notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)

    unmount()
    await act(async () => { await Promise.resolve() })
    expect(await readDraft(null, 'book')).toMatchObject({ content: edited, revision: 1 })
    const afterUnmount = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterUnmount)
    expect(afterUnmount.defaultPrevented).toBe(false)
  })

  test('waits for the identity to resolve before allowing a save', async () => {
    const { result, rerender } = renderHook(({ courseId }: { courseId: string | null | undefined }) => (
      useNotebookSave({ courseId, notebookId: 'book' })
    ), { initialProps: { courseId: undefined } })
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { expect(await result.current.saveNow()).toBe(false) })
    expect(api.saveUnboundNotebookDocument).not.toHaveBeenCalled()
    expect(api.saveNotebookDocument).not.toHaveBeenCalled()

    rerender({ courseId: null })
    await act(async () => { expect(await result.current.saveNow()).toBe(true) })
    expect(result.current.state).toBe('saved')
    expect(result.current.revision).toBe(2)
  })
})

describe('useNotebookSave', () => {
  test.each([100, 550])('undoing to the saved body removes recovery edits after %i ms', async (elapsed) => {
    const { result, unmount } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { await vi.advanceTimersByTimeAsync(elapsed) })
    act(() => result.current.markEdited(base))
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    unmount()
    expect(await readDraft('course', 'book')).toBeNull()
    expect(api.saveNotebookDocument).not.toHaveBeenCalled()
  })

  test('undoing to the saved body keeps a draft since replaced by another editor', async () => {
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { await vi.advanceTimersByTimeAsync(550) })
    await writeDraft('course', 'book', editedAgain, 1)
    act(() => result.current.markEdited(base))
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(await readDraft('course', 'book')).toMatchObject({ content: editedAgain, revision: 1 })
  })

  test('restoring an old local draft retains its original conflict baseline', async () => {
    vi.mocked(api.saveNotebookDocument).mockImplementation(async (_course, _book, content, revision) => {
      if (revision !== 6) throw new ApiError('stale', 409)
      return savedResponse(content, 7)
    })
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 6))
    act(() => result.current.restoreDraft({ key: 'notebook:course:book', content: edited,
      revision: 1, updatedAt: '2026-10-24' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(result.current.state).toBe('conflict')
    expect(api.saveNotebookDocument).toHaveBeenCalledWith('course', 'book', edited, 1)
    expect(JSON.parse(localStorage.getItem('notebuddy-draft:notebook:course:book')!).revision).toBe(1)
  })
  test('carries document revision forward so a stale edit cannot silently win', async () => {
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(api.saveNotebookDocument).toHaveBeenCalledWith('course', 'book', edited, 1)
  })
  test('debounces edits and confirms only the saved snapshot', async () => {
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1, '2026-10-24T09:00:00Z'))
    expect(result.current.state).toBe('saved')

    act(() => result.current.markEdited(edited))
    expect(result.current.state).toBe('unsaved')
    expect(api.saveNotebookDocument).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(api.saveNotebookDocument).toHaveBeenCalledWith('course', 'book', edited, 1)
    expect(result.current.state).toBe('saved')
    expect(result.current.revision).toBe(2)
  })

  test('stops autosave on 409, keeps the local draft and allows explicit overwrite', async () => {
    vi.mocked(api.saveNotebookDocument).mockRejectedValueOnce(new ApiError('stale', 409))
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(result.current.state).toBe('conflict')
    expect(result.current.conflictOpen).toBe(true)

    act(() => result.current.markEdited({ ...edited, content: [...(edited.content ?? [])] }))
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(api.saveNotebookDocument).toHaveBeenCalledTimes(1)

    vi.mocked(api.getNotebookDocument).mockResolvedValue(savedResponse(base, 5))
    vi.mocked(api.saveNotebookDocument).mockImplementation(async (_course, _book, content, revision) => savedResponse(content, revision + 1))
    await act(async () => { await result.current.overwriteServer() })
    expect(api.getNotebookDocument).toHaveBeenCalledWith('course', 'book')
    expect(api.saveNotebookDocument).toHaveBeenLastCalledWith('course', 'book', expect.anything(), 5)
    expect(result.current.state).toBe('saved')
  })

  test('a 409 keeps the local draft recoverable while the server append can be previewed', async () => {
    vi.mocked(api.saveNotebookDocument).mockRejectedValueOnce(new ApiError('stale', 409))
    const serverAppend = {
      ...base,
      content: [...(base.content ?? []), {
        type: 'paragraph', attrs: { blockId: 'ai-added' },
        content: [{ type: 'text', text: '服务器新增的 AI 内容' }],
      }],
    }
    vi.mocked(api.getNotebookDocument).mockResolvedValue(savedResponse(serverAppend, 2))
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))

    await act(async () => { await result.current.saveNow() })
    expect(result.current.state).toBe('conflict')
    const latest = await result.current.fetchServer()
    expect(latest?.content.content?.at(-1)).toMatchObject({
      attrs: { blockId: 'ai-added' },
    })
    expect(JSON.stringify(latest?.content)).toContain('服务器新增的 AI 内容')

    act(() => result.current.keepLocalDraft())
    await act(async () => { await Promise.resolve() })
    expect(result.current.state).toBe('unsaved')
    expect(result.current.conflictOpen).toBe(false)
    expect(localStorage.getItem('notebuddy-draft:notebook:course:book')).toContain('第二版')
    expect(api.saveNotebookDocument).toHaveBeenCalledTimes(1)
  })

  test('keeps the latest recovery draft while an older snapshot finishes saving', async () => {
    let completeSave!: (response: ReturnType<typeof savedResponse>) => void
    vi.mocked(api.saveNotebookDocument).mockImplementationOnce(() => new Promise((resolve) => { completeSave = resolve }))
    const { result } = renderHook(() => useNotebookSave({ courseId: 'course', notebookId: 'book' }))
    act(() => result.current.reset(base, 1))
    act(() => result.current.markEdited(edited))
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    act(() => result.current.markEdited(editedAgain))
    await act(async () => { await vi.advanceTimersByTimeAsync(550) })
    await act(async () => { completeSave(savedResponse(edited, 2)); await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    expect(result.current.state).toBe('unsaved')
    expect(localStorage.getItem('notebuddy-draft:notebook:course:book')).toContain('保存期间继续输入')
  })
})
