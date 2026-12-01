import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { RecycleBinPage } from '../src/pages/RecycleBinPage'
import { ApiError } from '../src/api/http'

const { listDeletedCourses, listDeletedNotebooks, permanentlyDeleteCourse, permanentlyDeleteNotebook, restoreDeletedNotebook } = vi.hoisted(() => ({
  listDeletedCourses: vi.fn(), listDeletedNotebooks: vi.fn(),
  permanentlyDeleteCourse: vi.fn(), permanentlyDeleteNotebook: vi.fn(),
  restoreDeletedNotebook: vi.fn(),
}))

vi.mock('../src/api', () => ({ api: { listDeletedCourses, listDeletedNotebooks, permanentlyDeleteCourse, permanentlyDeleteNotebook, restoreDeletedNotebook } }))

afterEach(() => { cleanup(); vi.resetAllMocks() })

const date = '2026-10-07T07:07:57Z'
const course = { id: 'c1', name: '大学物理', description: null, created_at: date, deleted_at: date }
const notebook = { id: 'n1', title: '导数笔记', course_id: null, tree_slot: 0, display_order: 0, order_revision: 0, is_default: false, created_at: date, updated_at: date, deleted_at: date }

function renderRecycleBin(book = notebook) {
  listDeletedCourses.mockResolvedValue([course])
  listDeletedNotebooks.mockResolvedValue([book])
  render(<MemoryRouter><RecycleBinPage /></MemoryRouter>)
}

test('原课程已满时可以选择恢复到未分类', async () => {
  renderRecycleBin({ ...notebook, course_id: 'c2' })
  restoreDeletedNotebook.mockRejectedValueOnce(new ApiError('课程已满', 409, 'course_notebook_limit'))
  restoreDeletedNotebook.mockResolvedValueOnce(undefined)

  const notes = await screen.findByRole('region', { name: '笔记' })
  fireEvent.click(within(notes).getByRole('button', { name: '恢复', exact: true }))
  fireEvent.click(await screen.findByRole('button', { name: '恢复到未分类' }))
  expect(restoreDeletedNotebook.mock.calls).toEqual([['n1', 'c2'], ['n1', null]])
})

test('取消彻底删除会保留笔记并将焦点还给原按钮', async () => {
  renderRecycleBin()
  const notes = await screen.findByRole('region', { name: '笔记' })
  const trigger = within(notes).getByRole('button', { name: '彻底删除' })
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: '彻底删除“导数笔记”？' })
  expect(permanentlyDeleteNotebook).not.toHaveBeenCalled()
  const cancel = within(dialog).getByRole('button', { name: '取消' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.click(cancel)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('heading', { name: '导数笔记' })).toBeTruthy()
  expect(permanentlyDeleteNotebook).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger)
})

test.each([
  { section: '笔记', name: '导数笔记', id: 'n1', execute: permanentlyDeleteNotebook },
  { section: '课程', name: '大学物理', id: 'c1', execute: permanentlyDeleteCourse },
])('[$section] 确认后只提交一次彻底删除并移除条目', async ({ section, name, id, execute }) => {
  let finish!: () => void
  execute.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
  renderRecycleBin()
  const row = await screen.findByRole('region', { name: section })
  fireEvent.click(within(row).getByRole('button', { name: '彻底删除' }))
  const dialog = screen.getByRole('dialog', { name: `彻底删除“${name}”？` })
  expect(execute).not.toHaveBeenCalled()
  const confirm = within(dialog).getByRole('button', { name: '确认彻底删除' })
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  expect((confirm as HTMLButtonElement).disabled).toBe(true)
  expect(execute).toHaveBeenCalledExactlyOnceWith(id)
  await act(async () => finish())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('heading', { name })).toBeNull()
})

test('彻底删除失败时显示原因，保留条目并允许重试', async () => {
  permanentlyDeleteNotebook.mockRejectedValueOnce(new Error('笔记仍有运行中的任务'))
  renderRecycleBin()
  const notes = await screen.findByRole('region', { name: '笔记' })
  fireEvent.click(within(notes).getByRole('button', { name: '彻底删除' }))
  const dialog = screen.getByRole('dialog', { name: '彻底删除“导数笔记”？' })
  const confirm = within(dialog).getByRole('button', { name: '确认彻底删除' })
  fireEvent.click(confirm)
  expect((await within(dialog).findByRole('alert')).textContent).toBe('笔记仍有运行中的任务')
  expect((confirm as HTMLButtonElement).disabled).toBe(false)
  expect(screen.getByRole('heading', { name: '导数笔记' })).toBeTruthy()
})
