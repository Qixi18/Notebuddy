import type { Canvas, CanvasNode, ChatMessage } from '../../../src/features/ai-canvas/types'

/**
 * 批次 00：AI 画布合成测试夹具（small-v1 / multi-root / broken-links / large）
 * 纯合成学习数据，不含真实课件或真实用户对话。
 */

export function createSmallV1Canvas(): Canvas {
  return {
    id: 'fixture-small-v1',
    title: '合成样本 · 导数基础',
    nodes: {
      root: {
        id: 'root',
        parent: null,
        kind: 'root',
        title: '高等数学 · 导数讲义',
        label: { text: '资料', color: 'forest' },
        summary: '导数的定义、几何意义与可导性条件',
        sourceMaterialId: 'm-calc-01',
        x: 80,
        y: 180,
        children: ['n-def', 'n-geo'],
      },
      'n-def': {
        id: 'n-def',
        parent: 'root',
        kind: 'concept',
        title: '导数的极限定义',
        label: { text: '一级节点', color: 'forest' },
        summary: '函数增量与自变量增量比值的极限',
        memory: '已明确导数定义为差商在 Δx→0 时的极限。',
        memoryUpTo: 2,
        x: 420,
        y: 90,
        children: ['n-lim'],
      },
      'n-lim': {
        id: 'n-lim',
        parent: 'n-def',
        kind: 'deep',
        title: '左右导数为什么都要存在',
        label: { text: '二级节点', color: 'sage' },
        summary: '双侧极限存在等价于左右极限存在且相等',
        focusText: '函数在某点可导当且仅当左右导数存在且相等',
        x: 760,
        y: 90,
        children: [],
      },
      'n-geo': {
        id: 'n-geo',
        parent: 'root',
        kind: 'concept',
        title: '切线与几何意义',
        label: { text: '一级节点', color: 'blue' },
        summary: '割线趋近于切线时的斜率',
        x: 420,
        y: 280,
        children: [],
      },
    },
    chats: {
      'n-def': [
        { who: 'me', text: '导数定义中的公式怎么写？', images: ['data:image/png;base64,iVBORw0KGgo='] },
        {
          who: 'ai',
          text: '定义为 $f\'(x_0) = \\lim_{\\Delta x \\to 0} \\frac{f(x_0 + \\Delta x) - f(x_0)}{\\Delta x}$。',
          thinking: '先给出标准差商极限定义，再说明存在条件。',
        },
      ],
      'n-geo': [
        { who: 'me', text: '竖直切线算可导吗？', files: [{ name: 'sketch.pdf', size: 1024 }] },
        { who: 'ai', text: '竖直切线处斜率为无穷大，因此导数不存在，但切线仍可能存在。' },
      ],
    },
    note: '# 导数复习笔记\n\n可导必连续，连续未必可导。',
    noteUpdatedAt: 1700000001000,
    mindmap: {
      overview: '导数连接了极限分析与切线几何。',
      nodes: [
        { id: 'mm1', label: '导数定义', kind: 'core', summary: '差商极限' },
        { id: 'mm2', label: '切线斜率', kind: 'concept', summary: '几何解释' },
      ],
      edges: [{ source: 'mm1', target: 'mm2', type: '相关', reason: '几何意义' }],
    },
    mindmapUpdatedAt: 1700000002000,
    view: { x: 20, y: 10, scale: 1 },
    updatedAt: 1700000003000,
  }
}

