import type { NotebookRelation, RelationType } from './types'

export function compareRelationImportance(a: NotebookRelation, b: NotebookRelation) {
  return (b.stale ? 0 : b.importance ?? 0) - (a.stale ? 0 : a.importance ?? 0) || a.id.localeCompare(b.id)
}

export function relationCoursePair(relation: NotebookRelation): [string, string] {
  const { source_course_id: source, target_course_id: target } = relation
  return source < target ? [source, target] : [target, source]
}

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
