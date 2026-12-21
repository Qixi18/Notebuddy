import type { ForestCourse } from './types'

export function ForestCourseSwitcher({
  courses,
  activeCourseId,
  onSelect,
}: {
  courses: ForestCourse[]
  activeCourseId?: string
  onSelect: (courseId: string) => void
}) {
  if (!courses.length) return null

  return (
    <nav className="forest-course-switcher" aria-label="切换知识树课程">
      <span className="forest-course-switcher-label">选择课程：</span>
      <div className="forest-course-switcher-list" role="tablist" aria-label="课程列表">
        {courses.map(course => {
          const active = course.course_id === activeCourseId
          return (
            <button
              key={course.course_id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`forest-course-switcher-item${active ? ' is-active' : ''}`}
              onClick={() => onSelect(course.course_id)}
              title={course.name}
            >
              {active && (
                <svg
                  className="forest-course-switcher-leaf"
                  viewBox="0 0 14 14"
                  width="13"
                  height="13"
                  aria-hidden="true"
                >
                  <path
                    d="M2.2 11.4C2.6 6.2 6.2 2.8 11.8 2.2c-.5 5.4-3.7 8.9-8.8 9.2Z"
                    fill="currentColor"
                    opacity="0.24"
                  />
                  <path
                    d="M2.2 11.4C2.6 6.2 6.2 2.8 11.8 2.2c-.5 5.4-3.7 8.9-8.8 9.2Zm0 0 5.5-5.3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              <span>{course.name}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
