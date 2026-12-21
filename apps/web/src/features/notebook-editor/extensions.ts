import { Extension, Mark, Node, mergeAttributes, type AnyExtension } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics'
import StarterKit from '@tiptap/starter-kit'

import { withApiBase } from '../../api/apiBase'
import { Placeholder } from '@tiptap/extensions'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { NodeSelection, Plugin, TextSelection } from '@tiptap/pm/state'
import { Fragment } from '@tiptap/pm/model'
import { CalloutView } from './CalloutView'
import { ToggleView } from './ToggleView'
import { MermaidBlockView } from '../notebook-diagrams/MermaidBlockView'
import { newBlockId } from './document'
import { LegacyMathDisplay, notebookKatexOptions, renderWrappedMath } from './legacyMath'

const NotebookBlockMath = BlockMath.extend({
  addNodeView() {
    const render = this.parent?.()
    return render ? renderWrappedMath(render) : null
  },
})

const NotebookInlineMath = InlineMath.extend({
  addNodeView() {
    const render = this.parent?.()
    return render ? renderWrappedMath(render) : null
  },
})

const NotebookHighlight = Mark.create({
  name: 'highlight',
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: () => ['mark', 0],
})

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    notebookBlocks: {
      moveBlockUp: () => ReturnType
      moveBlockDown: () => ReturnType
      setCallout: (attrs?: { tone?: string; title?: string }) => ReturnType
      setExample: (attrs?: { title?: string }) => ReturnType
      setToggle: (attrs?: { title?: string; kind?: string; defaultOpen?: boolean }) => ReturnType
      insertMermaid: (attrs?: { diagramType?: string; title?: string; source?: string; caption?: string }) => ReturnType
      toggleBlockLock: (blockId?: string) => ReturnType
      insertImage: (attrs: { src: string; attachmentId?: string; assetId?: string; alt?: string; title?: string; width?: number | null }) => ReturnType
    }
  }
}

const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'table',
  'image',
  'blockMath',
]

export const NotebookBlockIds = Extension.create({
  name: 'notebookBlockIds',
  addGlobalAttributes() {
    return [{
      types: [...BLOCK_TYPES, 'callout', 'example', 'toggle', 'mermaid'],
      attributes: {
        blockId: {
          default: null,
          parseHTML: (element) => element.getAttribute('data-block-id'),
          renderHTML: (attributes) => attributes.blockId ? { 'data-block-id': attributes.blockId } : {},
        },
        locked: {
          default: false,
          parseHTML: (element) => element.getAttribute('data-locked') === 'true',
          renderHTML: (attributes) => attributes.locked ? { 'data-locked': 'true' } : {},
        },
      },
    }]
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction: (transactions, _oldState, newState) => {
        if (!transactions.some((transaction) => transaction.docChanged)) return null
        const updates: Array<{ pos: number; attrs: Record<string, unknown> }> = []
        const used = new Set<string>()
        const tracked = new Set([...BLOCK_TYPES, 'callout', 'example', 'toggle', 'mermaid'])
        newState.doc.forEach((node, offset) => {
          if (!tracked.has(node.type.name)) return
          const blockId = node.attrs.blockId
          if (typeof blockId === 'string' && blockId && !used.has(blockId)) {
            used.add(blockId)
            return
          }
          updates.push({ pos: offset, attrs: { ...node.attrs, blockId: newBlockId(node.type.name) } })
        })
        if (!updates.length) return null
        const transaction = newState.tr
        for (const update of updates) {
          transaction.setNodeMarkup(update.pos, undefined, update.attrs)
        }
        return transaction
      },
    })]
  },
})

