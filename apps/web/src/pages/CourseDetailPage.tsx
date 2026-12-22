import { ResourcePicker } from './ResourcePicker'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { existingSource } from '../features/resource-library/fileIdentity'
import './CourseResources.css'
import { api } from '../api'
import type { Course, CourseOverview, NotebookSummary, Page } from '../types'
import { NoteCover, NotebookCoverDialog } from '../features/notebook/NotebookCover'
import './CourseLibraryPage.css'

type CandidateNote = {
  id: string
  title: string
  courseIds: string[]
  inCurrentCourse: boolean
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function CourseDetailPage() {
  const { courseId = '' } = useParams()
  const navigate = useNavigate()
  const [course, setCourse] = useState<Course>()
  const [allCourses, setAllCourses] = useState<Course[]>([])
  const [overview, setOverview] = useState<CourseOverview>()
  const [notebooks, setNotebooks] = useState<NotebookSummary[]>([])
  const [otherCounts, setOtherCounts] = useState(new Map<string, number>())
  const [candidates, setCandidates] = useState<CandidateNote[]>([])
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [selectedToAdd, setSelectedToAdd] = useState<Set<string>>(() => new Set())
  const [noteQuery, setNoteQuery] = useState('')
  const [addCourseFilter, setAddCourseFilter] = useState('')
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [newNoteTitle, setNewNoteTitle] = useState('')
  const [newNoteCourseIds, setNewNoteCourseIds] = useState<string[]>([])
  const [creatingNote, setCreatingNote] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedBulkIds, setSelectedBulkIds] = useState<Set<string>>(() => new Set())
  const [coverNote, setCoverNote] = useState<NotebookSummary>()
  const [tagDialogNote, setTagDialogNote] = useState<NotebookSummary>()
  const [tagDialogCourseIds, setTagDialogCourseIds] = useState<string[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ text: string; showRecycle?: boolean }>()
  const [materialsError, setMaterialsError] = useState('')
  const [notebooksError, setNotebooksError] = useState('')
  const [busy, setBusy] = useState(false)
  const [expandedResources, setExpandedResources] = useState<string[]>([])
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof api.listCourseResources>>>()
  const [folder, setFolder] = useState('')
  const [tag, setTag] = useState('')
  const [local, setLocal] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [target, setTarget] = useState('')
  const [hits, setHits] = useState<Awaited<ReturnType<typeof api.searchCourseContent>>>()
  const [uploading, setUploading] = useState(false)
  const [failedUploads, setFailedUploads] = useState<File[]>([])
  const [collapsed, setCollapsed] = useState(() => {
    try { return sessionStorage.getItem(`nb:course-materials-collapsed:${courseId}`) === '1' } catch { return false }
  })
  const [mode, setMode] = useState<'cover' | 'list'>('cover')
  const [query, setQuery] = useState('')
  const [mobileTab, setMobileTab] = useState<'notes' | 'materials'>('notes')
  const [materialActionError, setMaterialActionError] = useState('')
  const [previewMaterial, setPreviewMaterial] = useState<CourseOverview['materials'][number]>()
  const [previewPages, setPreviewPages] = useState<Page[]>([])
  const [previewLoading, setPreviewLoading] = useState(false)
  const [linkPickerOpen, setLinkPickerOpen] = useState(false)
  const [linkScope, setLinkScope] = useState<'course' | 'all'>('course')
  const [linkTargetId, setLinkTargetId] = useState('')
  const [linkingMaterial, setLinkingMaterial] = useState(false)

  useEffect(() => {
    try { sessionStorage.setItem(`nb:course-materials-collapsed:${courseId}`, collapsed ? '1' : '0') } catch { /* ignore */ }
  }, [collapsed, courseId])

  const courseNameMap = useMemo(
    () => new Map(allCourses.map((item) => [item.id, item.name])),
    [allCourses],
  )

  const refresh = useCallback(async () => {
    const [coursesResult, summaryResult, booksResult, unboundResult] = await Promise.allSettled([
      api.listCourses(), api.getCourseOverview(courseId), api.listNotebooks(courseId), api.listUnboundNotebooks(),
    ])
    if (coursesResult.status === 'rejected') throw coursesResult.reason
    const courses = coursesResult.value
    setAllCourses(courses)
    setCourse(courses.find((item) => item.id === courseId))
    if (summaryResult.status === 'fulfilled') {
      setOverview(summaryResult.value)
      setMaterialsError('')
      setPreviewMaterial((prev) => prev ? summaryResult.value.materials.find((m) => m.id === prev.id) ?? prev : undefined)
    } else {
      setMaterialsError(summaryResult.reason instanceof Error ? summaryResult.reason.message : '资料读取失败')
    }
    if (booksResult.status === 'fulfilled') { setNotebooks(booksResult.value); setNotebooksError('') }
    else setNotebooksError(booksResult.reason instanceof Error ? booksResult.reason.message : '笔记读取失败')

    const otherResults = await Promise.allSettled(
      courses.filter((item) => item.id !== courseId).map(async (item) => ({
        courseId: item.id,
        books: await api.listNotebooks(item.id),
      })),
    )
    const unbound = unboundResult.status === 'fulfilled' ? unboundResult.value : []
    const currentBooks = booksResult.status === 'fulfilled' ? booksResult.value : []
    const currentIds = new Set(currentBooks.map((b) => b.id))
    const noteMap = new Map<string, CandidateNote>()
    const counts = new Map<string, number>()

    const register = (id: string, title: string, cid: string | null) => {
      const existing = noteMap.get(id)
      if (existing) {
        if (cid && !existing.courseIds.includes(cid)) existing.courseIds.push(cid)
      } else {
        noteMap.set(id, { id, title, courseIds: cid ? [cid] : [], inCurrentCourse: currentIds.has(id) })
      }
    }
    for (const book of currentBooks) register(book.id, book.title, courseId)
    for (const res of otherResults) {
      if (res.status !== 'fulfilled') continue
      for (const book of res.value.books) {
        counts.set(book.id, (counts.get(book.id) ?? 0) + 1)
        register(book.id, book.title, res.value.courseId)
      }
    }
    for (const book of unbound) register(book.id, book.title, null)
    setOtherCounts(counts)
    setCandidates([...noteMap.values()])
  }, [courseId])

  useEffect(() => { void refresh().catch((cause) => setError(cause instanceof Error ? cause.message : '课程内容读取失败')) }, [refresh])

  async function addSelectedNotebooks() {
    if (!selectedToAdd.size || busy) return
    setBusy(true); setError(''); setNotice(undefined)
    try {
      const result = await api.bulkManageNotebooks([...selectedToAdd], 'associate', courseId)
      setSelectedToAdd(new Set())
      setAddModalOpen(false)
      setNotice({ text: `已将 ${result.affected} 篇已有笔记添加到「${course?.name ?? '本课程'}」，原课程与资料引用已保留。` })
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '批量添加笔记失败') }
    finally { setBusy(false) }
  }

  function openCreateNoteModal() {
    setNewNoteTitle('')
    setNewNoteCourseIds([courseId])
    setCreateModalOpen(true)
  }

  async function submitCreateNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!newNoteTitle.trim() || creatingNote) return
    setCreatingNote(true); setError('')
    try {
      const created = await api.createUnboundNotebook(newNoteTitle.trim(), newNoteCourseIds)
      setCreateModalOpen(false)
      if (newNoteCourseIds.includes(courseId)) {
        navigate(`/courses/${courseId}/notebooks/${created.id}`)
      } else {
        navigate(`/notebooks/${created.id}`)
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : '新建笔记失败') }
    finally { setCreatingNote(false) }
  }

  async function removeNotebook(note: NotebookSummary) {
    if (busy) return
    const otherCount = otherCounts.get(note.id) ?? 0
    const hint = otherCount > 0
      ? `仍可在其余 ${otherCount} 门课程和「全部笔记」找到。正文和来源不变。`
      : '移出后将进入「未分类」，仍可在「全部笔记」找到。正文和来源不变。'
    if (!window.confirm(`从「${course?.name ?? '本课程'}」移除《${note.title}》？\n${hint}`)) return
    setBusy(true); setError(''); setNotice(undefined)
    try {
      await api.removeNotebookAssociation(note.id, courseId)
      setNotice({ text: `已从本课程移除《${note.title}》。` })
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '从本课程移除失败') }
    finally { setBusy(false) }
  }

  async function deleteSingleNotebook(note: NotebookSummary) {
    if (busy) return
    const otherCount = otherCounts.get(note.id) ?? 0
    const hint = otherCount > 0
      ? `该笔记将从本课程及另外 ${otherCount} 门课程同时消失。共享资料仍可供其他笔记使用。`
      : '移至回收站后可在回收站恢复。'
    if (!window.confirm(`将《${note.title}》移至回收站？\n${hint}`)) return
    setBusy(true); setError(''); setNotice(undefined)
    try {
      await api.deleteNotebook(courseId, note.id)
      setNotice({ text: `已将《${note.title}》移至回收站。`, showRecycle: true })
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '移至回收站失败') }
    finally { setBusy(false) }
  }

  async function runDetailBulk(action: 'remove' | 'delete') {
    if (!selectedBulkIds.size || busy) return
    if (action === 'remove') {
      const becomingUnbound = [...selectedBulkIds].filter((id) => (otherCounts.get(id) ?? 0) === 0).length
      if (!window.confirm(`从「${course?.name ?? '本课程'}」移除选中的 ${selectedBulkIds.size} 篇笔记？其中 ${becomingUnbound} 篇将进入未分类。`)) return
    } else if (!window.confirm(`将选中的 ${selectedBulkIds.size} 篇笔记移至回收站？它们将从所有关联课程中同时消失。`)) {
      return
    }
    setBusy(true); setError(''); setNotice(undefined)
    try {
      const result = await api.bulkManageNotebooks(
        [...selectedBulkIds],
        action,
        action === 'remove' ? courseId : null,
      )
      setSelectedBulkIds(new Set())
      setSelectionMode(false)
      setNotice(action === 'remove'
        ? { text: `已从本课程移除 ${result.affected} 篇笔记。` }
        : { text: `已将 ${result.affected} 篇笔记移至回收站。`, showRecycle: true })
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '批量操作失败') }
    finally { setBusy(false) }
  }

  function openTagDialog(note: NotebookSummary) {
    const candidate = candidates.find((c) => c.id === note.id)
    setTagDialogNote(note)
    setTagDialogCourseIds(candidate?.courseIds ?? note.course_ids ?? [courseId])
  }

  async function saveNoteTags(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!tagDialogNote || busy) return
    setBusy(true); setError('')
    try {
      await api.setNotebookAssociations(tagDialogNote.id, tagDialogCourseIds)
      const leftCourse = !tagDialogCourseIds.includes(courseId)
      setNotice({ text: leftCourse ? `已更新《${tagDialogNote.title}》的课程标签，该笔记已移出本课程，可在全部笔记查看。` : `已更新《${tagDialogNote.title}》的课程标签。` })
      setTagDialogNote(undefined)
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '更新课程标签失败') }
    finally { setBusy(false) }
  }

  useEffect(() => {
    let current = true
    if (api.listCourseResources) void api.listCourseResources(courseId).then(r => {
      if (!current) return
      setLibrary(r)
      setSelected(ids => ids.filter(id => r.items.some(m => m.asset_id === id)))
    }).catch(e => { if (current) setMaterialActionError(e.message) })
    const timer = overview?.materials.some(m => ['pending', 'processing'].includes(m.status))
      ? setTimeout(() => void refresh().catch(e => setMaterialActionError(e.message)), 2600) : undefined
    return () => { current = false; clearTimeout(timer) }
  }, [courseId, overview, refresh])

  useEffect(() => {
    setHits(undefined)
    if (!query.trim() || !api.searchCourseContent) return
    let current = true
    const timer = setTimeout(() => void api.searchCourseContent(courseId, query.trim()).then(r => {
      if (current) setHits(r)
    }).catch(e => { if (current) setMaterialActionError(e.message) }), 350)
    return () => { current = false; clearTimeout(timer) }
  }, [query, courseId])

  async function change(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true); setMaterialActionError('')
    try { await action(); await refresh() }
    catch (e) { setMaterialActionError(e instanceof Error ? e.message : '资料操作失败') }
    finally { setBusy(false) }
  }

  async function uploadOne(file: File, parent?: string) {
    const prior = await existingSource(file)
    if (prior) {
      if (parent) throw new Error('已有相同原件，请选择内容不同的新版')
      await api.linkAssetToCourse(courseId, prior.id, { folder_id: folder || undefined })
      setNotice({ text: '已复用资料库中的原件：' + file.name })
      return
    }
    const result = await api.uploadMaterial(courseId, file, file.name, undefined, '', false, crypto.randomUUID(), undefined, local)
    const id = result.material.asset_id ?? result.material.id
    if (parent) await api.registerVersion(courseId, parent, id)
    if (folder) await api.updateCourseResourceMeta(courseId, id, { folder_id: folder })
  }

  async function associate() {
    const name = target ? '' : window.prompt('新笔记名称', course?.name + ' · 综合笔记')?.trim()
    if (!target && !name) return
    const id = target || (await api.createUnboundNotebook(name!, [courseId])).id
    setTarget(id)
    await api.linkAssetsToNotebookBatch(id, selected)
    navigate(`/courses/${courseId}/notebooks/${id}?synth=1`, {state:{ sourceIds: selected }})
  }

  async function uploadMaterials(files: FileList | null) {
    if (!files?.length || uploading) return
    const selectedFiles = Array.from(files)
    setUploading(true); setError('')
    const results = await Promise.allSettled(selectedFiles.map(file => uploadOne(file)))
    const failed = results.flatMap((result, index) => result.status === 'rejected' ? [selectedFiles[index]] : [])
    setFailedUploads(failed)
    try { await refresh() } catch { setError('资料已提交，但列表刷新失败') }
    if (failed.length) setError(`${failed.length} 份资料上传失败：${failed.map((file) => file.name).join('、')}`)
    setUploading(false)
  }

  async function retryFailedUploads() {
    if (uploading || !failedUploads.length) return
    const pending = [...failedUploads]
    setUploading(true); setError('')
    const results = await Promise.allSettled(pending.map(file => uploadOne(file)))
    const stillFailed = results.flatMap((result, index) => result.status === 'rejected' ? [pending[index]] : [])
    setFailedUploads(stillFailed)
    if (stillFailed.length) setError(`${stillFailed.length} 份资料重试失败`)
    try { await refresh() } catch { setError('资料已提交，但列表刷新失败') }
    setUploading(false)
  }

  async function manageMaterials(items: CourseOverview['materials'], action: 'retry' | 'local' | 'remove') {
    if (busy || !items.length) return
    const removing = action === 'remove'
    const label = items.length === 1 ? '《' + items[0].filename + '》' : items.length + ' 份资料'
    if (removing && !window.confirm(`从本课程移除${label}？保留原文件和已有笔记引用。`)) return
    if (action === 'local' && !window.confirm(`改用本地文本解析重试${label}？扫描件可能无法提取文字。后续重试将沿用本地解析，正文生成仍使用原有配置。`)) return
    setBusy(true)
    setMaterialActionError('')
    setNotice(undefined)
    const errors: string[] = []
    const done = new Set<string>()
    try {
      for (const item of items) {
        try {
          if (removing) await api.removeMaterialFromCourse(courseId, item.id, false)
          else await api.retryMaterial(item.id, action === 'local')
          done.add(item.asset_id ?? item.id)
          if (removing && previewMaterial?.id === item.id) setPreviewMaterial(undefined)
        } catch (cause) {
          errors.push(item.filename + '：' + (cause instanceof Error ? cause.message : '操作失败'))
        }
      }
      if (done.size) {
        if (removing) setSelected(ids => ids.filter(id => !done.has(id)))
        setNotice({ text: removing ? `已从课程移除 ${done.size} 份资料。` : `${done.size} 份资料已提交重试。` })
        await refresh()
      }
    } catch {
      errors.push('操作已提交，列表刷新失败，请刷新页面。')
    } finally {
      setMaterialActionError(errors.join('；'))
      setBusy(false)
    }
  }

  async function openMaterialPreview(material: CourseOverview['materials'][number]) {
    setPreviewMaterial(material); setPreviewPages([]); setPreviewLoading(true)
    setMaterialActionError(''); setLinkPickerOpen(false); setLinkTargetId('')
    try { setPreviewPages(await api.listPages(material.id)); void api.visitCourse(courseId).catch(() => undefined) }
    catch (cause) { setMaterialActionError(cause instanceof Error ? cause.message : '资料预览读取失败') }
    finally { setPreviewLoading(false) }
  }

  async function confirmLinkMaterialToNote() {
    if (!previewMaterial || !linkTargetId || linkingMaterial) return
    setLinkingMaterial(true); setMaterialActionError('')
    try {
      await api.linkMaterialToNotebook(linkTargetId, previewMaterial.id)
      setLinkPickerOpen(false)
      setLinkTargetId('')
      setNotice({ text: '已将该资料关联到所选笔记来源（未改变笔记课程标签）。' })
      await refresh()
    } catch (cause) { setMaterialActionError(cause instanceof Error ? cause.message : '关联笔记失败') }
    finally { setLinkingMaterial(false) }
  }

  async function createNoteFromMaterial(material: CourseOverview['materials'][number]) {
    if (busy) return
    const defaultTitle = (material.title || material.filename).replace(/\.[^.]+$/, '')
    setBusy(true); setMaterialActionError('')
    try {
      const created = await api.createUnboundNotebook(defaultTitle, [courseId])
      await api.linkMaterialToNotebook(created.id, material.id)
      setPreviewMaterial(undefined)
      navigate(`/courses/${courseId}/notebooks/${created.id}?synth=1`, {
        state: { sourceIds: [material.asset_id ?? material.id] },
      })
    } catch (cause) { setMaterialActionError(cause instanceof Error ? cause.message : '使用此资料新建笔记失败') }
    finally { setBusy(false) }
  }

  const needle = query.trim().toLocaleLowerCase()
  const visibleNotebooks = notebooks.filter((note) => !needle || hits?.notebook_hits.some(h => h.notebook_id === note.id) || note.title.toLocaleLowerCase().includes(needle))
  const materials = overview?.materials ?? []
  const info = new Map(library?.items.map(i => [i.id, i]))
  const chosen = materials.filter(item => selected.includes(item.asset_id ?? item.id))
  const failed = chosen.filter(item => item.status === 'failed')
  const failedPdfs = failed.filter(item => /\.pdf$/i.test(item.filename))
  const canGenerate = (item: CourseOverview['materials'][number]) =>
    item.status === 'completed' && item.generation_allowed !== false
  const ready = chosen.length === selected.length && chosen.every(canGenerate)
  const visibleMaterials = materials.filter(item => {
    const meta = info.get(item.id)
    return (!folder || meta?.folder_id === folder) && (!tag || meta?.tags.some(t => t.id === tag))
      && (!needle || [item.title,item.filename,meta?.title].join(' ').toLocaleLowerCase().includes(needle)
        || hits?.material_hits.some(h => h.material_id === item.id))
  })
  const visibleCandidates = useMemo(() => {
    const q = noteQuery.trim().toLocaleLowerCase()
    return candidates.filter((note) => {
      if (q && !note.title.toLocaleLowerCase().includes(q)) return false
      if (addCourseFilter === '__unbound__') return note.courseIds.length === 0
      if (addCourseFilter) return note.courseIds.includes(addCourseFilter)
      return true
    })
  }, [addCourseFilter, candidates, noteQuery])

  const linkableNotes = useMemo(() => {
    const pool = linkScope === 'course'
      ? candidates.filter((c) => c.inCurrentCourse)
      : candidates
    const linkedSet = new Set((previewMaterial?.linked_notebooks ?? []).map((n) => n.id))
    return pool.filter((item) => !linkedSet.has(item.id))
  }, [candidates, linkScope, previewMaterial?.linked_notebooks])

  if (!course) return <section className="course-notes-page" aria-label="课程详情"><Link to="/courses">‹ 全部课程</Link><p role="status">{error || '正在读取课程…'}</p></section>
  return <section className="course-notes-page course-detail-page" aria-label="课程详情">
    <nav className="course-detail-breadcrumb"><Link to="/courses">课程与笔记</Link><span aria-hidden="true">/</span><span>{course.name}</span></nav>
    <header className="course-detail-heading"><div><h1>{course.name}</h1><p>{overview?.counts.notebooks ?? notebooks.length} 篇笔记 · {overview?.counts.materials ?? '—'} 份资料</p></div>
      <div className="course-detail-actions">
        <button type="button" onClick={openCreateNoteModal}>＋ 新建笔记</button>
        <label className={`course-detail-upload${uploading ? ' is-busy' : ''}`}>
          <input type="file" multiple disabled={uploading} onChange={(event) => { void uploadMaterials(event.target.files); event.currentTarget.value = '' }} />
          {uploading ? '资料上传中…' : '上传资料'}
        </label>
      </div>
    </header>
    <label className="course-detail-search"><span className="sr-only">搜索本课程的资料和笔记</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索本课程的资料和笔记…" /></label>
    {error && <p className="course-notes-error" role="alert">{error}{failedUploads.length > 0 && <button type="button" disabled={uploading} onClick={() => void retryFailedUploads()}>{uploading ? '重试中…' : '重试失败项'}</button>}</p>}
    {notice && <div className="course-notes-notice"><span role="status">{notice.text}</span>{notice.showRecycle && <Link to="/recycle">前往回收站</Link>}</div>}
    <nav className="course-detail-mobile-tabs" aria-label="课程详情内容">
      <button type="button" className={mobileTab === 'notes' ? 'is-active' : ''} aria-pressed={mobileTab === 'notes'} onClick={() => setMobileTab('notes')}>课程笔记 {notebooksError ? '' : notebooks.length}</button>
      <button type="button" className={mobileTab === 'materials' ? 'is-active' : ''} aria-pressed={mobileTab === 'materials'} onClick={() => setMobileTab('materials')}>课件与资料 {materialsError ? '' : overview?.counts.materials ?? 0}</button>
    </nav>
    <p className="course-detail-match-counts" aria-live="polite">资料命中 {visibleMaterials.length} / {materials.length} · 笔记命中 {visibleNotebooks.length} / {notebooks.length}</p>
    <div className={`course-detail-columns${collapsed ? ' materials-collapsed' : ''} mobile-${mobileTab}`}>
      <section className="course-detail-materials" aria-label="课件与资料">
        <div className="course-detail-section-heading"><h2>课件与资料 <span>({materialsError ? '暂不可用' : overview?.counts.materials ?? 0})</span></h2><button type="button" onClick={() => setCollapsed(true)}>收起</button></div>
        <div className="nb-res-tools">
          <label className="nb-res-switch">本地解析课件
            <input type="checkbox" role="switch" checked={local} onChange={e => setLocal(e.target.checked)} />
          </label>
          <small>Markdown、TXT 自动本地解析。相同原件复用已有解析结果。</small>
          <div className="nb-res-filters">
            <ResourcePicker label="文件夹" placeholder="全部文件夹" options={library?.folders}
              value={folder} onChange={setFolder} create={{ label: '新建文件夹', run: () => {
                const name = prompt('文件夹名称')?.trim()
                if (name) void change(() => api.createResourceFolder(courseId, name))
              } }} />
            <ResourcePicker label="筛选标签" placeholder="全部标签" options={library?.tags}
              value={tag} onChange={setTag} create={{ label: '新建标签', run: () => {
                const name = prompt('标签名称')?.trim()
                if (name) void change(() => api.createResourceTag(courseId, name))
              } }} />
          </div>
          {folder && <button onClick={()=>void change(async()=>{await api.deleteResourceFolder(courseId,folder);setFolder('')})}>解散文件夹</button>}
          {selected.length>0 && <div>
            <ResourcePicker label="目标笔记" placeholder="新建笔记" value={target} onChange={setTarget}
              options={notebooks.map(n => ({ id: n.id, name: n.title }))} />
            <button disabled={busy || !ready} onClick={()=>void change(associate)}>关联并综合整理（{selected.length}）</button>
            {failed.length > 0 && <button disabled={busy} onClick={() => void manageMaterials(failed, 'retry')}>重试失败项（{failed.length}）</button>}
            {failedPdfs.length > 0 && <button disabled={busy} onClick={() => void manageMaterials(failedPdfs, 'local')}>本地重试 PDF（{failedPdfs.length}）</button>}
            <button disabled={busy} onClick={() => void manageMaterials(chosen, 'remove')}>从课程移除（{chosen.length}）</button>
            <button disabled={busy} onClick={()=>setSelected([])}>取消选择</button>
            {!ready && <small>请等待解析完成，或取消勾选未通过解析的资料，再综合整理。</small>}
          </div>}
        </div>
        {materialsError ? <div className="course-detail-empty"><p role="alert">资料读取失败：{materialsError}</p><button type="button" onClick={() => void refresh()}>重试</button></div> : <>
          {materialActionError && <p role="alert" className="course-notes-error">{materialActionError}</p>}
          {visibleMaterials.length ? <ul>{visibleMaterials.map((item) => <li key={item.id}>
            {info.has(item.id) && (() => {
              const m=info.get(item.id)!
              const expanded = expandedResources.includes(item.id)
              return <>
                <label className="nb-res-check">
                  <input type="checkbox" aria-label={'选择 '+m.title} checked={selected.includes(m.asset_id)} onChange={e=>setSelected(e.target.checked?[...selected,m.asset_id]:selected.filter(id=>id!==m.asset_id))}/>
                </label>
                <div className="nb-res-row">
                  <button type="button" aria-expanded={expanded} onClick={() => setExpandedResources(ids =>
                    ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id]
                  )}>管理</button>
                </div>
                {(m.version_count > 1 || m.tags.length > 0) && <small className="nb-res-meta">{m.version_count>1 ? '版本 '+m.version_number+' · ':''}{m.tags.map(t=>t.name).join(' · ')}</small>}
                {expanded && <div className="nb-res-panel" role="group" aria-label={m.title + ' 管理'}>
                  <div className="nb-res-actions">
                    <button onClick={()=>{const name=prompt('资料名称',m.title)?.trim();if(name)void change(()=>api.updateCourseResourceMeta(courseId,m.asset_id,{display_name:name}))}}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 10 11 2l3 3-8 8-4 1zM9 4l3 3"/></svg>重命名</button>
                    <label className="nb-res-upload"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 10V2m-4 4 4-4 4 4M2 10v4h12v-4"/></svg>上传新版<input type="file" onChange={e=>{const f=e.target.files?.[0];if(f)void change(()=>uploadOne(f,m.asset_id));e.target.value=''}}/></label>
                  </div>
                  <small>上传新版后保留原有引用。</small>
                  <button type="button" className="nb-res-remove" disabled={busy} onClick={() => void manageMaterials([item], 'remove')}>从课程移除</button>
                  <div className="nb-res-folder">文件夹
                    <ResourcePicker label="移动到文件夹" placeholder="未分类" options={library?.folders}
                      value={m.folder_id ?? ''} onChange={id => void change(() => api.updateCourseResourceMeta(
                        courseId, m.asset_id, { folder_id: id || undefined, clear_folder: !id }
                      ))} />
                  </div>
                  {!!library?.tags.length && <div className="nb-res-tags">
                    {library?.tags.map(t=><label key={t.id}><input type="checkbox" checked={m.tags.some(v=>v.id===t.id)} onChange={e=>void change(()=>api.setAssetTags(courseId,m.asset_id,e.target.checked?[...m.tags.map(v=>v.id),t.id]:m.tags.filter(v=>v.id!==t.id).map(v=>v.id)))}/>{t.name}</label>)}
                  </div>}
                  {library?.items.filter(v=>v.family===m.family && v.id!==m.id).map(v=><a key={v.id} href={v.download_url} download={v.filename}>版本 {v.version_number} · {v.filename}</a>)}
                </div>}
              </>
            })()}
            <button className="course-detail-material-open" type="button" onClick={() => void openMaterialPreview(item)}>{info.get(item.id)?.title || item.title || item.filename}</button>
            <small>
              {formatBytes(item.size_bytes) ? `${formatBytes(item.size_bytes)} · ` : ''}
              {item.status === 'failed' ? '解析失败' : item.status === 'completed' ? (canGenerate(item) ? '可用' : '暂不能生成正文') : ['queued', 'pending'].includes(item.status) ? '等待处理' : item.status === 'processing' ? '处理中' : item.status}
            </small>
            {item.status === 'failed' && <button type="button" disabled={busy} onClick={() => void manageMaterials([item], 'retry')}>重试</button>}
            {(item.status === 'failed' || (item.status === 'completed' && !canGenerate(item))) &&
              <div className="nb-res-problem">
                {item.quality_reason || '未取得可用于生成正文的内容，请检查文件是否有可复制的文字。'}
                {item.status === 'failed' && /\.pdf$/i.test(item.filename) &&
                  <button type="button" disabled={busy} onClick={() => void manageMaterials([item], 'local')}>改用本地解析</button>}
              </div>}
          </li>)}</ul> : <p className="course-detail-empty">{materials.length ? `资料中没有匹配“${query}”的结果` : '此课程还没有资料'}</p>}
        </>}
      </section>
      <section className="course-detail-notebooks" aria-label="课程笔记">
        {collapsed && <button className="course-detail-expand" type="button" onClick={() => setCollapsed(false)}>展开资料 ({materialsError ? '暂不可用' : overview?.counts.materials ?? 0})</button>}
        <div className="course-detail-section-heading">
          <h2>课程笔记 <span>({notebooksError ? '暂不可用' : notebooks.length})</span></h2>
          <div className="course-detail-actions">
            <button type="button" onClick={() => { setNoteQuery(''); setAddCourseFilter(''); setSelectedToAdd(new Set()); setAddModalOpen(true) }}>添加已有笔记</button>
            <button type="button" aria-pressed={selectionMode} className={selectionMode ? 'is-active' : ''} onClick={() => { setSelectionMode((v) => !v); setSelectedBulkIds(new Set()) }}>{selectionMode ? '取消管理' : '批量管理'}</button>
            <div className="course-notes-view">
              <button type="button" aria-pressed={mode === 'cover'} className={mode === 'cover' ? 'is-active' : ''} onClick={() => setMode('cover')}>封面</button>
              <button type="button" aria-pressed={mode === 'list'} className={mode === 'list' ? 'is-active' : ''} onClick={() => setMode('list')}>列表</button>
            </div>
          </div>
        </div>
        {selectionMode && <div className="course-bulk-toolbar" role="region" aria-label="批量管理课程笔记">
          <span className="course-bulk-count">已选 <strong>{selectedBulkIds.size}</strong> 篇</span>
          <button type="button" className="course-bulk-select-all" onClick={() => setSelectedBulkIds(new Set(visibleNotebooks.map((n) => n.id)))}>全选当前结果</button>
          <button type="button" className="course-bulk-move" disabled={!selectedBulkIds.size || busy} onClick={() => void runDetailBulk('remove')}>从本课程移除</button>
          <button type="button" className="course-bulk-delete" disabled={!selectedBulkIds.size || busy} onClick={() => void runDetailBulk('delete')}>移至回收站</button>
        </div>}
        {notebooksError ? <div className="course-detail-empty"><p role="alert">笔记读取失败：{notebooksError}</p><button type="button" onClick={() => void refresh()}>重试</button></div> : visibleNotebooks.length ? (
          <div className={`course-notes-all-grid${mode === 'list' ? ' is-list-view' : ''}`}>
            {visibleNotebooks.map((note) => {
              const otherCount = otherCounts.get(note.id) ?? 0
              const isSelected = selectedBulkIds.has(note.id)
              return <article className={`course-note-card-unbound${isSelected ? ' is-selected' : ''}`} key={note.id}>
                {selectionMode && <button type="button" role="checkbox" aria-checked={isSelected} aria-label={`选择笔记：${note.title}`} className="course-note-select" onClick={() => setSelectedBulkIds((cur) => { const next = new Set(cur); if (next.has(note.id)) next.delete(note.id); else next.add(note.id); return next })}><span /></button>}
                <Link className="course-note-card" to={`/courses/${courseId}/notebooks/${note.id}`} onClick={(event) => {
                  if (selectionMode) {
                    event.preventDefault()
                    setSelectedBulkIds((cur) => { const next = new Set(cur); if (next.has(note.id)) next.delete(note.id); else next.add(note.id); return next })
                  }
                }}><NoteCover note={note} /><strong title={note.title}>{note.title}</strong></Link>
                {otherCount > 0 && <small className="course-detail-other-courses">另关联 {otherCount} 门</small>}
                {!selectionMode && <div className="course-detail-note-actions">
                  <button type="button" disabled={busy} onClick={() => setCoverNote(note)}>设置封面</button>
                  <button type="button" disabled={busy} onClick={() => openTagDialog(note)}>管理标签</button>
                  <button type="button" disabled={busy} onClick={() => void removeNotebook(note)}>从本课程移除</button>
                  <button type="button" disabled={busy} onClick={() => void deleteSingleNotebook(note)}>移至回收站</button>
                </div>}
              </article>
            })}
          </div>
        ) : <p className="course-detail-empty">{notebooks.length ? `笔记中没有匹配“${query}”的结果` : '还没有课程笔记，可添加已有笔记或新建一篇。'}</p>}
      </section>
    </div>

    {coverNote && createPortal(
      <NotebookCoverDialog note={coverNote} onClose={() => setCoverNote(undefined)} onSave={url => {
        setNotebooks(current => current.map(note => note.id === coverNote.id ? { ...note, cover_url: url } : note))
        setCoverNote(undefined)
      }} />, document.body
    )}

    {addModalOpen && createPortal(
      <div className="course-notes-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setAddModalOpen(false) }}>
        <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-add-existing-title">
          <button className="course-notes-dialog-close" type="button" onClick={() => setAddModalOpen(false)} disabled={busy} aria-label="关闭">×</button>
          <h2 id="course-add-existing-title">添加笔记到「{course.name}」</h2>
          <div className="course-detail-add-filters">
            <input type="search" aria-label="搜索可添加笔记" placeholder="搜索笔记…" value={noteQuery} onChange={(event) => setNoteQuery(event.target.value)} />
            <select aria-label="按课程筛选已有笔记" value={addCourseFilter} onChange={(event) => setAddCourseFilter(event.target.value)}>
              <option value="">全部课程</option>
              <option value="__unbound__">未分类</option>
              {allCourses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="course-detail-add-options">
            {visibleCandidates.map((note) => {
              const labelNames = note.courseIds.map((id) => courseNameMap.get(id)).filter(Boolean).join(' · ')
              return <label key={note.id} className={note.inCurrentCourse ? 'is-disabled' : ''}>
                <input
                  type="checkbox"
                  disabled={note.inCurrentCourse}
                  checked={note.inCurrentCourse || selectedToAdd.has(note.id)}
                  onChange={(event) => setSelectedToAdd((current) => {
                    const next = new Set(current)
                    if (event.target.checked) next.add(note.id)
                    else next.delete(note.id)
                    return next
                  })}
                />
                <span>{note.title}</span>
                <small>{note.inCurrentCourse ? '已在本课程中（不可重复添加）' : (labelNames || '未分类')}</small>
              </label>
            })}
            {!visibleCandidates.length && <p className="course-detail-empty">没有符合条件的笔记</p>}
          </div>
          <p className="course-detail-add-hint">已选 {selectedToAdd.size} 篇，保留原有课程及资料引用。</p>
          <div className="course-note-delete-actions">
            <button type="button" disabled={busy} onClick={() => setAddModalOpen(false)}>取消</button>
            <button type="button" className="course-notes-dialog-submit" disabled={!selectedToAdd.size || busy} onClick={() => void addSelectedNotebooks()}>{busy ? '添加中…' : selectedToAdd.size ? `添加 ${selectedToAdd.size} 篇` : '添加笔记'}</button>
          </div>
        </section>
      </div>, document.body,
    )}

    {createModalOpen && createPortal(
      <div className="course-notes-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !creatingNote) setCreateModalOpen(false) }}>
        <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-detail-create-note-title">
          <button className="course-notes-dialog-close" type="button" onClick={() => setCreateModalOpen(false)} disabled={creatingNote} aria-label="关闭">×</button>
          <h2 id="course-detail-create-note-title">新建笔记</h2>
          <form onSubmit={(event) => void submitCreateNote(event)}>
            <label htmlFor="course-detail-new-note-name">标题</label>
            <input id="course-detail-new-note-name" autoFocus maxLength={200} value={newNoteTitle} onChange={(event) => setNewNoteTitle(event.target.value)} placeholder="例如：线性表与链表" />
            <fieldset className="course-note-tag-options">
              <legend>课程（可选）</legend>
              {allCourses.map((c) => <label key={c.id}>
                <input type="checkbox" checked={newNoteCourseIds.includes(c.id)} onChange={(event) => setNewNoteCourseIds((ids) => event.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))} />
                {c.name}
              </label>)}
            </fieldset>
            {!newNoteCourseIds.includes(courseId) && <p className="course-detail-add-hint">已取消当前课程，创建后不会显示在本课程，可在「全部笔记」中查看。</p>}
            <div className="course-note-delete-actions">
              <button type="button" disabled={creatingNote} onClick={() => setCreateModalOpen(false)}>取消</button>
              <button type="submit" className="course-notes-dialog-submit" disabled={!newNoteTitle.trim() || creatingNote}>{creatingNote ? '正在创建…' : '创建并打开'}</button>
            </div>
          </form>
        </section>
      </div>, document.body,
    )}

    {tagDialogNote && createPortal(
      <div className="course-notes-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setTagDialogNote(undefined) }}>
        <section className="course-notes-dialog" role="dialog" aria-modal="true" aria-labelledby="course-detail-tag-title">
          <button className="course-notes-dialog-close" type="button" onClick={() => setTagDialogNote(undefined)} disabled={busy} aria-label="关闭">×</button>
          <h2 id="course-detail-tag-title">管理课程标签</h2>
          <p>{tagDialogNote.title}</p>
          <form onSubmit={(event) => void saveNoteTags(event)}>
            <fieldset className="course-note-tag-options">
              <legend>选择课程，取消勾选会移除对应课程标签</legend>
              {allCourses.map((c) => <label key={c.id}>
                <input type="checkbox" checked={tagDialogCourseIds.includes(c.id)} onChange={(event) => setTagDialogCourseIds((ids) => event.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))} />
                {c.name}
              </label>)}
            </fieldset>
            <div className="course-note-delete-actions">
              <button type="button" disabled={busy} onClick={() => setTagDialogNote(undefined)}>取消</button>
              <button type="submit" className="course-notes-dialog-submit" disabled={busy}>{busy ? '正在保存…' : '保存课程标签'}</button>
            </div>
          </form>
        </section>
      </div>, document.body,
    )}

    {previewMaterial && createPortal(
      <div className="course-notes-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewMaterial(undefined) }}>
        <section className="course-notes-dialog course-material-preview" role="dialog" aria-modal="true" aria-labelledby="course-material-preview-title">
          <button className="course-notes-dialog-close" type="button" onClick={() => setPreviewMaterial(undefined)} aria-label="关闭">×</button>
          <h2 id="course-material-preview-title">资料预览 · {previewMaterial.title || previewMaterial.filename}</h2>
          <p>{previewMaterial.filename}{formatBytes(previewMaterial.size_bytes) ? ` · ${formatBytes(previewMaterial.size_bytes)}` : ''} · {previewMaterial.page_count ? `${previewMaterial.page_count} 页` : '页数暂不可用'} · {previewMaterial.status}</p>
          <div className="course-material-preview-links">
            <strong>已关联笔记：</strong>
            {(previewMaterial.linked_notebooks?.length ?? 0) > 0
              ? previewMaterial.linked_notebooks!.map((nb) => <Link key={nb.id} to={`/notebooks/${nb.id}`} onClick={() => setPreviewMaterial(undefined)}>{nb.title}</Link>)
              : <span>暂未关联笔记</span>}
          </div>
          {!canGenerate(previewMaterial) && <p>{previewMaterial.quality_reason || "资料尚未解析成功，暂不能生成正文。"}</p>}
          <div className="course-material-preview-actions">
            {previewMaterial.download_url && <a className="course-material-action-link" href={previewMaterial.download_url} download={previewMaterial.filename}>下载</a>}
            <button type="button" onClick={() => setLinkPickerOpen((v) => !v)}>关联已有笔记</button>
            <button type="button" disabled={busy || !canGenerate(previewMaterial)} onClick={() => void createNoteFromMaterial(previewMaterial)}>用此资料新建笔记</button>
            <button type="button" className="course-note-menu-danger" disabled={busy} onClick={() => void manageMaterials([previewMaterial], 'remove')}>从课程移除</button>
          </div>
          {linkPickerOpen && <div className="course-material-link-box">
            <div className="course-detail-add-filters">
              <select aria-label="笔记范围" value={linkScope} onChange={(e) => { setLinkScope(e.target.value as 'course' | 'all'); setLinkTargetId('') }}>
                <option value="course">本课程笔记</option>
                <option value="all">全部笔记</option>
              </select>
              <select aria-label="选择要关联的笔记" value={linkTargetId} onChange={(e) => setLinkTargetId(e.target.value)}>
                <option value="">选择目标笔记…</option>
                {linkableNotes.map((nb) => <option key={nb.id} value={nb.id}>{nb.title}</option>)}
              </select>
              <button type="button" disabled={!linkTargetId || linkingMaterial} onClick={() => void confirmLinkMaterialToNote()}>{linkingMaterial ? '关联中…' : '确认关联'}</button>
            </div>
            <small>仅建立来源引用，不改变笔记的课程标签。</small>
          </div>}
          {previewLoading ? <p role="status">正在读取预览…</p> : previewPages.length ? (
            <div className="course-material-preview-pages">{previewPages.map((page) => <article key={page.id}><h3>{page.title || `第 ${page.page_number} 页`}</h3><p>{page.raw_text || '此页没有可预览的文本'}</p></article>)}</div>
          ) : <p className="course-detail-empty">目前无法预览正文，可在资料处理完成后重试或直接下载原件。{materialActionError && ` ${materialActionError}`}</p>}
        </section>
      </div>, document.body,
    )}
  </section>
}
