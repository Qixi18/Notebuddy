import { Link } from 'react-router-dom'
import type { ForestCourse } from '../forest/types'
import type { Course } from '../../types'
import { HomeCover, palette } from './HomeArt'
import { ago } from './useHomeDashboard'

export function HomeCourseGrid({
  learning,
  courses,
  notes,
  opened,
  onCreate,
}: {
  learning: ForestCourse[]
  notes: { id: string; course_id: string | null }[]
  opened: Set<string>
  courses: Course[]
  onCreate: () => void
}) {
  return (
    <section>
      <h2>
        我的课程<Link to="/courses">查看全部课程 →</Link>
      </h2>
      <div className="nb-courses">
        {learning.map((c) => {
          const catalog = notes.filter((note) => note.course_id === c.course_id)
          const count = catalog.filter((note) => opened.has(note.id)).length
          const last = courses.find((row) => row.id === c.course_id)?.last_opened_at
          return (
            <Link
              className={'nb-course tone-' + palette(c.name)}
              key={c.course_id}
              data-course-id={c.course_id}
              to={'/forest?course=' + encodeURIComponent(c.course_id)}
            >
              <HomeCover course index={palette(c.name)} />
              <strong className="nb-line">{c.name}</strong>
              <small className="nb-line">
                {[
                  count
                    ? '近期打开 ' + count + '/' + catalog.length + ' 本'
                    : c.notebook_count != null
                      ? c.notebook_count + ' 本笔记'
                      : '',
                  !last && c.material_count != null ? c.material_count + ' 份资料' : '',
                  last ? '上次打开 ' + ago(Date.parse(last)) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {count > 0 && (
                <progress
                  aria-label="本机最近打开的笔记占比"
                  title="本机最近 12 条记录中打开过的笔记占比"
                  value={count}
                  max={catalog.length}
                />
              )}
            </Link>
          )
        })}
        <div className="nb-add">
          <button onClick={onCreate}><span aria-hidden="true">＋</span>新建课程</button>
          <Link to="/forest?home=manage">管理在学课程 →</Link>
        </div>
      </div>
    </section>
  )
}
