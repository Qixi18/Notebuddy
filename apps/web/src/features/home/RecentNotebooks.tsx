import { Link } from 'react-router-dom'
import { notebookUrl, type CatalogNotebook } from '../library/catalogModel'
export function RecentNotebooks({ notes, recent, courseName, hideHeading = false }: { notes: CatalogNotebook[]; recent: boolean; courseName: (id: string | null) => string; hideHeading?: boolean }) {
  if (!notes.length) return null
  return <section className="workspace-list">{!hideHeading && <h2>{recent ? '最近打开' : '最近修改'}</h2>}
    {notes.map(n => <Link key={n.id} to={notebookUrl(n)}><strong>{n.title}</strong><span>{courseName(n.course_id)}</span><span>打开 →</span></Link>)}
  </section>
}
