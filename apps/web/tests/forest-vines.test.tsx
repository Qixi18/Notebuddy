import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { TreeVines } from '../src/features/tree/TreeVines'
import { buildVine, resolveVineLod, vinePoint } from '../src/features/tree/vineGeometry'
import type { TreeRelation } from '../src/features/forest/types'

afterEach(cleanup)
it('routes a triangle edge through the reserved gap below the upper tree', () => {
  const midpoint = { x: 500, y: 400 }
  const vine = buildVine({ id: 'triangle', order: 0, start: { x: 200, y: 250 }, end: { x: 800, y: 250 }, relationIds: ['r'], midpoint })
  expect(vinePoint(vine.curves, .5)).toEqual(midpoint)
  // A hanging edge descends smoothly into its low point instead of making an
  // upward hook at either graft before bending around the middle tree.
  for (let step = 1; step <= 10; step++) {
    expect(vinePoint(vine.curves, step / 20).y).toBeGreaterThan(vinePoint(vine.curves, (step - 1) / 20).y)
    expect(vinePoint(vine.curves, 1 - step / 20).y).toBeGreaterThan(vinePoint(vine.curves, 1 - (step - 1) / 20).y)
  }
})
it('keeps relationship leaf targets clear of course captions even when selected', () => {
  const vine = buildVine({ id: 'caption', order: 0, start: { x: 0, y: 0 }, end: { x: 600, y: 0 }, relationIds: ['real-relation'] })
  const { center } = vine.leaves[0]
  expect(resolveVineLod([vine], 1).visible).toContain('real-relation')
  const result = resolveVineLod([vine], 1, [{ rect: { x: center.x - 30, y: center.y - 30, width: 60, height: 60 } }])
  expect(result.visible).not.toContain('real-relation')
  expect(result.hidden).toContain('real-relation')
})
const relation = (index: number, extra = {}): TreeRelation => ({
  id: `r-${index}`, source_course_id: 'a', target_course_id: 'b', source_block_id: `a-${index}`, target_block_id: `b-${index}`,
  source_notebook_id: `book-a-${index % 7}`, target_notebook_id: `book-b-${index % 7}`,
  source_title: `源${index}`, target_title: `目标${index}`, source_course_name: '课程甲', target_course_name: '课程乙',
  relation_type: 'related', reason: `依据${index}`, status: 'confirmed', origin: 'ai', activation_mode: 'automatic', evidence_fingerprint: null,
  source_revision: 1, target_revision: 1, stale: false, source_ref_ids: [], target_ref_ids: [], ...extra,
})
const relations = Array.from({ length: 28 }, (_, i) => relation(i))
const courseGeometry = new Map(['a', 'b'].map((id, side) => [id, {
  x: side * 700, y: 100, branches: new Map(Array.from({ length: 7 }, (_, i) => [`book-${id}-${i}`, { x: 0, y: i * 180 }])),
}]))

it('shows the eight highest-rated links and opens every record from either stem', () => {
  const scored = relations.map((row, i) => ({ ...row, importance: i >= 20 ? 5 : 3 }))
  const onRelation = vi.fn()
  const { container } = render(<svg><TreeVines relations={scored} courseGeometry={courseGeometry} zoom={.8} onRelation={onRelation} /></svg>)
  expect(container.querySelectorAll('.kt-vine')).toHaveLength(2)
  expect(container.querySelectorAll('.vine-leaf-art')).toHaveLength(8)
  const stems = [...container.querySelectorAll('[data-vine-members]')]
  expect(stems.map(stem => stem.getAttribute('data-vine-leaf-count'))).toEqual(['4', '4'])
  const members = stems.map(stem => stem.getAttribute('data-vine-members')!.split('|'))
  expect(members.flat().sort()).toEqual(scored.slice(20).map(row => row.id))
  fireEvent.click(stems[1])
  const picker = within(screen.getByRole('dialog', { name: '藤蔓上的知识联系' }))
  expect(picker.getByText(/28 对相关知识点/)).toBeTruthy()
  const rows = picker.getAllByRole('button', { name: /模型推断/ })
  expect(rows).toHaveLength(28)
  expect(rows[0].textContent).toContain('源20')
  const row = scored[0]
  fireEvent.click(picker.getByRole('button', { name: `${row.source_title} ${row.target_title} 模型推断` }))
  expect(onRelation).toHaveBeenCalledExactlyOnceWith(row)
})

it('locates a hidden route at its real owning branches while retaining the primary stem', () => {
  const route = vi.fn()
  const props = { relations, courseGeometry, zoom: .8, onRelation: vi.fn(), onLocatedRoute: route }
  const view = render(<svg><TreeVines {...props} /></svg>)
  const primary = view.container.querySelector('.kt-vine .vine-focus')!
  view.rerender(<svg><TreeVines {...props} locatedRelationId="r-6" /></svg>)
  const stems = view.container.querySelectorAll('.kt-vine')
  expect(stems).toHaveLength(2)
  expect(stems[0].querySelector('.vine-focus')).toBe(primary)
  expect(stems[1].getAttribute('data-vine-members')!.split('|')).toContain('r-6')
  expect(view.container.querySelectorAll('.vine-leaf-art')).toHaveLength(8)
  expect(route).toHaveBeenCalledWith('r-6', expect.arrayContaining([{ x: 0, y: 1180 }, { x: 700, y: 1180 }]))
})

