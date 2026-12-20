import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { StrictMode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../src/api'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
import { HomePage } from '../src/pages/HomePage'

vi.mock('../src/api', () => ({ api: { getForest: vi.fn(), getForestRelations: vi.fn().mockResolvedValue([]), getLatestForestJob: vi.fn().mockResolvedValue(null), getCourseTree: vi.fn().mockResolvedValue({ course_id: 'c', notebooks: [] }) } }))
afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear() })

test('课程状态读取失败可重试', async () => {
  vi.mocked(api.getForest).mockRejectedValueOnce(new Error('暂时不可用')).mockResolvedValueOnce({ courses: [] })
  render(<MemoryRouter><WorkspaceProvider value={{ courses: [], coursesLoading:false } as unknown as WorkspaceContextValue}><HomePage /></WorkspaceProvider></MemoryRouter>)
  await screen.findByText('课程状态读取失败。')
  fireEvent.click(screen.getAllByRole('button',{name:'重试'})[0])
  await screen.findByText('还没有在学课程。可在知识森林中选择。')
})

function mountEmptyHome() {
  vi.mocked(api.getForest).mockResolvedValue({ courses: [] })
  render(<StrictMode><MemoryRouter><WorkspaceProvider value={{ courses: [], coursesLoading: false, createCourse: vi.fn(), busy: false } as unknown as WorkspaceContextValue}><HomePage /></WorkspaceProvider></MemoryRouter></StrictMode>)
  const trigger = screen.getByRole('button', { name: /新建课程/ })
  trigger.focus()
  fireEvent.click(trigger)
}

test('the create-course name field receives focus even with StrictMode effect replay', () => {
  mountEmptyHome()
  expect(document.activeElement).toBe(screen.getByLabelText('课程名称'))
})

test('the create-course dialog traps keyboard focus inside the open dialog', () => {
  mountEmptyHome()
  fireEvent.change(screen.getByLabelText('课程名称'), { target: { value: '数学' } })
  const submit = screen.getByRole('button', { name: '创建课程' })
  submit.focus()
  fireEvent.keyDown(submit, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '关闭' }))
})

test('clicking the create-course backdrop closes the dialog and restores its trigger', () => {
  mountEmptyHome()
  fireEvent.mouseDown(screen.getByRole('dialog', { name: '创建课程' }).parentElement!)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /新建课程/ }))
})
