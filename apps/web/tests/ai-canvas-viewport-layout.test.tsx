import { describe, expect, test } from 'vitest'
import { computeAutoLayout, findNonOverlappingSlot } from '../src/features/ai-canvas/domain/layout'
import { computeSnap } from '../src/features/ai-canvas/domain/snap'
import { computeFitView, rectsIntersect, screenToWorld, zoomAtPoint } from '../src/features/ai-canvas/domain/viewport'
import { createLargeCanvas, createMultiRootCanvas, createSmallV1Canvas } from './fixtures/ai-canvas/fixtures'

describe('ai-canvas domain/viewport', () => {
  test('zoomAtPoint keeps cursor world anchor drift below 1px', () => {
    const view = { x: 120, y: -40, scale: 1 }
    const mx = 420
    const my = 310
    const before = screenToWorld(mx, my, view)
    const zoomed = zoomAtPoint(view, mx, my, 1.45)
    const after = screenToWorld(mx, my, zoomed)
    expect(Math.abs(before.x - after.x)).toBeLessThan(0.5)
    expect(Math.abs(before.y - after.y)).toBeLessThan(0.5)
  })

  test('computeFitView respects right drawer inset and negative coordinates', () => {
    const fit = computeFitView(
      [
        { x: -300, y: -200, w: 240, h: 120 },
        { x: 500, y: 400, w: 240, h: 120 },
      ],
      1280,
      720,
      { top: 68, bottom: 84, left: 24, right: 440 },
    )
    expect(fit).not.toBeNull()
    expect(fit!.scale).toBeGreaterThanOrEqual(0.15)
    expect(fit!.scale).toBeLessThanOrEqual(1.25)
    // 中心应落在净可视区域内（x 约在 (24 + 1280-440)/2 = 432 附近）
    const worldCenterX = (-300 + 740) / 2
    const screenCenterX = worldCenterX * fit!.scale + fit!.x
    expect(Math.abs(screenCenterX - 432)).toBeLessThan(2)
  })
})

describe('ai-canvas domain/snap', () => {
  test('snaps moving selection to nearest edge within screen threshold', () => {
    const res = computeSnap(
      { x: 103, y: 200, w: 240, h: 120 },
      [{ x: 100, y: 400, w: 240, h: 120 }],
      1,
      6,
    )
    expect(res.dx).toBe(-3)
    expect(res.guides.some((g) => g.axis === 'x' && g.pos === 100)).toBe(true)
  })
})

describe('ai-canvas domain/layout', () => {
  test('findNonOverlappingSlot avoids existing sibling cards', () => {
    const c = createSmallV1Canvas()
    const slot = findNonOverlappingSlot(c.nodes, 'root', {})
    const cand = { x: slot.x, y: slot.y, w: 248, h: 128 }
    for (const n of Object.values(c.nodes)) {
      expect(rectsIntersect(cand, { x: n.x, y: n.y, w: 248, h: 128 })).toBe(false)
    }
  })

  test('computeAutoLayout is deterministic and separates multiple roots', () => {
    const multi = createMultiRootCanvas()
    const patches1 = computeAutoLayout(multi.nodes, {})
    expect(patches1.length).toBeGreaterThan(0)
    // 应用后再次运行应返回 0 变更（幂等）
    const applied = { ...multi.nodes }
    for (const p of patches1) applied[p.id] = { ...applied[p.id], x: p.x, y: p.y }
    expect(computeAutoLayout(applied, {})).toEqual([])
    expect(applied['r2'].y).toBeGreaterThan(applied['r1'].y + 100)
  })

  test('computeAutoLayout handles 120-node large fixture cleanly', () => {
    const large = createLargeCanvas(120)
    const patches = computeAutoLayout(large.nodes, {})
    expect(patches.length).toBeGreaterThan(0)
  })
})
