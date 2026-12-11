import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { HomeNotePreview } from '../src/features/home/HomeNotePreview'
import { LeafPreviewProvider } from '../src/features/home/LeafPreviewProvider'
import type { HomeLeafPreview } from '../src/features/home/HomeCourseTree'
import type { NotebookRelation } from '../src/features/forest/types'
import { api } from '../src/api'

vi.mock('../src/api', () => ({ api: { getNotebookSections: vi.fn() } }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

function preview(text: string, title = '集合的概念与表示') {
  vi.mocked(api.getNotebookSections).mockResolvedValue([{ block_id: 'section', excerpt: text }] as never)
  const item = {
    book: { id: 'book', course_id: 'course', title: '数学' },
    leaf: { section: { id: 'section', block_id: 'section', notebook_id: 'book', title, revision_number: 1 }, chapterTitle: '第1节' },
    target: document.createElementNS('http://www.w3.org/2000/svg', 'ellipse'),
  } as HomeLeafPreview
  return render(<HomeNotePreview id="preview" preview={item} courseId="course" onEnter={vi.fn()} onLeave={vi.fn()} onDismiss={vi.fn()} />)
}

test('leaf previews typeset set notation and blackboard-bold letters alongside Chinese prose', async () => {
  preview(String.raw`定义：集合由确定的对象组成。$a\in A$ 表示属于，$a\notin A$ 表示不属于。自然数集 $\mathbb{N}$，整数集 $\mathbb{Z}$。`)
  const tooltip = screen.getByRole('tooltip')
  await waitFor(() => expect(tooltip.querySelectorAll('.katex')).toHaveLength(4))
  expect(tooltip.querySelector('.katex-error')).toBeNull()
  expect(tooltip.querySelector('.katex-html')?.textContent).toContain('∈')
  expect(tooltip.textContent).toContain('定义：集合由确定的对象组成。')
  expect(tooltip.querySelectorAll('.katex-mathml annotation')).toHaveLength(4)
})

test('a preview does not cut a complete formula at the former 145-character boundary', async () => {
  const latex = String.raw`\frac{a_1+a_2+\cdots+a_n}{n}\in\mathbb{R}`
  preview(`${'这里是公式前的说明。'.repeat(14)} $${latex}$ 后续解释。`)
  const tooltip = screen.getByRole('tooltip')
  await waitFor(() => expect(tooltip.querySelector('.katex')).not.toBeNull())
  expect(tooltip.querySelector('annotation')?.textContent).toBe(latex)
  expect(tooltip.querySelector('.katex-error')).toBeNull()
})

test('leaf preview headings support inline formulas too', async () => {
  preview('正文说明。', String.raw`函数 $f(x)=x^2$ 的性质`)
  const heading = screen.getByRole('tooltip').querySelector('strong')!
  await waitFor(() => expect(heading.querySelector('.katex')).not.toBeNull())
  expect(heading.querySelector('annotation')?.textContent).toBe('f(x)=x^2')
})

test('leaf preview displays multistep formulas on their own and keeps their symbols', async () => {
  const latex = String.raw`\begin{aligned} V &= IR \\ &= (2\,\mathrm{A})(3\,\Omega) = 6\,\mathrm{V}\end{aligned}`
  preview(['先确定电流 $I$ 和电阻 $R$。', '', '$$', latex, '$$', '', '单位为伏特。'].join('\n'))
  const tooltip = screen.getByRole('tooltip')
  await waitFor(() => expect(tooltip.querySelectorAll('.katex')).toHaveLength(3))
  const display = tooltip.querySelector('.katex-display')
  expect(display?.querySelector('annotation')?.textContent).toBe(latex)
  expect(tooltip.querySelector('.katex-error')).toBeNull()
  expect(tooltip.textContent).toContain('单位为伏特。')
})

test('preview markdown remains read-only and does not load remote images or raw HTML', async () => {
  preview('正文 [参考](https://example.test) ![远程图片](https://example.test/image.png) <img src="https://example.test/raw.png">')
  const tooltip = screen.getByRole('tooltip')
  await waitFor(() => expect(tooltip.textContent).toContain('参考'))
  expect(tooltip.querySelector('img')).toBeNull()
  expect(tooltip.querySelector('a')).toBeNull()
})

test('only current exact leaf relations appear with readable math and a keyboard-accessible destination', async () => {
  vi.mocked(api.getNotebookSections).mockResolvedValue([{ block_id: 'section', excerpt: '课程里的公式 $x+y$。' }] as never)
  const leaf = document.createElementNS('http://www.w3.org/2000/svg', 'g')
  leaf.setAttribute('role', 'button')
  const target = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse')
  leaf.appendChild(target)
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.appendChild(leaf)
  document.body.appendChild(svg)
  const item = {
    book: { id: 'book', course_id: 'course', title: '算法笔记' },
    leaf: { section: { id: 'section', block_id: 'section', notebook_id: 'book', title: '梯度法', revision_number: 1 }, chapterTitle: '第1节' },
    target,
  } as HomeLeafPreview
  const connection: NotebookRelation = {
    id: 'live', source_course_id: 'theory', target_course_id: 'course', source_notebook_id: 'foundation', target_notebook_id: 'book',
    source_title: '理论笔记', target_title: '算法笔记', source_section_title: '一阶下降条件',
    source_course_name: '优化理论', target_course_name: '最优化算法', relation_type: 'related',
    reason: '两个小节均使用 $g^\\top d<0$。', created_at: '',
    source_block_id: 'same-id', target_block_id: 'section',
  }
  const unrelated = { ...connection, id: 'other', target_notebook_id: 'another-book', source_section_title: '别的笔记的同名块' }
  const stale = { ...connection, id: 'stale', stale: true, source_section_title: '已过期关联' }
  try {
    render(<MemoryRouter><LeafPreviewProvider relations={[connection, unrelated, stale]}>
      <HomeNotePreview id="preview" preview={item} courseId="course" onEnter={vi.fn()} onLeave={vi.fn()} onDismiss={vi.fn()} />
    </LeafPreviewProvider></MemoryRouter>)
    const link = await screen.findByRole('link', { name: /一阶下降条件/ })
    expect(link.getAttribute('href')).toBe('/courses/theory/notebooks/foundation?section=same-id')
    expect(screen.queryByText('别的笔记的同名块')).toBeNull()
    expect(screen.queryByText('已过期关联')).toBeNull()
    expect(screen.getByRole('region', { name: '跨课藤蔓' }).querySelector('annotation')?.textContent).toBe('g^\\top d<0')
    fireEvent.keyDown(leaf, { key: 'Tab' })
    expect(document.activeElement).toBe(link)
  } finally { svg.remove() }
})

test('moving within a notebook reuses its section request and refreshes when its revision changes', async () => {
  vi.mocked(api.getNotebookSections).mockResolvedValue([
    { block_id: 'first', excerpt: '第一段正文' }, { block_id: 'second', excerpt: '第二段正文' },
  ] as never)
  const target = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse')
  const relations: NotebookRelation[] = []
  const mount = (block: string, revision: number) => {
    const item = {
      book: { id: 'book', course_id: 'course', title: '数学' },
      leaf: { section: { id: block, block_id: block, notebook_id: 'book', title: block, revision_number: revision }, chapterTitle: '第1节' },
      target,
    } as HomeLeafPreview
    return <LeafPreviewProvider relations={relations}><HomeNotePreview id="preview" preview={item} courseId="course" onEnter={vi.fn()} onLeave={vi.fn()} onDismiss={vi.fn()} /></LeafPreviewProvider>
  }
  const view = render(mount('first', 1))
  await screen.findByText('第一段正文')
  view.rerender(mount('second', 1))
  await screen.findByText('第二段正文')
  expect(api.getNotebookSections).toHaveBeenCalledTimes(1)
  view.rerender(mount('first', 2))
  await screen.findByText('第一段正文')
  expect(api.getNotebookSections).toHaveBeenCalledTimes(2)
})
