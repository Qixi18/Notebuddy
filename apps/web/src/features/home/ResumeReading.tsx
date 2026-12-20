import { NotePreviewMarkdown } from '../notebook/NotePreviewMarkdown'
import { Link } from 'react-router-dom'
import { notebookUrl } from '../library/catalogModel'
import { HomeCover, Icon, palette, Progress } from './HomeArt'
import { ago, type BookItem } from './useHomeDashboard'
import { ImportLink } from './HomeActions'

export function ResumeReading({ book, recent }: { book?: BookItem; recent: boolean }) {
  if (!book)
    return (
      <section>
        <h2>开始学习</h2>
        <div className="nb-panel nb-empty">
          <h3>开始你的第一本笔记</h3>
          <p>上传课件，或新建一本空白笔记。</p>
          <ImportLink />
        </div>
      </section>
    )
  const { note, course, time, detail } = book
  const sources = detail?.sources
  const url = notebookUrl(note)
  return (
    <section>
      <h2>{recent ? '继续上次学习' : '最近修改'}</h2>
      <div className="nb-panel nb-resume">
        <div className="nb-summary">
          <div className="nb-photo">
            <HomeCover index={palette(course)} url={note.cover_url} />
          </div>
          <div>
            <div className="nb-book-info">
              <span className="nb-pill nb-line" title={course}>{course}</span>
              <span className="nb-timestamp"><Icon name="clock" />{ago(time)}</span>
            </div>
            <h3 className="nb-line">{note.title}</h3>
            {detail?.title && <p className="nb-line" title={detail.title}>{detail.title}</p>}
            {detail?.excerpt && <div className="nb-excerpt">
              {detail.excerpt.includes('$') ? <NotePreviewMarkdown text={detail.excerpt} inline trimPartialFormula /> : detail.excerpt}
            </div>}
          </div>
        </div>
        <div className="nb-meta">
          {[
            detail?.progress != null ? '阅读位置 ' + detail.progress + '%' : '',
            sources?.length ? '关联 ' + sources.length + ' 份资料' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        <Progress value={detail?.progress} />
        <div className="nb-buttons">
          <Link className="nb-primary" aria-label={'继续阅读 ' + note.title} to={url}>
            继续学习 →
          </Link>
          {sources?.length === 1 && (
            <Link to={url + '?asset=' + encodeURIComponent(sources[0].id)}>查看对应原文</Link>
          )}
          {sources && sources.length > 1 && (
            <details>
              <summary>查看原文</summary>
              {sources.map(({ id, name }) => (
                <Link key={id} to={url + '?asset=' + encodeURIComponent(id)}>
                  {name}
                </Link>
              ))}
            </details>
          )}
        </div>
      </div>
    </section>
  )
}

export function RecentKnowledge({ books }: { books: BookItem[] }) {
  const seen = new Set<string>()
  const tags = books
    .flatMap(({ note, detail }) =>
      (detail?.headings ?? []).map((h) => ({
        ...h,
        url: notebookUrl(note) + '?section=' + encodeURIComponent(h.id),
      })),
    )
    .filter((h) => !seen.has(h.title) && seen.add(h.title))
    .slice(0, 9)
  return (
    <section>
      <h2>
        <Icon name="calendar" />
        近期学习
      </h2>
      <div className="nb-panel nb-knowledge">
        <strong>近期笔记中的知识点</strong>
        <div className="nb-tags">
          {tags.map((t) => (
            <Link title={t.title} key={t.title} to={t.url}>
              <Icon name="tag" />
              <span className="nb-line">{t.title}</span>
            </Link>
          ))}
          {!tags.length && <p>笔记中的章节标题会显示在这里。</p>}
        </div>
        <Link to="/forest">前往知识森林 →</Link>
      </div>
    </section>
  )
}
