import type { NotebookRelation, RelationType } from './types'

export function relationArrow(type: RelationType) {
  return type === 'related' ? '↔' : '→'
}

export function relationEndpoint(relation: NotebookRelation, side: 'source' | 'target') {
  const courseId = relation[`${side}_course_id`]
  const courseName = relation[`${side}_course_name`]
  const notebookId = relation[`${side}_notebook_id`]
  const notebookTitle = relation[`${side}_title`]
  const sectionTitle = relation[`${side}_section_title`]
  const blockId = relation[`${side}_block_id`]
  const path = `/courses/${encodeURIComponent(courseId)}/notebooks/${encodeURIComponent(notebookId)}`
  return {
    courseName, notebookTitle, sectionTitle, title: sectionTitle || notebookTitle,
    path: blockId ? `${path}?section=${encodeURIComponent(blockId)}` : path,
  }
}
