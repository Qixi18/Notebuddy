import { Link } from 'react-router-dom'
import { notebookUrl, type CatalogNotebook } from '../library/catalogModel'
export function ResumeReading({ note, recent, courseName }: { note?: CatalogNotebook; recent: boolean; courseName?: string }) {
  return <section className="workspace-resume"><p className="workspace-eyebrow">{recent ? '继续学习' : '最近修改'}</p>
    <h2>{note?.title ?? '开始你的第一本笔记'}</h2>
    <p>{note ? courseName : '创建笔记本后，可以导入资料并开始阅读。'}</p>
    {note ? <Link className="workspace-primary" to={notebookUrl(note)}>继续阅读 →</Link> : <>
      <Link className="workspace-primary" to="/courses" state={{ openCreateNote: true, uploadAfterCreate: true }}>导入第一份资料 →</Link>
      <Link to="/courses" state={{ openCreateNote: true }}>新建空白笔记本</Link>
    </>}
  </section>
}
