import { expect, it } from 'vitest'
import { groupForestVines, selectVineGroups } from '../src/features/tree/vineGroups'
import type { TreeRelation } from '../src/features/forest/types'
import { buildVine, resolveVineLod } from '../src/features/tree/vineGeometry'

const relations = Array.from({ length: 35 }, (_, i) => ({ id: `r-${i}`, source_course_id: 'a', target_course_id: 'b',
  source_notebook_id: `a-book-${i % 7}`, target_notebook_id: `b-book-${i % 7}`,
  source_block_id: `a-${i}`, target_block_id: `b-${i}`, origin: 'ai', status: 'confirmed', stale: false } as TreeRelation))

it('retains a separate stem for each notebook pair, regardless of input order', () => {
  const groups = groupForestVines(relations)
  expect(groups).toHaveLength(7)
  expect(groups.flatMap(group => group.relations.map(r => r.id)).sort()).toEqual(relations.map(r => r.id).sort())
  for (const group of groups) {
    expect(group.relations.every(row => row.source_notebook_id === group.notebooks[0] && row.target_notebook_id === group.notebooks[1])).toBe(true)
  }
  expect(groupForestVines([...relations].reverse())).toEqual(groups)
  expect(groupForestVines([...relations, relations[0]])).toEqual(groups)
})

it('shares a stem for opposite directions within the same two notebooks', () => {
  const first = relations[0]
  const opposite = { ...first, id: 'opposite', source_course_id: first.target_course_id, target_course_id: first.source_course_id,
    source_notebook_id: first.target_notebook_id, target_notebook_id: first.source_notebook_id }
  expect(groupForestVines([first, opposite])).toEqual([expect.objectContaining({ notebooks: ['a-book-0', 'b-book-0'], relations: [opposite, first] })])
})

it('counts opposite records as one leaf and shares a stem for five pairs on the same branches', () => {
  const branch = relations.filter(row => row.source_notebook_id === 'a-book-0')
  const original = branch[0]
  const opposite = { ...original, id: 'opposite', source_course_id: 'b', target_course_id: 'a',
    source_notebook_id: original.target_notebook_id, target_notebook_id: original.source_notebook_id,
    source_block_id: original.target_block_id, target_block_id: original.source_block_id }
  const routes = (count: number) => {
    const groups = groupForestVines([...branch.slice(0, count), opposite])
    return selectVineGroups(groups, new Set([groups[0].id]))
  }
  expect(routes(4).map(route => route.links.length)).toEqual([4])
  expect(routes(5).map(route => route.links.length)).toEqual([5])
  expect(routes(5).flatMap(route => route.links).find(link => link.records.length === 2)?.records).toEqual([opposite, original])
})

it('thins a home relationship leaf hidden by a real knowledge sprig without dropping its group identity', () => {
  const vine = buildVine({ id: 'pair', order: 0, start: { x: 0, y: 200 }, end: { x: 700, y: 200 }, relationIds: ['r-0', 'r-1'] })
  const blocked = vine.leaves[0]
  const lod = resolveVineLod([vine], .8, [{ center: blocked.center, radius: 33 }])
  expect(lod.visible).not.toContain(blocked.relationId)
  expect(lod.hidden).toContain(blocked.relationId)
  expect(vine.leaves.map(leaf => leaf.relationId)).toEqual(['r-0', 'r-1'])
  expect(resolveVineLod([vine], .8).visible).toContain(blocked.relationId)
})

it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 35])('keeps all %i pairs accessible with or without space for a second stem', count => {
  const groups = groupForestVines(relations.slice(0, count))
  const anchors = new Set(groups.map(group => group.id))
  for (const canSplit of [true, false]) {
    const routes = selectVineGroups(groups, anchors, undefined, () => canSplit)
    expect(routes).toHaveLength(!count ? 0 : canSplit && count > 6 ? 2 : 1)
    const shown = routes.flatMap(route => route.links.map(link => link.records[0].id))
    expect(new Set(shown).size).toBe(Math.min(8, count))
    expect(shown).toHaveLength(Math.min(8, count))
    for (const route of routes) expect(route.allLinks).toHaveLength(count)
    if (count > 8) {
      const hidden = relations.slice(0, count).find(row => !shown.includes(row.id))!
      const located = selectVineGroups(groups, anchors, hidden.id, () => canSplit)
      const route = located.find(item => item.links.some(link => link.records.includes(hidden)))!
      expect(route.group.notebooks).toEqual([hidden.source_notebook_id, hidden.target_notebook_id])
    }
  }
})

it('shares space between adjacent leaf targets when a dense forest is zoomed out', () => {
  const vine = buildVine({ id: 'neighbours', order: 0, start: { x: 0, y: 0 }, end: { x: 520, y: 0 }, relationIds: ['a', 'b'] })
  vine.leaves[0].center = { x: 0, y: 0 }
  vine.leaves[1].center = { x: 60, y: 0 }
  const lod = resolveVineLod([vine], .3)
  expect(lod.radii.get('a')).toBe(30)
  expect(lod.radii.get('b')).toBe(30)
  expect(lod.covered).toEqual([])
})
