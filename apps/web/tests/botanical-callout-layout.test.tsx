import { describe, expect, it } from 'vitest'
import { computeBotanicalCalloutLayout } from '../src/features/tree/botanicalCalloutLayout'
import { forestCanopyGeometry } from '../src/features/tree/courseCanopyGeometry'
import { notebookGeometry } from '../src/features/tree/treeGeometry'
import type { NotebookRead } from '../src/types'

function makeNotebook(id: string, title: string, slot: number, sectionTitles: string[]): NotebookRead {
  return {
    id,
    course_id: 'course-1',
    title,
    tree_slot: slot,
    chapters: [
      {
        id: `${id}-ch-0`,
        title: '主章节',
        deleted_at: null,
        sections: sectionTitles.map((secTitle, idx) => ({
          id: `${id}-sec-${idx}`,
          notebook_id: id,
          block_id: `${id}-blk-${idx}`,
          title: secTitle,
          tree_slot: idx,
          material_id: null,
          order_index: idx,
          deleted_at: null,
        })),
      },
    ],
    historical_sections: [],
  } as unknown as NotebookRead
}

describe('computeBotanicalCalloutLayout (Scheme B radial leaf-proximity)', () => {
  it('places branch base anchors and short curved radial callouts around leaves', () => {
    const books = [
      makeNotebook('nb-1', '随机事件与概率', 0, ['古典概型', '条件概率', '全概率公式', '贝叶斯公式']),
      makeNotebook('nb-2', '随机变量与分布', 1, ['离散型分布', '正态分布', '期望与方差', '大数定律']),
      makeNotebook('nb-3', '极限定理', 2, ['中心极限定理', '切比雪夫不等式']),
    ]
    const branches = books.map(notebookGeometry)
    const canopy = forestCanopyGeometry('course-1', branches, new Set(), '')
    const layout = computeBotanicalCalloutLayout(canopy)

    expect(layout.branchLabels).toHaveLength(3)
    expect(layout.branchLabels[0].displayTitle).toContain('笔记一')
    expect(layout.branchLabels[0].subtitle).toBe('4 个知识点')
    expect(layout.leafCallouts).toHaveLength(10)

    for (const callout of layout.leafCallouts) {
      expect(callout.leaderPath).toContain(' Q ')
      const dist = Math.hypot(callout.tip.x - callout.dot.x, callout.tip.y - callout.dot.y)
      expect(dist).toBeGreaterThanOrEqual(20)
      expect(dist).toBeLessThanOrEqual(122)
    }

    expect(layout.bounds.width).toBeGreaterThan(canopy.bounds.width)
  })

  it('handles an empty course without branches cleanly', () => {
    const canopy = forestCanopyGeometry('course-empty', [], new Set(), '')
    const layout = computeBotanicalCalloutLayout(canopy)
    expect(layout.branchLabels).toHaveLength(0)
    expect(layout.leafCallouts).toHaveLength(0)
    expect(layout.bounds.width).toBeGreaterThan(0)
  })
})

