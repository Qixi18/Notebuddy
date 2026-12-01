import type { Editor } from '@tiptap/react'
import { docToMarkdown, type DocNode } from './document'

export type RevisionSelection = {
  block_id: string
  start: number | null
  end: number | null
  path: number[]
  preview: string
}

export function readRevisionSelection(editor: Editor): RevisionSelection | undefined {
  const { $from, $to, empty } = editor.state.selection
  const root = $from.depth > 0 ? $from.node(1) : $from.nodeAfter
  const node = $from.depth > 0 ? $from.parent : root
  const blockId: unknown = root?.attrs.blockId
  if (!node || typeof blockId !== 'string') return
  const type = node.type.name
  let start: number | null = null
  let end: number | null = null
  if (type === 'paragraph' || type === 'heading') {
    if ($from.depth === 0 || $from.depth !== $to.depth || $from.start() !== $to.start()) return
    if (!empty && ($from.parentOffset !== 0 || $to.parentOffset !== node.content.size)) {
      start = $from.parentOffset
      end = $to.parentOffset
    }
  } else if (type !== 'blockMath' || $to.pos !== $from.pos + node.nodeSize) return

  const selected = start === null || end === null
    ? node.toJSON()
    : { type: 'paragraph', content: node.content.cut(start, end).toJSON() }
  if (selected.content?.some((child: DocNode) => child.type === 'image')) return
  const preview = docToMarkdown({ type: 'doc', content: [selected as DocNode] }).trim()
  if (!preview || preview.length > 4000) return
  const path = Array.from({ length: Math.max(0, $from.depth - 1) }, (_, index) => $from.index(index + 1))
  return { block_id: blockId, start, end, path, preview }
}
