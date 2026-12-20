import { Link } from 'react-router-dom'
import { notebookUrl } from '../library/catalogModel'
import { HomeCover, Icon, palette, Progress } from './HomeArt'
import { ago, type BookItem } from './useHomeDashboard'

export function RecentNotebooks({ books, recent }: { books: BookItem[]; recent: boolean }) {
  return (
    <section>
      <h2>
        <Icon name="clock" />
        {recent ? '最近打开的笔记' : '最近修改的笔记'}
        <Link to="/courses">查看全部 →</Link>
      </h2>
      <div className="nb-notes">
        {books.map(({ note, course, time, detail }) => (
          <Link className={'nb-note tone-' + palette(course)} key={note.id} to={notebookUrl(note)}>
            <HomeCover index={palette(course)} url={note.cover_url} />
            <div>
              <div className="nb-title">
                <strong className="nb-line">{note.title}</strong>
                <small>
                  <Icon name="clock" />
                  {ago(time)}
                </small>
              </div>
              <span className="nb-pill nb-line">{course}</span>
              <div className="nb-position">
                <span className="nb-line" title={detail?.title}>{detail?.title ?? '打开笔记'}</span>
                {detail?.progress != null && <span>阅读位置 {detail.progress}%</span>}
              </div>
              <Progress value={detail?.progress} />
            </div>
          </Link>
        ))}
      </div>
      {!books.length && <p>还没有笔记，导入资料即可开始学习。</p>}
    </section>
  )
}
