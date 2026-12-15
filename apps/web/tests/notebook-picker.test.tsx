import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { NotebookPicker } from '../src/features/notebook/NotebookPicker'

vi.mock('../src/api', () => ({ api: { listNotebooks: vi.fn() } }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const books = [
  { id: 'one', title: '导数', course_id: 'math' },
  { id: 'two', title: '积分', course_id: 'math' },
  { id: 'other', title: '光学', course_id: 'physics' },
]

test('悬停只列出本课程笔记，标记当前笔记，移入菜单后可选择其他笔记', async () => {
  vi.mocked(api.listNotebooks).mockResolvedValue(books as never)
  const select = vi.fn()
  render(<NotebookPicker courseName="数学" courseId="math" currentId="one" onSelect={select} />)
  const trigger = screen.getByRole('button')
  expect(api.listNotebooks).not.toHaveBeenCalled()
  fireEvent.mouseEnter(trigger)
  const menu = screen.getByRole('menu')
  expect(await screen.findByRole('menuitemradio', { name: '导数', checked: true })).toBeTruthy()
  expect(screen.queryByText('光学')).toBeNull()
  fireEvent.mouseLeave(trigger)
  fireEvent.mouseEnter(menu)
  fireEvent.click(screen.getByRole('menuitemradio', { name: '积分' }))
  expect(select).toHaveBeenCalledExactlyOnceWith('two')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('目录加载失败时可重试，键盘可切换焦点并退出', async () => {
  vi.mocked(api.listNotebooks).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(books as never)
  render(<NotebookPicker courseName="数学" courseId="math" currentId="one" onSelect={vi.fn()} />)
  const trigger = screen.getByRole('button')
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('menuitem', { name: /重试/ }))
  const first = await screen.findByRole('menuitemradio', { name: '导数' })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '积分' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(screen.queryByRole('menu')).toBeNull()
})
