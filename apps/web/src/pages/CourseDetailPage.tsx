import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import type { Course, CourseOverview, NotebookSummary, Page } from '../types'
import { NoteCover } from '../features/notebook/NotebookCover'
import './CourseLibraryPage.css'

export function CourseDetailPage() {
  const { courseId = '' } = useParams()
  const navigate = useNavigate()
  const [course, setCourse] = useState<Course>()
  const [overview, setOverview] = useState<CourseOverview>()
  const [notebooks, setNotebooks] = useState<NotebookSummary[]>([])
  const [otherCounts, setOtherCounts] = useState(new Map<string, number>())
  const [available, setAvailable] = useState<Array<{ id: string; title: string; course_id?: string | null }>>([])
  const [selectedNotes, setSelectedNotes] = useState<Set<string>>(() => new Set())
  const [noteQuery, setNoteQuery] = useState('')
  const [error, setError] = useState('')
  const [materialsError, setMaterialsError] = useState('')
  const [notebooksError, setNotebooksError] = useState('')
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [failedUploads, setFailedUploads] = useState<File[]>([])
  const [collapsed, setCollapsed] = useState(false)
  const [mode, setMode] = useState<'cover' | 'list'>('cover')
  const [query, setQuery] = useState('')
  const [mobileTab, setMobileTab] = useState<'notes' | 'materials'>('notes')
  const [retryingMaterialId, setRetryingMaterialId] = useState<string>()
  const [materialActionError, setMaterialActionError] = useState('')
  const [previewMaterial, setPreviewMaterial] = useState<CourseOverview['materials'][number]>()
  const [previewPages, setPreviewPages] = useState<Page[]>([])
  const [previewLoading, setPreviewLoading] = useState(false)

  const refresh = useCallback(async () => {
    const [coursesResult, summaryResult, booksResult, unboundResult] = await Promise.allSettled([
      api.listCourses(), api.getCourseOverview(courseId), api.listNotebooks(courseId), api.listUnboundNotebooks(),
    ])
    if (coursesResult.status === 'rejected') throw coursesResult.reason
    const courses = coursesResult.value
    setCourse(courses.find((item) => item.id === courseId))
    if (summaryResult.status === 'fulfilled') { setOverview(summaryResult.value); setMaterialsError('') }
    else setMaterialsError(summaryResult.reason instanceof Error ? summaryResult.reason.message : '资料读取失败')
    if (booksResult.status === 'fulfilled') { setNotebooks(booksResult.value); setNotebooksError('') }
    else setNotebooksError(booksResult.reason instanceof Error ? booksResult.reason.message : '笔记读取失败')
    const otherResults = await Promise.allSettled(courses.filter(item => item.id !== courseId).map(item => api.listNotebooks(item.id)))
    const otherCourseBooks = otherResults.flatMap(result => result.status === 'fulfilled' ? result.value : [])
    const unbound = unboundResult.status === 'fulfilled' ? unboundResult.value : []
    const currentBooks = booksResult.status === 'fulfilled' ? booksResult.value : []
    const counts = new Map<string, number>()
    for (const book of otherCourseBooks) counts.set(book.id, (counts.get(book.id) ?? 0) + 1)
    setOtherCounts(counts)
    setAvailable([...unbound, ...otherCourseBooks].filter((note, index, all) => all.findIndex(item => item.id === note.id) === index && !currentBooks.some(book => book.id === note.id)))
  }, [courseId])

  useEffect(() => { void refresh().catch((cause) => setError(cause instanceof Error ? cause.message : '课程内容读取失败')) }, [refresh])

  async function addSelectedNotebooks() {
    if (!selectedNotes.size || busy) return
    setBusy(true); setError('')
    try {
      await api.bulkManageNotebooks([...selectedNotes], 'associate', courseId)
      setSelectedNotes(new Set())
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '批量添加笔记失败') }
    finally { setBusy(false) }
  }

  async function createNotebook() {
    try {
      const book = await api.createNotebook(courseId, '未命名笔记')
      navigate(`/courses/${courseId}/notebooks/${book.id}`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '新建笔记失败') }
  }

  async function removeNotebook(note: NotebookSummary) {
    if (busy) return
    if (!window.confirm(`从“${course?.name ?? '本课程'}”移除《${note.title}》？笔记正文和其他课程关联会保留。`)) return
    setBusy(true); setError('')
    try {
      await api.removeNotebookAssociation(note.id, courseId)
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '从本课程移除失败') }
    finally { setBusy(false) }
  }

  async function uploadMaterials(files: FileList | null) {
    if (!files?.length || uploading) return
    const selectedFiles = Array.from(files)
    setUploading(true); setError('')
    const results = await Promise.allSettled(selectedFiles.map(file => api.uploadMaterial(courseId, file, file.name)))
    const failed = results.flatMap((result, index) => result.status === 'rejected' ? [selectedFiles[index]] : [])
    setFailedUploads(failed)
    try { await refresh() } catch { setError('资料已提交，但列表刷新失败') }
    if (failed.length) setError(`${failed.length} 份资料上传失败：${failed.map(file => file.name).join('、')}`)
    setUploading(false)
  }

  async function retryFailedUploads() {
    if (uploading || !failedUploads.length) return
    const pending = [...failedUploads]
    setUploading(true); setError('')
    const results = await Promise.allSettled(pending.map(file => api.uploadMaterial(courseId, file, file.name)))
    const stillFailed = results.flatMap((result, index) => result.status === 'rejected' ? [pending[index]] : [])
    setFailedUploads(stillFailed)
    if (stillFailed.length) setError(`${stillFailed.length} 份资料重试失败`)
    try { await refresh() } catch { setError('资料已提交，但列表刷新失败') }
    setUploading(false)
  }

  async function retryMaterial(materialId: string) {
    if (retryingMaterialId) return
    setRetryingMaterialId(materialId); setMaterialActionError('')
    try { await api.retryMaterial(materialId); await refresh() }
    catch (cause) { setMaterialActionError(cause instanceof Error ? cause.message : '资料重试失败') }
    finally { setRetryingMaterialId(undefined) }
  }

  async function openMaterialPreview(material: CourseOverview['materials'][number]) {
    setPreviewMaterial(material); setPreviewPages([]); setPreviewLoading(true); setMaterialActionError('')
    try { setPreviewPages(await api.listPages(material.id)); void api.visitCourse(courseId).catch(() => undefined) }
    catch (cause) { setMaterialActionError(cause instanceof Error ? cause.message : '资料预览读取失败') }
    finally { setPreviewLoading(false) }
  }

  const needle = query.trim().toLocaleLowerCase()
  const visibleNotebooks = notebooks.filter(note => !needle || note.title.toLocaleLowerCase().includes(needle))
  const materials = overview?.materials ?? []
  const visibleMaterials = materials.filter(item => !needle || `${item.title} ${item.filename}`.toLocaleLowerCase().includes(needle))
  const visibleAvailable = useMemo(() => available.filter(note => !noteQuery.trim() || note.title.toLocaleLowerCase().includes(noteQuery.trim().toLocaleLowerCase())), [available, noteQuery])

  if (!course) return <main className="course-notes-page"><Link to="/courses">‹ 全部课程</Link><p role="status">{error || '正在读取课程…'}</p></main>
  return <main className="course-notes-page course-detail-page">
    <nav className="course-detail-breadcrumb"><Link to="/courses">课程与笔记</Link><span aria-hidden="true">/</span><span>{course.name}</span></nav>
    <header className="course-detail-heading"><div><h1>{course.name}</h1><p>{overview?.counts.notebooks ?? '—'} 篇笔记 · {overview?.counts.materials ?? '—'} 份资料</p></div>
      <div className="course-detail-actions"><button type="button" onClick={() => void createNotebook()}>＋ 新建笔记</button><label className={`course-detail-upload${uploading ? ' is-busy' : ''}`}><input type="file" multiple disabled={uploading} onChange={event => { void uploadMaterials(event.target.files); event.currentTarget.value = '' }} />{uploading ? '资料上传中…' : '上传资料'}</label></div>
    </header>
    <label className="course-detail-search"><span className="sr-only">搜索本课程的资料和笔记</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索本课程的资料和笔记…" /></label>
    {error && <p className="course-notes-error" role="alert">{error}{failedUploads.length > 0 && <button type="button" disabled={uploading} onClick={() => void retryFailedUploads()}>{uploading ? '重试中…' : '重试失败项'}</button>}</p>}
    <nav className="course-detail-mobile-tabs" aria-label="课程详情内容"><button type="button" className={mobileTab === 'notes' ? 'is-active' : ''} aria-pressed={mobileTab === 'notes'} onClick={() => setMobileTab('notes')}>课程笔记 {notebooksError ? '' : notebooks.length}</button><button type="button" className={mobileTab === 'materials' ? 'is-active' : ''} aria-pressed={mobileTab === 'materials'} onClick={() => setMobileTab('materials')}>课件与资料 {materialsError ? '' : overview?.counts.materials ?? 0}</button></nav>
    <p className="course-detail-match-counts" aria-live="polite">资料命中 {visibleMaterials.length} / {materials.length} · 笔记命中 {visibleNotebooks.length} / {notebooks.length}</p>
    <div className={`course-detail-columns${collapsed ? ' materials-collapsed' : ''} mobile-${mobileTab}`}>
      <section className="course-detail-materials" aria-label="课件与资料">
        <div className="course-detail-section-heading"><h2>课件与资料 <span>({materialsError ? '暂不可用' : overview?.counts.materials ?? 0})</span></h2><button type="button" onClick={() => setCollapsed(true)}>收起</button></div>
        {materialsError ? <div className="course-detail-empty"><p role="alert">资料读取失败：{materialsError}</p><button type="button" onClick={() => void refresh()}>重试</button></div> : <>{materialActionError && <p role="alert" className="course-notes-error">{materialActionError}</p>}{visibleMaterials.length ? <ul>{visibleMaterials.map((item) => <li key={item.id}><button className="course-detail-material-open" type="button" onClick={() => void openMaterialPreview(item)}>{item.title || item.filename}</button><small>{item.status === 'failed' ? '解析失败' : item.status === 'completed' ? '可用' : item.status === 'queued' ? '等待处理' : item.status === 'processing' ? '处理中' : item.status}</small>{item.status === 'failed' && <button type="button" disabled={Boolean(retryingMaterialId)} onClick={() => void retryMaterial(item.id)}>{retryingMaterialId === item.id ? '正在重试…' : '重试'}</button>}</li>)}</ul> : <p className="course-detail-empty">{materials.length ? `资料中没有匹配“${query}”的结果` : '此课程还没有资料'}</p>}</>}
      </section>
      <section className="course-detail-notebooks" aria-label="课程笔记">
        {collapsed && <button className="course-detail-expand" type="button" onClick={() => setCollapsed(false)}>展开资料 ({materialsError ? '暂不可用' : overview?.counts.materials ?? 0})</button>}
        <div className="course-detail-section-heading"><h2>课程笔记 <span>({notebooksError ? '暂不可用' : notebooks.length})</span></h2><div className="course-detail-actions">
          <details className="course-detail-add-notes"><summary>添加已有笔记</summary><div className="course-detail-add-panel"><input type="search" aria-label="搜索可添加笔记" placeholder="搜索笔记…" value={noteQuery} onChange={event => setNoteQuery(event.target.value)} /><div className="course-detail-add-options">{visibleAvailable.map(note => <label key={note.id}><input type="checkbox" checked={selectedNotes.has(note.id)} onChange={event => setSelectedNotes(current => { const next = new Set(current); if (event.target.checked) next.add(note.id); else next.delete(note.id); return next })} /><span>{note.title}</span><small>{note.course_id ? '其他课程' : '未分类'}</small></label>)}{!visibleAvailable.length && <p>没有可添加的笔记</p>}</div><button type="button" disabled={!selectedNotes.size || busy} onClick={() => void addSelectedNotebooks()}>{busy ? '添加中…' : `添加 ${selectedNotes.size || ''} 篇`}</button></div></details>
          <div className="course-notes-view"><button type="button" aria-pressed={mode === 'cover'} className={mode === 'cover' ? 'is-active' : ''} onClick={() => setMode('cover')}>封面</button><button type="button" aria-pressed={mode === 'list'} className={mode === 'list' ? 'is-active' : ''} onClick={() => setMode('list')}>列表</button></div>
        </div></div>
          {notebooksError ? <div className="course-detail-empty"><p role="alert">笔记读取失败：{notebooksError}</p><button type="button" onClick={() => void refresh()}>重试</button></div> : visibleNotebooks.length ? <div className={`course-notes-all-grid${mode === 'list' ? ' is-list-view' : ''}`}>{visibleNotebooks.map((note) => { const otherCount = otherCounts.get(note.id) ?? 0; return <article className="course-note-card-unbound" key={note.id}><Link className="course-note-card" to={`/courses/${courseId}/notebooks/${note.id}`}><NoteCover note={note} courseName={course.name}/><strong>{note.title}</strong></Link>{otherCount > 0 && <small className="course-detail-other-courses">另关联 {otherCount} 门</small>}<div className="course-detail-note-actions"><button type="button" disabled={busy} onClick={() => void removeNotebook(note)}>从本课程移除</button></div></article>})}</div> : <p className="course-detail-empty">{notebooks.length ? `笔记中没有匹配“${query}”的结果` : '还没有课程笔记，可添加已有笔记或新建一篇。'}</p>}
      </section>
    </div>
    {previewMaterial && <div className="course-notes-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setPreviewMaterial(undefined) }}><section className="course-notes-dialog course-material-preview" role="dialog" aria-modal="true" aria-labelledby="course-material-preview-title"><button className="course-notes-dialog-close" type="button" onClick={() => setPreviewMaterial(undefined)} aria-label="关闭">×</button><h2 id="course-material-preview-title">{previewMaterial.title || previewMaterial.filename}</h2><p>{previewMaterial.filename} · {previewMaterial.page_count ? `${previewMaterial.page_count} 页` : '页数暂不可用'} · {previewMaterial.status}</p>{previewLoading ? <p role="status">正在读取预览…</p> : previewPages.length ? <div className="course-material-preview-pages">{previewPages.map(page => <article key={page.id}><h3>{page.title || `第 ${page.page_number} 页`}</h3><p>{page.raw_text || '此页没有可预览的文本'}</p></article>)}</div> : <p className="course-detail-empty">目前无法预览正文，可在资料处理完成后重试。{materialActionError && ` ${materialActionError}`}</p>}</section></div>}
  </main>
}
