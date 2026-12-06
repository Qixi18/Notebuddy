import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Selection } from '@tiptap/pm/state'

type DropTarget = { position: number; left: number; top: number; width: number }
type Drag = {
  id: number
  editor: Editor
  source: number
  doc: ProseMirrorNode
  x: number
  y: number
  originX: number
  originY: number
  frame: number
  scrollHost: HTMLElement
}

export function moveNotebookBlock(editor: Editor, source: number, destination: number): boolean {
  const { doc, tr } = editor.state
  if (source < 0 || source >= doc.content.size || destination < 0 || destination > doc.content.size) return false
  const parent = doc.resolve(source)
  const block = parent.nodeAfter
  if (parent.depth !== 0 || !block || doc.resolve(destination).depth !== 0
    || destination === source || destination === source + block.nodeSize) return false
  tr.delete(source, source + block.nodeSize)
  const position = tr.mapping.map(destination)
  tr.insert(position, block)
  const selection = NodeSelection.isSelectable(block)
    ? NodeSelection.create(tr.doc, position) : Selection.near(tr.doc.resolve(position))
  editor.view.dispatch(tr.setSelection(selection))
  return true
}

function dropTarget({ editor, x, y, scrollHost }: Drag): DropTarget | null {
  const root = editor.view.dom
  const rect = root.getBoundingClientRect()
  const viewport = scrollHost === document.scrollingElement ? null : scrollHost.getBoundingClientRect()
  const top = Math.max(viewport?.top ?? 0, rect.top)
  const bottom = Math.min(viewport?.bottom ?? window.innerHeight, rect.bottom)
  if (x < rect.left - 65 || x > rect.right + 20 || bottom <= top || y < top - 12 || y > bottom + 12) return null
  const hit = editor.view.posAtCoords({
    left: Math.max(rect.left + 2, Math.min(x, rect.right - 2)),
    top: Math.max(top + 1, Math.min(y, bottom - 1)),
  })
  if (!hit) return null
  const doc = editor.state.doc
  const resolved = doc.resolve(hit.pos)
  const position = resolved.depth ? resolved.before(1) : resolved.nodeAfter ? hit.pos : hit.pos - (resolved.nodeBefore?.nodeSize ?? 0)
  const element = editor.view.nodeDOM(position)
  const node = doc.nodeAt(position)
  if (!(element instanceof HTMLElement) || !node) return null
  const box = element.getBoundingClientRect()
  const after = y > (box.top + box.bottom) / 2
  return { position: position + (after ? node.nodeSize : 0), left: rect.left, top: after ? box.bottom : box.top, width: rect.width }
}

export function useNotebookBlockDrag() {
  const dragRef = useRef<Drag | null>(null)
  const [line, setLine] = useState<DropTarget | null>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => () => {
    const drag = dragRef.current
    if (drag) cancelAnimationFrame(drag.frame)
  }, [])

  function finish(event: ReactPointerEvent<HTMLElement>, drop: boolean) {
    const drag = dragRef.current
    if (!drag || drag.id !== event.pointerId) return
    dragRef.current = null
    cancelAnimationFrame(drag.frame)
    setLine(null)
    setDragging(false)
    if (drag.editor.isDestroyed) return
    drag.editor.commands.setMeta('lockDragHandle', false)
    if (!drop || drag.editor.state.doc !== drag.doc || !drag.editor.isEditable
      || Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY) < 5) return
    const target = dropTarget({ ...drag, x: event.clientX, y: event.clientY })
    if (target) moveNotebookBlock(drag.editor, drag.source, target.position)
  }

  function update(drag: Drag) {
    if (dragRef.current !== drag || drag.editor.isDestroyed) return
    if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) >= 5) {
      setDragging(true)
      const bounds = drag.scrollHost === document.scrollingElement
        ? { top: 62, bottom: window.innerHeight } : drag.scrollHost.getBoundingClientRect()
      if (drag.y >= bounds.top - 8 && drag.y < bounds.top + 28) drag.scrollHost.scrollTop -= 9
      if (drag.y <= bounds.bottom + 8 && drag.y > bounds.bottom - 28) drag.scrollHost.scrollTop += 9
      const target = dropTarget(drag)
      const source = drag.doc.nodeAt(drag.source)
      const next = target && target.position !== drag.source && target.position !== drag.source + (source?.nodeSize ?? 0) ? target : null
      setLine((current) => current?.top === next?.top && current?.left === next?.left && current?.width === next?.width ? current : next)
    }
    drag.frame = requestAnimationFrame(() => update(drag))
  }

  function start(event: ReactPointerEvent<HTMLElement>, editor: Editor, source: number) {
    if (event.button !== 0 || dragRef.current || !editor.isEditable || !editor.state.doc.nodeAt(source)) return
    const canvas = editor.view.dom.closest<HTMLElement>('.notebook-document-canvas')
    const scrollHost = canvas && !window.matchMedia('(max-width: 760px)').matches ? canvas : document.scrollingElement as HTMLElement | null
    if (!scrollHost) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const drag = {
      id: event.pointerId, editor, source, doc: editor.state.doc, scrollHost,
      x: event.clientX, y: event.clientY, originX: event.clientX, originY: event.clientY, frame: 0,
    }
    dragRef.current = drag
    editor.commands.setMeta('lockDragHandle', true)
    drag.frame = requestAnimationFrame(() => update(drag))
  }

  function move(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current
    if (drag?.id !== event.pointerId) return
    drag.x = event.clientX
    drag.y = event.clientY
  }

  return { line, dragging, start, move, finish }
}