export function createMultiRootCanvas(): Canvas {
  return {
    id: 'fixture-multi-root',
    title: '合成样本 · 双资料多根画布',
    nodes: {
      r1: {
        id: 'r1',
        parent: null,
        kind: 'root',
        title: '微积分讲义',
        label: { text: '资料', color: 'forest' },
        summary: '第一份资料根',
        sourceMaterialId: 'm-1',
        x: 60,
        y: 80,
        children: ['a1'],
      },
      a1: {
        id: 'a1',
        parent: 'r1',
        kind: 'concept',
        title: '同名节点',
        label: { text: '一级节点', color: 'forest' },
        summary: '挂在微积分下的同名节点',
        x: 400,
        y: 80,
        children: [],
      },
      r2: {
        id: 'r2',
        parent: null,
        kind: 'root',
        title: '线性代数笔记',
        label: { text: '资料', color: 'blue' },
        summary: '第二份资料根',
        sourceMaterialId: 'n-2',
        x: 60,
        y: 360,
        children: ['b1'],
      },
      b1: {
        id: 'b1',
        parent: 'r2',
        kind: 'concept',
        title: '同名节点',
        label: { text: '一级节点', color: 'sage' },
        summary: '挂在线性代数下的同名节点',
        x: 400,
        y: 360,
        children: [],
      },
    },
    chats: {},
    view: { x: 0, y: 0, scale: 1 },
    updatedAt: 1700000010000,
  }
}

export function createBrokenLinksCanvas(): Canvas {
  return {
    id: 'fixture-broken-links',
    title: '合成样本 · 异常拓扑',
    nodes: {
      orphan: {
        id: 'orphan',
        parent: 'missing-parent',
        kind: 'concept',
        title: '孤儿节点',
        label: { text: '一级节点', color: 'amber' },
        summary: 'parent 指向不存在的节点',
        x: Number.NaN,
        y: 120,
        children: ['dup-child', 'dup-child'],
      },
      'dup-child': {
        id: 'dup-child',
        parent: 'orphan',
        kind: 'deep',
        title: '重复子节点',
        label: { text: '二级节点', color: 'sage' },
        summary: '在父节点 children 中重复出现',
        x: 420,
        y: 120,
        children: [],
      },
      'cyc-a': {
        id: 'cyc-a',
        parent: 'cyc-b',
        kind: 'concept',
        title: '环节点 A',
        label: { text: '环', color: 'clay' },
        summary: 'A -> B',
        x: 100,
        y: 340,
        children: ['cyc-b'],
      },
      'cyc-b': {
        id: 'cyc-b',
        parent: 'cyc-a',
        kind: 'concept',
        title: '环节点 B',
        label: { text: '环', color: 'clay' },
        summary: 'B -> A',
        x: 420,
        y: 340,
        children: ['cyc-a'],
      },
    },
    chats: {},
    view: { x: 0, y: 0, scale: 1 },
    updatedAt: 1700000020000,
  }
}

export function createLargeCanvas(nodeCount = 120, seed = 42): Canvas {
  const nodes: Record<string, CanvasNode> = {}
  const chats: Record<string, ChatMessage[]> = {}
  let s = seed
  const rand = () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
  nodes['n0'] = {
    id: 'n0',
    parent: null,
    kind: 'root',
    title: '规模测试根节点',
    label: { text: '资料', color: 'forest' },
    summary: '用于布局、查找与性能压测的合成树',
    x: 80,
    y: 200,
    children: [],
  }
  for (let i = 1; i < nodeCount; i++) {
    const id = `n${i}`
    const parentIdx = Math.floor(rand() * Math.min(i, Math.max(1, Math.floor(i * 0.6))))
    const parentId = `n${parentIdx}`
    nodes[id] = {
      id,
      parent: parentId,
      kind: parentIdx === 0 ? 'concept' : 'deep',
      title: `合成知识点 ${i}`,
      label: { text: parentIdx === 0 ? '一级节点' : '深挖', color: i % 2 === 0 ? 'forest' : 'sage' },
      summary: `第 ${i} 个合成节点的摘要说明，用于验证布局与查找。`,
      x: 80 + (i % 6) * 320,
      y: 80 + Math.floor(i / 6) * 180,
      children: [],
    }
    nodes[parentId].children.push(id)
    if (i % 5 === 0) {
      chats[id] = [
        { who: 'me', text: `关于知识点 ${i} 的核心问题是什么？` },
        { who: 'ai', text: `知识点 ${i} 承接 ${parentId}，重点在于理解边界条件。` },
      ]
    }
  }
  return {
    id: `fixture-large-${nodeCount}`,
    title: `合成样本 · ${nodeCount} 节点`,
    nodes,
    chats,
    view: { x: 0, y: 0, scale: 1 },
    updatedAt: 1700000030000,
  }
}
