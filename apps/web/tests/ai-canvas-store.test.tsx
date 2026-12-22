import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { ApiError, setExpectedUserId } from '../src/api/http'
import { pending } from '../src/features/ai-canvas/remoteSync'
import { loadStore } from '../src/features/ai-canvas/storage'
import { useCanvasStore } from '../src/features/ai-canvas/useCanvasStore'

vi.mock('../src/api', () => ({ api: {
  listCanvases: vi.fn(), updateCanvas: vi.fn(), deleteCanvas: vi.fn(), createCanvas: vi.fn(),
} }))

const row = (id: string, revision = 1) => ({ id, title: id, revision, data: { nodes: {}, chats: {} } })
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(650) })
let user = 0
beforeEach(() => {
  vi.useFakeTimers()
  setExpectedUserId('canvas-test-' + ++user)
  vi.mocked(api.listCanvases).mockResolvedValue([row('a'), row('b')])
})
afterEach(() => {
  cleanup()
  setExpectedUserId(undefined)
  vi.useRealTimers()
  vi.resetAllMocks()
  localStorage.clear()
})

async function mount() {
  const { result } = renderHook(useCanvasStore)
  await tick()
  expect(result.current.canvas.id).toBe('a')
  return result
}

test('one edit persists its revision without triggering further writes', async () => {
  const result = await mount()
  vi.mocked(api.updateCanvas).mockImplementation(async (id, input) => row(id, input.expectedRevision! + 1))
  act(() => result.current.renameCanvas('new title'))
  await tick()
  await tick()
  await tick()
  expect(api.updateCanvas).toHaveBeenCalledTimes(1)
  expect(loadStore().canvases[0]).toMatchObject({ title: 'new title', revision: 2 })
  expect(pending('a')).toBe(false)
})

test('failed reload keeps pending marker and successful reload replaces only the conflicted canvas', async () => {
  const result = await mount()
  vi.mocked(api.updateCanvas).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new ApiError('conflict', 409))
  act(() => result.current.switchCanvas('b'))
  act(() => result.current.renameCanvas('offline work'))
  await tick()
  act(() => result.current.switchCanvas('a'))
  act(() => result.current.renameCanvas('local edit'))
  await tick()
  expect(result.current.syncConflict).toBe(true)
  vi.mocked(api.listCanvases).mockRejectedValueOnce(new Error('offline'))
  await act(async () => { await result.current.reloadFromRemote() })
  expect(pending('a')).toBe(true)
  vi.mocked(api.listCanvases).mockResolvedValueOnce([row('b'), row('a', 4)])
  await act(async () => { await result.current.reloadFromRemote() })
  expect(result.current.canvas).toMatchObject({ id: 'a', revision: 4 })
  expect(loadStore().canvases.find(c => c.id === 'b')?.title).toBe('offline work')
  expect(pending('b')).toBe(true)
  expect(pending('a')).toBe(false)
  await tick()
  expect(api.updateCanvas).toHaveBeenCalledTimes(2)
})

test.each([409, 503])('delete failure %i keeps the local canvas and reports failure', async status => {
  const result = await mount()
  vi.mocked(api.deleteCanvas).mockRejectedValueOnce(new ApiError('rejected', status))
  await act(async () => { await result.current.removeCanvas('a') })
  expect(result.current.canvas.id).toBe('a')
  expect(loadStore().canvases.map(c => c.id)).toEqual(['a', 'b'])
  expect(result.current.syncStatus).toMatch(/冲突|删除失败/)
})

test('successful delete removes only the requested version', async () => {
  const result = await mount()
  vi.mocked(api.deleteCanvas).mockResolvedValueOnce(undefined)
  await act(async () => { await result.current.removeCanvas('b') })
  expect(api.deleteCanvas).toHaveBeenCalledWith('b', 1)
  expect(loadStore().canvases.map(c => c.id)).toEqual(['a'])
})

test('retry after a failed delete retries the same deletion, never a content PUT', async () => {
  const result = await mount()
  vi.mocked(api.deleteCanvas).mockRejectedValueOnce(new ApiError('offline', 503)).mockResolvedValueOnce(undefined)
  await act(async () => { await result.current.removeCanvas('b') })
  await act(async () => { result.current.retrySync() })
  await tick()
  expect(api.deleteCanvas).toHaveBeenCalledTimes(2)
  expect(api.deleteCanvas).toHaveBeenLastCalledWith('b', 1)
  expect(api.updateCanvas).not.toHaveBeenCalled()
  expect(result.current.store.canvases.map(c => c.id)).toEqual(['a'])
})

test('edits made during a pending deletion survive as a separate canvas', async () => {
  const result = await mount()
  let finish!: () => void
  vi.mocked(api.deleteCanvas).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  vi.mocked(api.createCanvas).mockResolvedValueOnce(row('recovered'))
  const deletion = result.current.removeCanvas('a')
  act(() => result.current.renameCanvas('edited during deletion'))
  await act(async () => { finish(); await deletion })
  await tick()
  expect(result.current.canvas).toMatchObject({ id: 'recovered', title: 'edited during deletion' })
  expect(api.createCanvas).toHaveBeenCalledTimes(1)
  expect(api.updateCanvas).not.toHaveBeenCalled()
})
