import { describe, expect, test } from 'vitest'
import {
  canReparent,
  dedupeSubtreeRoots,
  getAncestors,
  getHiddenDescendantCount,
  getVisibleNodeIds,
  resolveArrowNav,
} from '../src/features/ai-canvas/domain/graph'
import { CanvasHistoryManager } from '../src/features/ai-canvas/domain/history'
import { createSmallV1Canvas } from './fixtures/ai-canvas/fixtures'

describe('ai-canvas domain/graph', () => {
  test('prevents self-parenting and cycle reparenting', () => {
    const c = createSmallV1Canvas()
    expect(canReparent(c.nodes, 'root', 'root')).toBe(false)
    expect(canReparent(c.nodes, 'root', 'n-lim')).toBe(false)
    expect(canReparent(c.nodes, 'n-def', 'n-lim')).toBe(false)
    expect(canReparent(c.nodes, 'n-lim', 'n-geo')).toBe(true)
    expect(getAncestors(c.nodes, 'n-lim').map((n) => n.id)).toEqual(['root', 'n-def'])
  })

  test('dedupes nested subtree roots and respects collapsed visibility & arrow nav', () => {
    const c = createSmallV1Canvas()
    expect(dedupeSubtreeRoots(c.nodes, ['n-def', 'n-lim', 'n-geo']).sort()).toEqual(['n-def', 'n-geo'])

    c.nodes['n-def'].collapsed = true
    const visible = getVisibleNodeIds(c.nodes)
    expect(visible.has('n-def')).toBe(true)
    expect(visible.has('n-lim')).toBe(false)
    expect(getHiddenDescendantCount(c.nodes, 'n-def')).toBe(1)

    expect(resolveArrowNav(c.nodes, 'root', 'ArrowRight', visible)).toBe('n-def')
    expect(resolveArrowNav(c.nodes, 'n-def', 'ArrowDown', visible)).toBe('n-geo')
    expect(resolveArrowNav(c.nodes, 'n-def', 'ArrowRight', visible)).toBe('n-def')
    expect(resolveArrowNav(c.nodes, 'n-geo', 'ArrowLeft', visible)).toBe('root')
  })
})

describe('ai-canvas domain/history', () => {
  test('undoes and redoes subtree deletion restoring IDs, chats and sibling order', () => {
    const c = createSmallV1Canvas()
    const history = new CanvasHistoryManager(50)

    const removed = history.execute(c, { type: 'RemoveSubtrees', rootIds: ['n-def'] }, '删除子树')
    expect(removed.changed).toBe(true)
    expect(removed.next.nodes['n-def']).toBeUndefined()
    expect(removed.next.nodes['n-lim']).toBeUndefined()
    expect(removed.next.chats['n-def']).toBeUndefined()
    expect(removed.next.nodes['root'].children).toEqual(['n-geo'])
    expect(history.canUndo(c.id)).toBe(true)

    const undone = history.undo(removed.next)
    expect(undone.changed).toBe(true)
    expect(undone.next.nodes['n-def']).toBeDefined()
    expect(undone.next.nodes['n-lim']).toBeDefined()
    expect(undone.next.chats['n-def']).toHaveLength(2)
    // 精确恢复到原兄弟下标 0
    expect(undone.next.nodes['root'].children).toEqual(['n-def', 'n-geo'])
    expect(history.canRedo(c.id)).toBe(true)

    // 新编辑清空 redo 栈
    const moved = history.execute(undone.next, { type: 'MoveNodes', patches: [{ id: 'n-geo', x: 500, y: 320 }] })
    expect(moved.changed).toBe(true)
    expect(history.canRedo(c.id)).toBe(false)
  })

  test('no-op move does not push history entry', () => {
    const c = createSmallV1Canvas()
    const history = new CanvasHistoryManager(50)
    const noop = history.execute(c, { type: 'MoveNodes', patches: [{ id: 'root', x: 80, y: 180 }] })
    expect(noop.changed).toBe(false)
    expect(history.canUndo(c.id)).toBe(false)
  })
})
