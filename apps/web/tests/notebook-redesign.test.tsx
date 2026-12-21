import { describe, expect, it } from 'vitest'
import { extractLearningIndex } from '../src/features/notebook-navigation/LearningOutlinePanel'
import { filterSlashCommands } from '../src/features/notebook-editor/slashCommands'

describe('Notebook Redesign: learning index & slash commands', () => {
  it('extracts sections, formulas, examples, and semantic highlights with stable blockIds', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { blockId: 'h-1', level: 1 }, content: [{ type: 'text', text: '§1 随机变量' }] },
        { type: 'heading', attrs: { blockId: 'h-2', level: 2 }, content: [{ type: 'text', text: '数学定义' }] },
        {
          type: 'callout',
          attrs: { blockId: 'c-1', tone: 'definition', title: '定义 1.1 随机变量' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '设 S 为样本空间' }] }],
        },
        { type: 'blockMath', attrs: { blockId: 'm-1', latex: 'E(X) = np' } },
        {
          type: 'example',
          attrs: { blockId: 'e-1', title: '例 1 抛硬币三次' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '样本空间 8 种结果' }] }],
        },
      ],
    }

    const index = extractLearningIndex(doc)
    expect(index.sections).toHaveLength(2)
    expect(index.sections[1].parentId).toBe('h-1')
    expect(index.formulas).toEqual([
      { id: 'm-1', label: 'E(X) = np', subtitle: '§1 随机变量', level: 1, kind: 'formulas' },
    ])
    expect(index.examples).toHaveLength(1)
    expect(index.examples[0].id).toBe('e-1')
    expect(index.highlights).toHaveLength(1)
    expect(index.highlights[0].subtitle).toContain('定义')
  })

  it('filters redesigned learning and Mermaid slash commands by Chinese and English aliases', () => {
    expect(filterSlashCommands('定义').some((c) => c.id === 'definition')).toBe(true)
    expect(filterSlashCommands('证明').some((c) => c.id === 'toggle-proof')).toBe(true)
    expect(filterSlashCommands('流程图').some((c) => c.id === 'mermaid-flowchart')).toBe(true)
    expect(filterSlashCommands('mindmap').some((c) => c.id === 'mermaid-mindmap')).toBe(true)
  })
})
