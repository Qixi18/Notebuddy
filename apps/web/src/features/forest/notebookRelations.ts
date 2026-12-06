import type { CourseTree, SectionRead } from '../../types'
import type { NotebookRelation, TreeRelation } from './types'

/** Body block IDs are unique within a Notebook, not across the whole forest. */
export function sceneBlockId(notebookId: string, blockId: string): string {
  return JSON.stringify([notebookId, blockId])
}

export function notebookVineAnchorId(notebookId: string): string {
  return sceneBlockId(notebookId, '')
}

export function projectDirectory(tree: CourseTree): CourseTree {
  return {
    ...tree,
    notebooks: tree.notebooks.map(book => {
      const section = (value: SectionRead): SectionRead[] => value.block_id
        ? [{ ...value, id: sceneBlockId(book.id, value.block_id) }]
        : []
      const chapters = (rows: typeof book.chapters) => rows.map(chapter => ({
        ...chapter, sections: chapter.sections.flatMap(section),
      }))
      return {
        ...book, chapters: chapters(book.chapters),
        historical_sections: book.historical_sections.flatMap(section),
        removed_chapters: chapters(book.removed_chapters ?? []),
      }
    }),
  }
}

/** Resolve only current section anchors. Whole-Notebook links use a branch anchor. */
export function projectRelations(records: NotebookRelation[], trees: CourseTree[]): TreeRelation[] {
  const books = new Map(trees.flatMap(tree => tree.notebooks
    .filter(book => book.course_id === tree.course_id)
    .map(book => [book.id, book] as const)))
  return records.flatMap(record => {
    const source = books.get(record.source_notebook_id)
    const target = books.get(record.target_notebook_id)
    if (!source || !target || source.course_id !== record.source_course_id || target.course_id !== record.target_course_id) return []
    const anchor = (book: typeof source, blockId?: string | null) => blockId ? book.chapters
      .filter(chapter => !chapter.deleted_at).flatMap(chapter => chapter.sections)
      .concat(book.historical_sections ?? []).find(section => section.block_id === blockId)?.id : notebookVineAnchorId(book.id)
    const sourceId = anchor(source, record.source_block_id)
    const targetId = anchor(target, record.target_block_id)
    if (!sourceId || !targetId) return []
    return [{
      ...record, source_block_id: sourceId, target_block_id: targetId,
      source_section_anchor: Boolean(record.source_block_id), target_section_anchor: Boolean(record.target_block_id),
      status: 'confirmed', stale: record.stale ?? false, origin: record.origin ?? 'manual',
    }]
  })
}
