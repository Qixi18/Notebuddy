import { Link } from 'react-router-dom'
import { Icon } from './HomeArt'
export function ImportLink({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      className={compact ? '' : 'nb-primary'}
      to="/courses"
      state={{ openCreateNote: true, uploadAfterCreate: true }}
    >
      <Icon name={compact ? 'file' : 'upload'} />
      {compact ? '上传 PDF/课件' : '导入资料'}
    </Link>
  )
}
export function HomeActions() {
  return (
    <nav className="nb-actions" aria-label="快捷操作">
      <ImportLink compact />
      <Link to="/courses" state={{ openCreateNote: true }}>
        <Icon name="pen" />
        新建笔记
      </Link>
      <Link to="/forest">
        <Icon name="forest" />
        知识森林
      </Link>
    </nav>
  )
}
