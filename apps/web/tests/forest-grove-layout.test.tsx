import { expect, test } from 'vitest'
import { forestLayout, signature } from '../src/features/tree/layout'
import { arrangeForestGroves, forestTreeFrame } from '../src/features/tree/forestGroveLayout'
import type { ForestCourse } from '../src/features/forest/types'

const courses = Array.from({ length: 60 }, (_, index) => ({ course_id: `course-${index}`, name: `课程${index}`, position: index, semester: 1, level: 'foundation', learning_state: 'learning' })) as ForestCourse[]

test.each([1, 2, 3, 4, 5, 6, 7, 8, 12, 60])('staggered rows keep %i trees and their stones apart', count => {
  const input = forestLayout(courses.slice(0, count))
  const arranged = arrangeForestGroves(input)
  expect(arrangeForestGroves(input)).toEqual(arranged)
  const rear = arranged.filter(tree => tree.y < 500)
  expect(rear).toHaveLength(count < 3 ? 0 : Math.floor(count / 2))
  for (const tree of arranged) {
    expect(tree.captionY - tree.y).toBeCloseTo(40)
    for (const other of arranged) {
      if (tree === other) continue
      const depth = Math.abs(tree.y - other.y)
      expect(Math.abs(tree.x - other.x)).toBeGreaterThan(depth < 320 ? 1200 : 600)
      if (depth >= 320) expect(depth).toBeGreaterThan(500)
    }
  }
  if (count >= 3) {
    expect(arranged[2].x).toBeGreaterThan(arranged[0].x)
    expect(arranged[2].x).toBeLessThan(arranged[1].x)
  }
})

test('appending a course preserves the persisted world positions of existing trees', () => {
  const input = forestLayout(courses.slice(0, 2))
  const saved = Object.fromEntries(input.map(tree => [tree.course.course_id, { x: tree.x, signature: signature(tree.course) }]))
  const before = arrangeForestGroves(input)
  const after = arrangeForestGroves(forestLayout([courses[2], ...courses.slice(0, 2)], saved))
  for (const tree of before) {
    const next = after.find(item => item.course.course_id === tree.course.course_id)!
    expect({ x: next.x, y: next.y }).toEqual({ x: tree.x, y: tree.y })
  }
})

test('fit and focus frames contain the full caption and its course actions', () => {
  const tree = arrangeForestGroves(forestLayout(courses.slice(0, 3)))[1]
  const points = forestTreeFrame(tree, { x: -290, y: -760, width: 610, height: 825 })
  expect(Math.min(...points.map(point => point.y))).toBeLessThanOrEqual(tree.y - 760)
  expect(Math.max(...points.map(point => point.y))).toBeGreaterThanOrEqual(tree.captionY! + 160)
  expect(Math.min(...points.map(point => point.x))).toBeLessThanOrEqual(tree.x - 350)
  expect(Math.max(...points.map(point => point.x))).toBeGreaterThanOrEqual(tree.x + 350)
})
