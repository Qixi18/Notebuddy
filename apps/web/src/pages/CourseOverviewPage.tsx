import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { useWorkspace } from '../components/AppLayout'
import { ProcessingStatus } from '../components/ProcessingStatus'
import { CourseKnowledgeStructure } from './CourseKnowledgeStructure'
import { api } from '../api'
import type { CourseOverview } from '../types'
import { NotebookRootMenu } from '../features/notebook/NotebookRootMenu'
import { IconPlus, IconUpload } from '../features/notebook-workspace/NotebookIcons'
import './CourseOverviewPage.css'

type CourseTab = 'overview' | 'structure'

function formatUpdatedAt(value?: string): string {
  if (!value) return ''
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function CourseOverviewPage() {
  const { courseId = '' } = useParams()
  const { course, courseContentLoading, materials, job, coursesLoading, refreshCourses } = useWorkspace()
  const [activeTab, setActiveTab] = useState<CourseTab>('overview')
  const navigate = useNavigate()
  const [overview, setOverview] = useState<CourseOverview>()
  const [rootOpen, setRootOpen] = useState(false)
  const [bookError, setBookError] = useState<string>()
  const [overviewLoading, setOverviewLoading] = useState(true)
  const [overviewReload, setOverviewReload] = useState(0)

  useEffect(() => {
    let active = true
    setOverview(undefined)
    setBookError(undefined)
    setOverviewLoading(true)
    setRootOpen(false)
    void api.getCourseOverview(courseId)
      .then((value) => { if (active) setOverview(value) })
      .catch((cause: unknown) => {
        if (active) setBookError(cause instanceof Error ? cause.message : '课程概览读取失败')
      })
      .finally(() => { if (active) setOverviewLoading(false) })
    return () => { active = false }
  }, [courseId, overviewReload])

  if (coursesLoading) return <div className="page-loading" role="status">正在读取课程…</div>
  if (!course) {
    return (
      <section className="route-state-card" role="alert">
        <span className="route-state-symbol">?</span>
        <h1>找不到这门课程</h1>
        <p>课程可能已被移除，或链接中的课程编号无效。</p>
        <Link className="primary-button link-button" to="/courses">返回全部课程</Link>
        <button className="text-button" onClick={() => void refreshCourses()}>重新读取课程</button>
      </section>
    )
  }

  const latestMaterial = materials[0]
  const materialCount = overview?.counts.materials ?? materials.length
  const readyCount = materials.filter((material) => material.status === 'completed').length
  const notebooks = overview?.notebooks ?? []
  const sectionCount = overview?.counts.sections ?? 0
  const needsAttention = overview?.counts.materials_needing_attention ?? 0

  function focusTab(tab: CourseTab) {
    setActiveTab(tab)
    document.getElementById(`course-tab-${tab}`)?.focus()
  }

  function handlePrimaryUpload() {
    if (notebooks.length === 1) {
      navigate(`/courses/${courseId}/notebooks/${notebooks[0].id}?upload=1`)
    } else {
      setRootOpen(true)
    }
  }

  return (
    <div className="course-overview course-workspace page-enter">
      <nav className="course-breadcrumb" aria-label="课程导航">
        <Link className="course-back-link" to="/courses">← 返回全部课程</Link>
        <span aria-hidden="true">/</span>
        <span>{course.name}</span>
      </nav>

      <header className="course-workspace-heading">
        {rootOpen && <NotebookRootMenu courseId={courseId} courseName={course.name} onClose={() => setRootOpen(false)} />}
        <div>
          <h1>{course.name}</h1>
          <p>{course.description || '按章节或专题管理这门课程的笔记本、原始课件与知识结构。'}</p>
        </div>
        <div className="course-workspace-actions">
          <Link className="secondary-button link-button" to={`/forest?course=${courseId}`}>在知识森林中查看</Link>
          <button className="secondary-button" type="button" disabled={overviewLoading} onClick={() => setRootOpen(true)}>
            <IconPlus /> 新建笔记本
          </button>
          <button className="primary-button" type="button" disabled={overviewLoading} onClick={handlePrimaryUpload}>
            <IconUpload /> 上传课程资料
          </button>
        </div>
      </header>

      <div className="course-stats-bar" aria-label="课程统计">
        <span><strong>{notebooks.length}</strong> 本笔记本</span>
        <span><strong>{materialCount}</strong> 份资料{readyCount > 0 ? `（${readyCount} 份已整理）` : ''}</span>
        <span><strong>{sectionCount}</strong> 个知识点小节</span>
        {needsAttention > 0 && <span className="is-warn">{needsAttention} 份资料解析需检查</span>}
      </div>

      <div className="course-tabs" role="tablist" aria-label="课程内容" onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        focusTab(event.key === 'Home' ? 'overview' : event.key === 'End' ? 'structure' : activeTab === 'overview' ? 'structure' : 'overview')
      }}>
        <button id="course-tab-overview" type="button" role="tab" tabIndex={activeTab === 'overview' ? 0 : -1} aria-selected={activeTab === 'overview'} aria-controls="course-panel-overview" className={activeTab === 'overview' ? 'course-tab-active' : ''} onClick={() => setActiveTab('overview')}>笔记本与资料</button>
        <button id="course-tab-structure" type="button" role="tab" tabIndex={activeTab === 'structure' ? 0 : -1} aria-selected={activeTab === 'structure'} aria-controls="course-panel-structure" className={activeTab === 'structure' ? 'course-tab-active' : ''} onClick={() => setActiveTab('structure')}>知识结构</button>
      </div>

      {activeTab === 'overview' ? (
        <section id="course-panel-overview" className="course-overview-panel" role="tabpanel" aria-labelledby="course-tab-overview">
          <section className="course-notebook-panel" aria-label="本课程笔记本">
            <header>
              <div>
                <h2>课程笔记本</h2>
                <small>点击任意笔记本继续阅读，或直接向对应笔记本追加课件</small>
              </div>
              <button className="secondary-button" type="button" disabled={overviewLoading} onClick={() => setRootOpen(true)}>
                新建或扩充笔记本
              </button>
            </header>

            {overviewLoading && <p className="course-loading-inline" role="status">正在读取笔记本…</p>}
            {bookError && (
              <div className="course-overview-error">
                <p role="alert">{bookError}</p>
                <button className="secondary-button" type="button" onClick={() => setOverviewReload((value) => value + 1)}>
                  重新读取课程概览
                </button>
              </div>
            )}

            {!overviewLoading && !bookError && notebooks.length === 0 && (
              <div className="course-empty-books">
                <p>这门课程还没有笔记本。先建一本笔记本并上传第一份 PDF / PPTX / DOCX 课件开始学习。</p>
                <button className="primary-button" type="button" onClick={() => setRootOpen(true)}>
                  <IconPlus /> 新建第一本笔记本
                </button>
              </div>
            )}

            {notebooks.length > 0 && (
              <div className="course-notebook-grid">
                {notebooks.map((book) => (
                  <article className="course-notebook-card" key={book.id}>
                    <Link
                      className="course-notebook-card-main"
                      to={`/courses/${courseId}/notebooks/${book.id}`}
                      aria-label={`${book.title} · 继续阅读`}
                    >
                      <strong>{book.title}</strong>
                      <small>
                        {typeof book.sections === 'number' ? `${book.sections} 个小节` : '学习笔记'}
                        {book.updated_at ? ` · 更新于 ${formatUpdatedAt(book.updated_at)}` : ''}
                      </small>
                    </Link>
                    <button
                      type="button"
                      className="course-notebook-card-upload"
                      onClick={() => navigate(`/courses/${courseId}/notebooks/${book.id}?upload=1`)}
                      title={`向「${book.title}」上传课件并生成笔记`}
                    >
                      <IconUpload width={13} height={13} /> 追加资料
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>

          {courseContentLoading ? (
            <p className="course-loading-inline" role="status">正在读取课程资料…</p>
          ) : materials.length > 0 ? (
            <section className="course-materials-panel" aria-label="本课程资料列表">
              <header>
                <h2>已上传资料</h2>
                <small>{materials.length} 份原始资料</small>
              </header>
              <ul className="course-materials-list">
                {materials.map((material) => {
                  const targetBookId = material.notebook_id || notebooks[0]?.id
                  const href = targetBookId
                    ? `/courses/${courseId}/notebooks/${targetBookId}${material.asset_id ? `?asset=${encodeURIComponent(material.asset_id)}` : ''}`
                    : '#'
                  return (
                    <li key={material.id} className="course-material-item">
                      <Link className="course-material-link" to={href}>
                        <strong>{material.original_filename}</strong>
                        <small>{material.lecture_title}</small>
                      </Link>
                      <ProcessingStatus job={job?.material_id === material.id ? job : undefined} material={material} />
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : latestMaterial ? null : (
            <p className="course-first-upload-hint">提示：上传一份 PDF、PPTX、DOCX 或图片课件后，NoteBuddy 会自动整理成可溯源的学习笔记。</p>
          )}
        </section>
      ) : (
        <section id="course-panel-structure" className="course-structure-panel" role="tabpanel" aria-labelledby="course-tab-structure">
          <CourseKnowledgeStructure />
        </section>
      )}
    </div>
  )
}
