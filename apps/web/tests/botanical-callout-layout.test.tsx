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

describe('computeBotanicalCalloutLayout', () => {
  it('places branch titles and non-overlapping outer leaf callouts on both sides', () => {
    const books = [
      makeNotebook('nb-1', '笔记一 · 随机事件与概率', 0, ['古典概型', '条件概率', '全概率公式', '贝叶斯公式']),
      makeNotebook('nb-2', '笔记二 · 随机变量与分布', 1, ['离散型分布', '正态分布', '期望与方差', '大数定律']),
      makeNotebook('nb-3', '笔记三 · 极限定理', 2, ['中心极限定理', '切比雪夫不等式']),
    ]
    const branches = books.map(notebookGeometry)
    const canopy = forestCanopyGeometry('course-1', branches, new Set(), '')
    const layout = computeBotanicalCalloutLayout(canopy)

    expect(layout.branchLabels).toHaveLength(3)
    expect(layout.leafCallouts).toHaveLength(10)

    const left = layout.leafCallouts.filter(item => item.side === -1).sort((a, b) => a.labelY - b.labelY)
    const right = layout.leafCallouts.filter(item => item.side === 1).sort((a, b) => a.labelY - b.labelY)

    for (const column of [left, right]) {
      for (let i = 1; i < column.length; i += 1) {
        expect(column[i].labelY - column[i - 1].labelY).toBeGreaterThanOrEqual(26)
      }
    }

    expect(layout.bounds.x).toBeLessThan(canopy.bounds.x)
    expect(layout.bounds.x + layout.bounds.width).toBeGreaterThan(canopy.bounds.x + canopy.bounds.width)
  })

  it('handles an empty course without branches cleanly', () => {
    const canopy = forestCanopyGeometry('course-empty', [], new Set(), '')
    const layout = computeBotanicalCalloutLayout(canopy)
    expect(layout.branchLabels).toHaveLength(0)
    expect(layout.leafCallouts).toHaveLength(0)
    expect(layout.bounds.width).toBeGreaterThan(0)
  })
})
