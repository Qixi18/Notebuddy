import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { HomePage } from '../src/pages/HomePage'
import { WorkspaceProvider, type WorkspaceContextValue } from '../src/components/AppLayout'
import { setExpectedUserId } from '../src/api/http'
import { recordRecentNotebook } from '../src/features/workspace/recentNotebooks'
const course = { id:'c', name:'数学', created_at:'' }
vi.mock('../src/api', () => ({ api: {
  getForest: async () => ({ courses:[{course_id:'c',name:'数学',learning_state:'learning',position:0}] }),
  listNotebooks: async () => [{id:'b',course_id:'c',title:'矩阵',updated_at:'2026-01-01'}],
  listUnboundNotebooks: async () => [],
} }))
afterEach(() => { cleanup(); localStorage.clear(); setExpectedUserId(undefined) })
function mount() { return render(<MemoryRouter><WorkspaceProvider value={{courses:[course],coursesLoading:false} as unknown as WorkspaceContextValue}><HomePage /></WorkspaceProvider></MemoryRouter>) }
test('首页展示真实最近打开的笔记和课程', async () => {
  setExpectedUserId('u'); recordRecentNotebook('b','c'); mount()
  expect(await screen.findByRole('heading', { name: /最近打开的笔记/ })).toBeTruthy()
  expect(screen.getByRole('link',{name:/继续阅读/ }).getAttribute('href')).toBe('/courses/c/notebooks/b')
  expect(await screen.findByText('管理在学课程 →')).toBeTruthy()
})
test('没有阅读记录时标明最近修改', async () => {
  mount(); expect(await screen.findByText('最近修改')).toBeTruthy()
})
