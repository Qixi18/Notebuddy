/**
 * 初始示例画布的节点数据（首启种子）。
 * 唯一数据契约在 types.ts；这里只提供示例树。
 */
import type { CanvasNode } from './types'

export const MOCK_NODES: Record<string, CanvasNode> = {
  root: {
    id: 'root', parent: null, kind: 'root', title: 'RE 最优化讲义',
    label: { text: '资料', color: 'forest' },
    summary: '资料起点 · 你导入的 PDF / md / 笔记', x: 50, y: 320, children: ['c1', 'c2'],
  },
  c1: {
    id: 'c1', parent: 'root', kind: 'concept', title: '最优化一般模型',
    label: { text: '一级节点', color: 'sage' },
    summary: '一级概念 · min f(x) s.t. g(x)≥0, cᵢ(x)≥0', x: 330, y: 190, children: ['d1', 'd2'],
  },
  c2: {
    id: 'c2', parent: 'root', kind: 'concept', title: '凸性与最优解',
    label: { text: '一级节点', color: 'sage' },
    summary: '一级概念 · 为什么凸问题好解', x: 330, y: 450, children: [],
  },
  d1: {
    id: 'd1', parent: 'c1', kind: 'deep', title: '目标函数',
    label: { text: '二级节点', color: 'blue' },
    summary: '深挖节点 · 继承 2 代前辈记忆', x: 610, y: 110, children: ['d1a'],
  },
  d2: {
    id: 'd2', parent: 'c1', kind: 'deep', title: '约束条件',
    label: { text: '二级节点', color: 'blue' },
    summary: '深挖节点 · 继承 2 代前辈记忆', x: 610, y: 285, children: [],
  },
  d1a: {
    id: 'd1a', parent: 'd1', kind: 'deep', title: '为什么要最小化',
    label: { text: '三级节点', color: 'amber' },
    summary: '三级深挖 · 继承全部 3 代前辈记忆', x: 890, y: 70, children: [],
  },
}