it('keeps one stem for crossing routes and locates the requested branch', () => {
  const crossing = new Map(['a', 'b'].map((id, side) => [id, {
    x: side * 700, y: 0, branches: new Map([
      [`book-${id}-0`, { x: 0, y: 0 }],
      [`book-${id}-1`, { x: 0, y: side ? 220 : -220 }],
      [`book-${id}-2`, { x: 0, y: 320 }],
    ]),
  }]))
  const four = [relation(0), relation(1), relation(7), relation(8)]
  const props = { relations: four, courseGeometry: crossing, zoom: .8, onRelation: vi.fn() }
  const view = render(<svg><TreeVines {...props} /></svg>)
  const displayed = () => [...view.container.querySelectorAll('[data-vine-leaf-count]')].map(stem => stem.getAttribute('data-vine-leaf-count'))
  expect(displayed()).toEqual(['4'])
  view.rerender(<svg><TreeVines {...props} relations={[...four, relation(14)]} locatedRelationId="r-1" /></svg>)
  expect(displayed()).toEqual(['5'])
  expect(view.container.querySelector('.vine-located-route')?.getAttribute('d')).toMatch(/^M0,-220 /)
  const crowded = [...four, relation(14), relation(15), relation(21), relation(22)]
  view.rerender(<svg><TreeVines {...props} relations={crowded} /></svg>)
  expect(displayed()).toEqual(['8'])
})

it('opens the clicked relation without moving stems or changing the visible relation leaves', () => {
  const onRelation = vi.fn()
  const scene = (selectedId?: string) => <svg><TreeVines relations={relations} courseGeometry={courseGeometry} zoom={.8} selectedId={selectedId} onRelation={onRelation} /></svg>
  const view = render(scene())
  const clicked = view.container.querySelector('[data-relation-id]')!
  const id = clicked.getAttribute('data-relation-id')!
  const placement = () => [
    ...[...view.container.querySelectorAll('.kt-vine .vine-focus')].map(path => path.getAttribute('d')),
    ...[...view.container.querySelectorAll('[data-relation-id]')].map(leaf => [leaf.getAttribute('data-relation-id'), leaf.querySelector('.vine-petiole')?.getAttribute('d')]),
  ]
  const before = placement()
  fireEvent.click(clicked)
  expect(onRelation).toHaveBeenCalledExactlyOnceWith(relations.find(row => row.id === id))
  view.rerender(scene(id))
  expect(placement()).toEqual(before)
  expect(view.container.querySelector('.vine-located-route')).toBeNull()
  view.rerender(scene(relations.at(-1)!.id))
  expect(placement()).toEqual(before)
})

it('renders a complete formula in the vine leaf preview across the former text limit', () => {
  const formula = String.raw`\frac{\nabla f(x)}{\lVert\nabla f(x)\rVert}`
  const row = relation(0, { reason: `${'前'.repeat(118)}\n\n$$\n${formula}\n$$` })
  const { container } = render(<svg><TreeVines relations={[row]} courseGeometry={courseGeometry} zoom={1} onRelation={vi.fn()} /></svg>)
  fireEvent.pointerEnter(container.querySelector('[data-relation-id="r-0"]')!)
  const preview = screen.getByRole('tooltip')
  expect(container.querySelector('.vine-leaf-art image')?.getAttribute('href')).toBe('/assets/forest/painted-vine.webp')
  expect(preview.querySelector('.katex-display annotation')?.textContent).toBe(formula)
  expect(preview.querySelector('.katex-error')).toBeNull()
})

it('anchors the preview to the actual leaf hit target instead of the full SVG image bounds', () => {
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120)
  const bounds = vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: SVGElement) {
    return this.hasAttribute('data-vine-preview-anchor') ? new DOMRect(600, 480, 28, 24) : new DOMRect(-400, -300, 1600, 1300)
  })
  try {
    const { container } = render(<svg><TreeVines relations={[relation(0)]} courseGeometry={courseGeometry} zoom={1} onRelation={vi.fn()} /></svg>)
    fireEvent.focus(container.querySelector('[data-relation-id="r-0"]')!)
    const preview = screen.getByRole('tooltip')
    expect(preview.style.left).toBe('614px')
    expect(preview.style.top).toBe('354px')
  } finally { bounds.mockRestore(); height.mockRestore() }
})

it('does not paint rejected, stale or unavailable endpoint relations', () => {
  const invalid = [relation(0, { status: 'rejected' }), relation(1, { stale: true }), relation(90, { source_notebook_id: 'hidden' }), relation(2, { status: 'pending' })]
  const { container } = render(<svg><TreeVines relations={invalid} courseGeometry={courseGeometry} zoom={1} onRelation={vi.fn()} /></svg>)
  expect(container.querySelector('.kt-vine')).toBeNull()
})

it('keeps grouping stable when relations reverse direction or arrive in another order', () => {
  const props = { courseGeometry, zoom: .8, onRelation: vi.fn() }
  const view = render(<svg><TreeVines relations={relations} {...props} /></svg>)
  const before = [...view.container.querySelectorAll('.kt-vine')].map(el => el.getAttribute('data-vine-members'))
  const reversed = [...relations].reverse().map(r => ({ ...r, source_course_id: r.target_course_id, target_course_id: r.source_course_id, source_notebook_id: r.target_notebook_id, target_notebook_id: r.source_notebook_id, source_block_id: r.target_block_id, target_block_id: r.source_block_id }))
  view.rerender(<svg><TreeVines relations={reversed} {...props} /></svg>)
  expect([...view.container.querySelectorAll('.kt-vine')].map(el => el.getAttribute('data-vine-members'))).toEqual(before)
})
