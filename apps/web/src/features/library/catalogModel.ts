import type { NotebookSummary } from '../../types'
import type { UnboundNotebookSummary } from '../../api/notebook'
import { api } from '../../api'
import type { Course } from '../../types'

export type CatalogNotebook = Pick<NotebookSummary, 'id' | 'title' | 'updated_at' | 'cover_url'> & { course_id: string | null }
export async function loadCatalog(courses: Course[]) {
  const results: CatalogNotebook[] = []
  let cursor = 0
  const errors: string[] = []
  const tasks = [null, ...courses.map(c => c.id)]
  await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const id = tasks[cursor++]
      try {
        const notes = id ? await api.listNotebooks(id) : await api.listUnboundNotebooks()
        results.push(...notes.map((n: NotebookSummary | UnboundNotebookSummary) => ({ ...n, course_id: id })))
      } catch { errors.push(id ?? 'unbound') }
    }
  }))
  return { notes: results, errors }
}
export function notebookUrl(note: CatalogNotebook) {
  return note.course_id ? '/courses/' + encodeURIComponent(note.course_id) + '/notebooks/' + encodeURIComponent(note.id) : '/notebooks/unbound/' + encodeURIComponent(note.id)
}
