import { plainText } from '../notebook-editor/document'
import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { DocNode, NotebookReadingPosition } from '../../types'
import type { CatalogNotebook } from '../library/catalogModel'

function plain(node: DocNode): string {
  return node.text ?? (node.content ?? []).map(plain).join('')
}
export function summarize(blocks: DocNode[], position?: NotebookReadingPosition | null) {
  const at = position?.block_id ? blocks.findIndex((b) => b.attrs?.blockId === position.block_id) : -1
  const headings = blocks
    .flatMap((b, i) =>
      b.type === 'heading' && typeof b.attrs?.blockId === 'string'
        ? [{ id: b.attrs.blockId, title: plain(b).trim().slice(0, 90), i }]
        : [],
    )
    .filter((h) => h.title)
  const current = headings.filter((h) => h.i <= at).pop()
  const paragraph = blocks.slice(Math.max(0, at)).find((b) => b.type === 'paragraph' && plainText(b).trim())
  return {
    title: current?.title ?? (at < 0 ? headings[0]?.title : undefined),
    excerpt: paragraph ? plainText(paragraph).trim().slice(0, 240) : undefined,
    progress: at < 0 ? undefined : Math.round((100 * (at + (position?.section_offset ?? 0))) / blocks.length),
    headings: [...headings.filter((h) => h.i <= at).reverse(), ...headings.filter((h) => h.i > at)].slice(0, 9),
  }
}
type Detail = ReturnType<typeof summarize> & { sources?: { id: string; name: string }[] }
export function useHomeDashboard(notes: CatalogNotebook[], reload: number) {
  const [details, setDetails] = useState<Record<string, Detail>>({})
  const key = JSON.stringify(notes.map((n) => [n.id, n.course_id, n.updated_at]))
  useEffect(() => {
    let active = true
    setDetails({})
    // Only the visible books need a preview. Never persist document content in storage.
    for (const [i, n] of notes.entries()) {
      void (async () => {
        const [doc, pos, sources] = await Promise.all([
          (n.course_id
            ? api.getNotebookDocument(n.course_id, n.id)
            : api.getUnboundNotebookDocument(n.id)
          ).catch(() => null),
          n.course_id ? api.getReadingPosition(n.course_id, n.id).catch(() => null) : null,
          i === 0
            ? api
                .listNotebookAssets(n.id)
                .then((rows) =>
                  rows
                    .filter((a) => a.role === 'source_material')
                    .map((a) => ({ id: a.id, name: a.original_name })),
                )
                .catch(() => undefined)
            : undefined,
        ])
        const detail = { ...summarize(doc?.content.content ?? [], pos), sources }
        if (active) setDetails((old) => ({ ...old, [n.id]: detail }))
      })().catch(() => {
        /* Preview failures must not block opening the book. */
      })
    }
    return () => {
      active = false
    }
  }, [key, reload])
  return details
}
export type BookItem = { note: CatalogNotebook; course: string; time: number; detail?: Detail }
export function ago(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60000)
  if (!Number.isFinite(minutes)) return ''
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  return Math.floor(minutes / 1440) + ' 天前'
}
