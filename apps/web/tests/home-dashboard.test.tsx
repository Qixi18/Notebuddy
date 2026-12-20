import { afterEach, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { summarize } from '../src/features/home/useHomeDashboard'
import { ResumeReading, RecentKnowledge } from '../src/features/home/ResumeReading'
import { studySummary, trackReading } from '../src/features/workspace/studyTime'
import { setExpectedUserId } from '../src/api/http'
import { HomeSearch } from '../src/features/home/HomeSearch'

afterEach(() => {
  cleanup()
  localStorage.clear()
  setExpectedUserId(undefined)
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const blocks = [
  { type: 'heading', attrs: { blockId: 'h' }, content: [{ type: 'text', text: '章节一' }] },
  { type: 'paragraph', attrs: { blockId: 'p' }, content: [{ type: 'text', text: '正文' }] },
]
const position = {
  notebook_id: 'n',
  block_id: 'p',
  chapter_id: null,
  note_id: null,
  section_offset: 0.5,
  mode: 'book' as const,
  revision: 1,
  updated_at: '',
}
test('阅读位置按正文块计算，失效锚点不显示进度', () => {
  expect(summarize(blocks, position)).toMatchObject({ title: '章节一', progress: 75, excerpt: '正文' })
  expect(summarize(blocks, { ...position, block_id: 'gone' }).progress).toBeUndefined()
})
test('章节与原文分别带上真实定位参数', () => {
  const book = {
    note: { id: 'n', course_id: 'c', title: '笔记', updated_at: '' },
    course: '数学',
    time: Date.now(),
    detail: { ...summarize(blocks, position), sources: [{ id: 'a/1', name: '资料' }] },
  }
  render(
    <MemoryRouter>
      <ResumeReading book={book} recent />
      <RecentKnowledge books={[book]} />
    </MemoryRouter>,
  )
  expect(screen.getByRole('link', { name: '章节一' }).getAttribute('href')).toBe(
    '/courses/c/notebooks/n?section=h',
  )
  expect(screen.getByText('查看对应原文').getAttribute('href')).toBe('/courses/c/notebooks/n?asset=a%2F1')
})
test('本机阅读时间按用户隔离，空闲停止累计', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 4, 1, 12))
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  setExpectedUserId('a')
  const stop = trackReading()
  vi.advanceTimersByTime(180000)
  stop?.()
  expect(studySummary()).toEqual({ minutes: 1, streak: 1 })
  setExpectedUserId('b')
  expect(studySummary()).toEqual({ minutes: 0, streak: 0 })
})
test('搜索提问仅将文字交给助教面板', () => {
  const open = vi.fn()
  window.addEventListener('notebuddy:open-assistant', open, { once: true })
  render(<HomeSearch courses={[]} onCourse={vi.fn()} onNote={vi.fn()} />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '矩阵的秩' } })
  fireEvent.click(screen.getByRole('button', { name: /提问/ }))
  expect(open.mock.calls[0][0].detail).toBe('矩阵的秩')
})

test('摘要保留行内公式并渲染数学符号', () => {
  const detail = summarize([{ type: 'paragraph', content: [
    { type: 'text', text: '数域 ' },
    { type: 'inlineMath', attrs: { latex: 'F' } },
    { type: 'text', text: ' 上的矩阵' },
  ] }])
  expect(detail.excerpt).toBe('数域 $F$ 上的矩阵')
  const book = { note: { id: 'n', course_id: 'c', title: '矩阵', updated_at: '' }, course: '数学', time: Date.now(), detail }
  const { container } = render(<MemoryRouter><ResumeReading book={book} recent /></MemoryRouter>)
  expect(container.querySelector('.nb-excerpt .katex')).toBeTruthy()
})
