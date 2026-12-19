import type { CourseTree } from '../../types'
import type { ForestCourse } from '../forest/types'
import { stateLabels } from '../forest/types'

export function HomeStudyOverview({
  courses,
  trees,
  errors,
  onRoot,
  onNotebook,
  onRetry,
}: {
  courses: ForestCourse[]
  trees: CourseTree[]
  errors: Record<string, string>
  onRoot: (courseId: string) => void
  onNotebook: (courseId: string, notebookId: string) => void
  onRetry: (courseId: string) => void
}) {
  return (
    <aside className="home-study-overview" aria-labelledby="home-study-title">
      <header className="home-study-heading">
        <span className="home-study-kicker">学习空间</span>
        <h2 id="home-study-title">继续学习</h2>
        <p>从正在学习的课程和笔记接着开始。</p>
      </header>
      <div className="home-study-course-list">
        {courses.map((course, index) => {
          const tree = trees.find(item => item.course_id === course.course_id)
          const notebook = [...(tree?.notebooks ?? [])].sort((a, b) => a.tree_slot - b.tree_slot)[0]
          return (
            <article className="home-study-course" key={course.course_id}>
              <div className="home-study-course-mark" aria-hidden="true">{String(index + 1).padStart(2, '0')}</div>
              <div className="home-study-course-copy">
                <span className={`home-study-state is-${course.learning_state}`}><i />{stateLabels[course.learning_state]}</span>
                <h3 title={course.name}>{course.name}</h3>
                <p>{tree ? `${tree.notebooks.length} 本笔记 · ${course.note_count} 个知识点` : errors[course.course_id] ? '课程目录暂不可用' : '正在读取课程目录…'}</p>
                {notebook ? (
                  <button type="button" className="home-study-continue" onClick={() => onNotebook(course.course_id, notebook.id)}>
                    <span>{notebook.title}</span><span aria-hidden="true">继续阅读 ↗</span>
                  </button>
                ) : errors[course.course_id] ? (
                  <button type="button" className="home-study-continue is-empty" onClick={() => onRetry(course.course_id)}>
                    <span>重试读取目录</span><span aria-hidden="true">↻</span>
                  </button>
                ) : tree ? (
                  <button type="button" className="home-study-continue is-empty" onClick={() => onRoot(course.course_id)}>
                    <span>为课程添加第一本笔记</span><span aria-hidden="true">＋</span>
                  </button>
                ) : null}
              </div>
            </article>
          )
        })}
      </div>
      <div className="home-study-footnote">
        <span className="home-study-footnote-dot" aria-hidden="true" />
        <span>首页展示 {courses.length} 门在学课程</span>
      </div>
    </aside>
  )
}
