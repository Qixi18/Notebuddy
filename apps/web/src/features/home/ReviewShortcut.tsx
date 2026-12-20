import { Link } from 'react-router-dom'
export function ReviewShortcut({ courseId }: { courseId?: string }) {
  return <section className="workspace-review"><p className="workspace-eyebrow">学习复习</p><h2>错题与复习</h2><p>查看课程中的错题和复习资料。</p>
    {courseId ? <button onClick={() => window.dispatchEvent(new CustomEvent('notebuddy:open-review', { detail: courseId }))}>查看复习 →</button> : <Link to="/courses">前往课程库 →</Link>}
  </section>
}
