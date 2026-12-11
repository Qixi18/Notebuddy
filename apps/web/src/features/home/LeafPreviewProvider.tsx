import { createContext, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { api } from '../../api'
import { sceneBlockId } from '../forest/notebookRelations'
import type { NotebookRelation } from '../forest/types'

type SectionsRequest = ReturnType<typeof api.getNotebookSections>
type LinkedLeaf = { relation: NotebookRelation; otherSide: 'source' | 'target' }
type PreviewContext = {
  relations: ReadonlyMap<string, LinkedLeaf[]>
  loadSections: (courseId: string, notebookId: string, revision: number) => SectionsRequest
}

export const LeafPreviewContext = createContext<PreviewContext | undefined>(undefined)

export function LeafPreviewProvider({ relations, children }: { relations: NotebookRelation[]; children: ReactNode }) {
  const cache = useRef(new Map<string, SectionsRequest>())
  const loadSections = useCallback((courseId: string, notebookId: string, revision: number) => {
    const key = JSON.stringify([courseId, notebookId, revision])
    const stored = cache.current.get(key)
    if (stored) return stored
    const pending = api.getNotebookSections(courseId, notebookId)
    if (cache.current.size >= 12) {
      const oldest = cache.current.keys().next().value
      if (oldest !== undefined) cache.current.delete(oldest)
    }
    cache.current.set(key, pending)
    void pending.catch(() => { if (cache.current.get(key) === pending) cache.current.delete(key) })
    return pending
  }, [])
  const indexed = useMemo(() => {
    const rows = new Map<string, LinkedLeaf[]>()
    const add = (notebookId: string, blockId: string | null | undefined, link: LinkedLeaf) => {
      if (!blockId) return
      const key = sceneBlockId(notebookId, blockId)
      const entries = rows.get(key)
      if (entries) entries.push(link)
      else rows.set(key, [link])
    }
    for (const relation of relations) {
      if (relation.stale) continue
      add(relation.source_notebook_id, relation.source_block_id, { relation, otherSide: 'target' })
      add(relation.target_notebook_id, relation.target_block_id, { relation, otherSide: 'source' })
    }
    return rows
  }, [relations])
  const value = useMemo(() => ({ relations: indexed, loadSections }), [indexed, loadSections])
  return <LeafPreviewContext.Provider value={value}>{children}</LeafPreviewContext.Provider>
}