function moveBlock(direction: -1 | 1) {
  return ({ state, dispatch }: { state: import('@tiptap/pm/state').EditorState; dispatch?: (tr: import('@tiptap/pm/state').Transaction) => void }) => {
    const selection = state.selection
    const { $from } = selection
    const wholeBlockSelected = selection instanceof NodeSelection && $from.depth === 0
    if (!wholeBlockSelected && $from.depth < 1) return false
    const index = $from.index(0)
    const target = index + direction
    if (target < 0 || target >= state.doc.childCount) return false
    if (!dispatch) return true
    const moved = state.doc.child(index)
    const neighbor = state.doc.child(target)
    const originalPos = wholeBlockSelected ? $from.pos : $from.before(1)
    const start = direction === 1 ? originalPos : originalPos - neighbor.nodeSize
    const end = start + moved.nodeSize + neighbor.nodeSize
    const position = direction === 1 ? originalPos + neighbor.nodeSize : start
    const nodes = direction === 1 ? [neighbor, moved] : [moved, neighbor]
    const transaction = state.tr.replaceWith(start, end, Fragment.fromArray(nodes))
    const selectionStaysInBlock = selection instanceof TextSelection && selection.to < originalPos + moved.nodeSize
    if (wholeBlockSelected) transaction.setSelection(NodeSelection.create(transaction.doc, position))
    else if (selectionStaysInBlock) transaction.setSelection(TextSelection.create(transaction.doc,
      position + selection.anchor - originalPos, position + selection.head - originalPos))
    else transaction.setSelection(TextSelection.near(transaction.doc.resolve(position + 1)))
    dispatch(transaction.scrollIntoView())
    return true
  }
}

export const NotebookBlocks = Extension.create({
  name: 'notebookBlocks',
  addCommands() {
    return {
      moveBlockUp: () => moveBlock(-1),
      moveBlockDown: () => moveBlock(1),
    }
  },
  addKeyboardShortcuts() {
    return {
      'Alt-ArrowUp': () => this.editor.commands.moveBlockUp(),
      'Alt-ArrowDown': () => this.editor.commands.moveBlockDown(),
    }
  },
})

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      blockId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-block-id'),
        renderHTML: (attributes) => attributes.blockId ? { 'data-block-id': attributes.blockId } : {},
      },
      tone: {
        default: 'tip',
        parseHTML: (element) => element.getAttribute('data-tone') || 'tip',
        renderHTML: (attributes) => ({ 'data-tone': attributes.tone }),
      },
      title: {
        default: '重点提示',
        parseHTML: (element) => element.getAttribute('data-title') || '重点提示',
        renderHTML: (attributes) => ({ 'data-title': attributes.title }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-callout]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-callout': '', class: 'nb-callout' }), 0]
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView)
  },
  addCommands() {
    return {
      setCallout: (attrs) => ({ commands }) => commands.insertContent({
        type: this.name,
        attrs: { blockId: newBlockId('callout'), tone: attrs?.tone ?? 'tip', title: attrs?.title ?? '重点提示' },
        content: [{ type: 'paragraph' }],
      }),
    }
  },
})

export const Example = Node.create({
  name: 'example',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      blockId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-block-id'),
        renderHTML: (attributes) => attributes.blockId ? { 'data-block-id': attributes.blockId } : {},
      },
      title: {
        default: '例题',
        parseHTML: (element) => element.getAttribute('data-title') || '例题',
        renderHTML: (attributes) => ({ 'data-title': attributes.title }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-example]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-example': '', class: 'nb-example' }), 0]
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView)
  },
  addCommands() {
    return {
      setExample: (attrs) => ({ commands }) => commands.insertContent({
        type: this.name,
        attrs: { blockId: newBlockId('example'), title: attrs?.title ?? '例题' },
        content: [{ type: 'paragraph' }],
      }),
    }
  },
})

export const NotebookImage = Image.extend({
  // 正文里持久化的是根相对 URL（文档契约要求稳定、与主机无关），
  // 桌面 app:// 来源下必须在渲染时补上 API 基址，否则会被协议处理器回退成 HTML。
  renderHTML({ HTMLAttributes }) {
    return ['img', { ...HTMLAttributes, src: withApiBase(String(HTMLAttributes.src ?? '')) }]
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      attachmentId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-attachment-id'),
        renderHTML: (attributes) => attributes.attachmentId ? { 'data-attachment-id': attributes.attachmentId } : {},
      },
      assetId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-asset-id'),
        renderHTML: (attributes) => attributes.assetId ? { 'data-asset-id': attributes.assetId } : {},
      },
      width: {
        default: null,
        parseHTML: (element) => {
          const width = element.style.width
          return width?.endsWith('%') ? Number.parseInt(width, 10) || null : null
        },
        renderHTML: (attributes) => attributes.width
          ? { style: `width: ${attributes.width}%; max-width: none; height: auto` }
          : { style: 'max-width: 100%; height: auto' },
      },
    }
  },
  addCommands() {
    return {
      ...this.parent?.(),
      insertImage: (attrs) => ({ commands }) => commands.insertContent({
        type: 'image',
        attrs: { src: attrs.src, attachmentId: attrs.attachmentId ?? null, assetId: attrs.assetId ?? null, alt: attrs.alt ?? '', title: attrs.title ?? null, width: attrs.width ?? null },
      }),
    }
  },
}).configure({ inline: false, allowBase64: false })

