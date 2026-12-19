import { afterEach, expect, test, vi } from 'vitest'
import { getExpectedUserId } from '../src/api/http'
import { api } from '../src/api'
import { loadStore, saveStore, saveLibrary, loadLibrary } from '../src/features/ai-canvas/storage'
import { pullRemote, pushRemote } from '../src/features/ai-canvas/remoteSync'

vi.mock('../src/api/http', () => ({ getExpectedUserId: vi.fn() }))
vi.mock('../src/api', () => ({ api: { listCanvases: vi.fn(), updateCanvas: vi.fn() } }))
const owner = vi.mocked(getExpectedUserId)
afterEach(() => { localStorage.clear(); vi.useRealTimers(); vi.resetAllMocks() })

test('canvas and source library are isolated across accounts and legacy keys', () => {
  owner.mockReturnValue('a')
  const a = loadStore()
  a.canvases[0].title = 'private'
  localStorage.setItem('notebuddy.ai-canvas.v1', JSON.stringify(a))
  expect(saveStore(a)).toBe(true)
  saveLibrary([{id:'n', title:'private', kind:'notebook', meta:'', addedAt:1}])
  owner.mockReturnValue('b')
  expect(loadStore().canvases[0].title).not.toBe('private')
  expect(loadLibrary()).toEqual([])
  owner.mockReturnValue('a')
  expect(loadStore().canvases[0].title).toBe('private')
  expect(loadLibrary()[0].title).toBe('private')
})

test('debouncing keeps different canvases independent and drops writes after account switch', async () => {
  vi.useFakeTimers()
  owner.mockReturnValue('a')
  const canvas = loadStore().canvases[0]
  for (const id of ['one', 'two', 'one']) pushRemote({ ...canvas, id }, vi.fn())
  await vi.advanceTimersByTimeAsync(650)
  expect(api.updateCanvas).toHaveBeenCalledTimes(2)
  pushRemote(canvas, vi.fn())
  owner.mockReturnValue('b')
  await vi.advanceTimersByTimeAsync(650)
  expect(api.updateCanvas).toHaveBeenCalledTimes(2)
})

test('reading the server preserves mindmaps without overwriting local changes', async () => {
  owner.mockReturnValue('a')
  const local = loadStore()
  saveStore(local)
  vi.mocked(api.listCanvases).mockResolvedValue([{ id: 'remote', title: 'cloud', data: { mindmap: { nodes: [] } } }] as Awaited<ReturnType<typeof api.listCanvases>>)
  expect((await pullRemote())?.canvases[0].mindmap).toEqual({ nodes: [] })
  expect(loadStore().currentId).toBe(local.currentId)
})