const Toggle = Node.create({
  name: 'toggle',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      blockId: { default: null },
      title: { default: '查看详细解答' },
      kind: { default: 'solution' },
      defaultOpen: { default: false },
      locked: { default: false },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="toggle"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toggle' }), 0]
  },
  addNodeView() {
    return ReactNodeViewRenderer(ToggleView)
  },
  addCommands() {
    return {
      setToggle: (attrs) => ({ commands }) => commands.insertContent({
        type: 'toggle',
        attrs: {
          blockId: newBlockId('toggle'),
          title: attrs?.title ?? '查看详细解答',
          kind: attrs?.kind ?? 'solution',
          defaultOpen: attrs?.defaultOpen ?? false,
          locked: false,
        },
        content: [{ type: 'paragraph' }],
      }),
    }
  },
})

const MermaidBlock = Node.create({
  name: 'mermaid',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      blockId: { default: null },
      diagramType: { default: 'flowchart' },
      title: { default: '知识结构图' },
      source: { default: 'flowchart TD\n    A[核心概念] --> B[子概念 1]\n    A --> C[子概念 2]' },
      caption: { default: '' },
      locked: { default: false },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="mermaid"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'mermaid' })]
  },
  addNodeView() {
    return ReactNodeViewRenderer(MermaidBlockView)
  },
  addCommands() {
    return {
      insertMermaid: (attrs) => ({ commands }) => commands.insertContent({
        type: 'mermaid',
        attrs: {
          blockId: newBlockId('diagram'),
          diagramType: attrs?.diagramType ?? 'flowchart',
          title: attrs?.title ?? '知识结构图',
          source: attrs?.source ?? 'flowchart TD\n    A[核心概念] --> B[子概念 1]\n    A --> C[子概念 2]',
          caption: attrs?.caption ?? '',
          locked: false,
        },
      }),
      toggleBlockLock: (blockId) => ({ state, dispatch }) => {
        let targetPos: number | null = null
        let targetNode: import('@tiptap/pm/model').Node | null = null
        if (blockId) {
          state.doc.forEach((node, offset) => {
            if (node.attrs.blockId === blockId) {
              targetPos = offset
              targetNode = node
            }
          })
        } else if (state.selection.$from.depth >= 1) {
          targetPos = state.selection.$from.before(1)
          targetNode = state.doc.nodeAt(targetPos)
        }
        if (targetPos === null || !targetNode) return false
        if (!dispatch) return true
        dispatch(state.tr.setNodeMarkup(targetPos, undefined, {
          ...targetNode.attrs,
          locked: !targetNode.attrs.locked,
        }))
        return true
      },
    }
  },
})

export function buildExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      codeBlock: { languageClassPrefix: 'language-' },
    }),
    NotebookBlockIds,
    NotebookBlocks,
    NotebookHighlight,
    Callout,
    Example,
    Toggle,
    MermaidBlock,
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false, allowTableNodeSelection: true }),
    TableRow,
    TableHeader,
    TableCell,
    NotebookImage,
    NotebookBlockMath.configure({ katexOptions: { ...notebookKatexOptions, displayMode: true } }),
    NotebookInlineMath.configure({ katexOptions: { ...notebookKatexOptions, displayMode: false } }),
    LegacyMathDisplay,
    Placeholder.configure({
      placeholder: ({ node }) => {
        if (node.type.name === 'heading') return '输入标题'
        if (node.type.name === 'paragraph') return '输入正文，选中文字可使用 AI，输入 / 插入内容块…'
        return ''
      },
    }),
  ]
}
