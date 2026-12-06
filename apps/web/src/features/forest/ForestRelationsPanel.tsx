import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'

import { api } from '../../api'
import { Dialog } from '../../components/Dialog'
import { NotePreviewMarkdown } from '../notebook/NotePreviewMarkdown'
import { sectionFormulaPreview } from '../notebook/previewMath'
import { compareRelationImportance, relationArrow, relationCoursePair, relationEndpoint } from './relationPresentation'
import type { ForestCourse, ForestJob, NotebookRelation, RelationType } from './types'
import { relationLabels } from './types'
import './forest-relations.css'

export function ForestRelationsPanel({
  courses,
  relations,
  onClose,
  onChanged,
  selectedRelationId,
  returnState,
  onLocate,
  onRank,
  relationJobs,
}: {
  courses: ForestCourse[]
  relations: NotebookRelation[]
  onClose: () => void
  onChanged: () => void
  selectedRelationId?: string
  returnState?: { sceneReturn: string; sceneEntry: string }
  onLocate?: (relation: NotebookRelation) => void
  onRank?: (relation: NotebookRelation) => Promise<string>
  relationJobs?: Record<string, ForestJob>
}) {
  const [notebooks, setNotebooks] = useState<Array<{
    id: string; title: string; courseId: string; sections: Array<{ id: string; title: string }>
  }>>([])
  const [sourceCourse, setSourceCourse] = useState('')
  const [targetCourse, setTargetCourse] = useState('')
  const [sourceNotebook, setSourceNotebook] = useState('')
  const [targetNotebook, setTargetNotebook] = useState('')
  const [sourceBlock, setSourceBlock] = useState('')
  const [targetBlock, setTargetBlock] = useState('')
  const [relationType, setRelationType] = useState<RelationType>('related')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [activeId, setActiveId] = useState(selectedRelationId)
  const [requestedRatings, setRequestedRatings] = useState<Record<string, string>>({})
  const scrollBody = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLElement>(null)

  useEffect(() => { setActiveId(selectedRelationId) }, [selectedRelationId])

  useEffect(() => {
    if (!formOpen) return
    let active = true
    const ids = [...new Set([sourceCourse, targetCourse].filter(Boolean))]
    void Promise.all(ids.map(async (courseId) => {
      const tree = await api.getCourseTree(courseId)
      return tree.notebooks.filter(book => book.course_id === courseId).map(book => ({
        id: book.id, title: book.title, courseId,
        sections: book.chapters.filter(chapter => !chapter.deleted_at).flatMap(chapter => chapter.sections)
          .concat(book.historical_sections).map(section => ({ id: section.block_id ?? section.id, title: section.title })),
      }))
    })).then((groups) => { if (active) setNotebooks(groups.flat()) })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : '笔记目录读取失败') })
    return () => { active = false }
  }, [formOpen, sourceCourse, targetCourse])

  const ranked = useMemo(() => [...relations].sort(compareRelationImportance), [relations])
  const active = ranked.find(relation => relation.id === activeId)
    ?? ranked.find(relation => !relation.stale && relation.importance != null) ?? relations[0]
  const source = active && relationEndpoint(active, 'source')
  const target = active && relationEndpoint(active, 'target')
  const pair = active && relationCoursePair(active)
  const pairKey = pair?.join(':') ?? ''
  const isCurrentPair = (relation: NotebookRelation) => relationCoursePair(relation).join(':') === pairKey
  const related = ranked.filter(relation => relation.id !== active?.id)
    .sort((a, b) => Number(isCurrentPair(b)) - Number(isCurrentPair(a)))
  const ownerJob = pair && relationJobs?.[pair[0]]
  const ownerBusy = ownerJob?.status === 'pending' || ownerJob?.status === 'processing'
  const rating = ownerJob && ownerJob.id === requestedRatings[pairKey] ? ownerJob : undefined
  const canRank = onRank && ranked.some(relation => isCurrentPair(relation)
    && !relation.stale && relation.importance == null && relation.reason?.trim())

  const sourceOptions = useMemo(
    () => notebooks.filter((book) => book.courseId === sourceCourse),
    [notebooks, sourceCourse],
  )
  const targetOptions = useMemo(
    () => notebooks.filter((book) => book.courseId === targetCourse && book.courseId !== sourceCourse),
    [notebooks, targetCourse, sourceCourse],
  )

  async function create() {
    if (busy) return
    if (!sourceNotebook || !targetNotebook) { setError('请选择两本不同课程中的笔记'); return }
    if (!reason.trim()) { setError('请填写关联依据'); return }
    setBusy(true)
    try {
      const created = await api.createForestRelation({
        source_notebook_id: sourceNotebook, target_notebook_id: targetNotebook,
        relation_type: relationType, reason: reason.trim(),
        source_block_id: sourceBlock || null, target_block_id: targetBlock || null,
      })
      setReason('')
      setSourceNotebook('')
      setTargetNotebook('')
      setSourceBlock('')
      setTargetBlock('')
      setError(undefined)
      setActiveId(created.id)
      setFormOpen(false)
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '关系创建失败')
    } finally { setBusy(false) }
  }

  async function remove(id: string) {
    setBusy(true)
    try { await api.deleteForestRelation(id); onChanged() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '关系删除失败') }
    finally { setBusy(false) }
  }

  async function confirm(id: string) {
    setBusy(true)
    try { await api.refreshForestRelation(id); setError(undefined); onChanged() }
    catch (cause) { setError(cause instanceof Error ? cause.message : '关联核对失败') }
    finally { setBusy(false) }
  }

  function openRelation(id: string) {
    setActiveId(id)
    setError(undefined)
    setFormOpen(false)
    if (scrollBody.current) scrollBody.current.scrollTop = 0
    detail.current?.focus({ preventScroll: true })
  }

  async function rankPair(relation: NotebookRelation) {
    if (!onRank || ownerBusy || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const id = await onRank(relation)
      setRequestedRatings(current => ({ ...current, [pairKey]: id }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '关联评估未能启动')
    } finally { setBusy(false) }
  }

  return createPortal(
    <Dialog title="跨课关联" className="forest-relation-panel" closeLabel="关闭关联面板" busy={busy} onClose={onClose}>
      <div className="forest-relation-body" ref={scrollBody}>
        {error && !formOpen && <p className="form-error" role="alert">{error}</p>}
        {active && source && target ? <article className="forest-relation-detail" ref={detail} tabIndex={-1}>
            <div className="forest-relation-meta">{relationLabels[active.relation_type]} · {active.origin === 'ai' ? '自动关联（模型推断）' : '手动关联'}</div>
            <h3><NotePreviewMarkdown text={source.title} inline /> <span aria-hidden="true">{relationArrow(active.relation_type)}</span> <NotePreviewMarkdown text={target.title} inline /></h3>
            <div className="forest-relation-endpoints">
              {[source, target].map((endpoint, index) => <Link to={endpoint.path} state={returnState} key={index}
                aria-label={`${endpoint.courseName} · ${endpoint.notebookTitle}${endpoint.sectionTitle ? ` · ${endpoint.sectionTitle}` : ''}`}>
                <span className="forest-relation-endpoint-course">{endpoint.courseName}</span>
                <span className="forest-relation-endpoint-title"><NotePreviewMarkdown text={endpoint.title} inline /><span aria-hidden="true">↗</span></span>
                {endpoint.sectionTitle && <span className="forest-relation-endpoint-book">{endpoint.notebookTitle}</span>}
              </Link>)}
            </div>
            {active.reason && <div className="forest-relation-explanation"><NotePreviewMarkdown text={active.reason} /></div>}
            <RelationFormulas relation={active} />
            {(active.source_block_id || active.target_block_id) && <RelationSources key={active.id} relation={active} />}
            {active.stale && <p role="status">关联小节的正文已变化，请核对关联依据。</p>}
            <div className="forest-relation-actions">
              {active.stale && <button type="button" disabled={busy} onClick={() => void confirm(active.id)}>确认关联仍有效</button>}
              {onLocate && !active.stale && <button type="button" onClick={() => onLocate(active)}>在树中定位端点</button>}
              <button type="button" className="forest-relation-quiet" disabled={busy} onClick={() => void remove(active.id)}>{active.origin === 'ai' ? '隐藏关联' : '删除'}</button>
            </div>
          </article> : <p className="forest-relation-empty">还没有跨课关联。</p>}
        {active && canRank && !formOpen && <div className="forest-relation-manual">
          <button type="button" className="forest-relation-quiet" disabled={busy || ownerBusy} onClick={() => void rankPair(active)}>
            {rating && ownerBusy ? 'AI 正在评估…' : rating?.status === 'failed' ? '重试 AI 评估' : 'AI 评估本对课程的关联'}
          </button>
          {rating?.status === 'failed' && <p role="alert" className="form-error">{rating.error_message ?? 'AI 评估失败，请重试。'}</p>}
        </div>}
        <div className="forest-relation-manual">
          <button type="button" className="forest-relation-quiet" aria-expanded={formOpen} onClick={() => { setFormOpen(value => !value); setError(undefined) }}>
            {formOpen ? '收起建立关联' : '手动建立关联'}
          </button>
          {formOpen && <form className="forest-relation-form" onSubmit={event => { event.preventDefault(); void create() }}>
          <label>来源课程<select value={sourceCourse} onChange={(event) => {
            const next = event.target.value
            setSourceCourse(next); setSourceNotebook(''); setSourceBlock('')
            if (next === targetCourse) { setTargetCourse(''); setTargetNotebook(''); setTargetBlock('') }
          }}><option value="">选择课程</option>{courses.map((course) => <option key={course.course_id} value={course.course_id}>{course.name}</option>)}</select></label>
          <label>来源笔记<select value={sourceNotebook} onChange={(event) => { setSourceNotebook(event.target.value); setSourceBlock('') }}><option value="">选择笔记</option>{sourceOptions.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}</select></label>
          <label>来源小节<select value={sourceBlock} onChange={event => setSourceBlock(event.target.value)}><option value="">整本笔记</option>{sourceOptions.find(book => book.id === sourceNotebook)?.sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}</select></label>
          <label>关系类型<select value={relationType} onChange={(event) => setRelationType(event.target.value as RelationType)}>{Object.entries(relationLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>目标课程<select value={targetCourse} onChange={(event) => { setTargetCourse(event.target.value); setTargetNotebook(''); setTargetBlock('') }}><option value="">选择课程</option>{courses.filter((course) => course.course_id !== sourceCourse).map((course) => <option key={course.course_id} value={course.course_id}>{course.name}</option>)}</select></label>
          <label>目标笔记<select value={targetNotebook} onChange={(event) => { setTargetNotebook(event.target.value); setTargetBlock('') }}><option value="">选择笔记</option>{targetOptions.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}</select></label>
          <label>目标小节<select value={targetBlock} onChange={event => setTargetBlock(event.target.value)}><option value="">整本笔记</option>{targetOptions.find(book => book.id === targetNotebook)?.sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}</select></label>
          <label className="forest-relation-reason">关联依据<textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={4000} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button type="submit" className="primary-button" disabled={busy}>{busy ? '保存中…' : '建立关联'}</button>
          </form>}
        </div>
        {related.length > 0 && <section className="forest-relation-list" aria-label="其他关联">
          <h4>其他关联 <span>{related.length}</span></h4>
          {related.map(relation => <button type="button" key={relation.id} onClick={() => openRelation(relation.id)}>
            <span><NotePreviewMarkdown text={relationEndpoint(relation, 'source').title} inline /> <span aria-hidden="true">{relationArrow(relation.relation_type)}</span> <NotePreviewMarkdown text={relationEndpoint(relation, 'target').title} inline /></span>
            <small>{relationLabels[relation.relation_type]} <span aria-hidden="true">›</span></small>
          </button>)}
        </section>}
      </div>
    </Dialog>, document.body,
  )
}

function RelationFormulas({ relation }: { relation: NotebookRelation }) {
  const { id, source_course_id, source_notebook_id, source_block_id, target_course_id, target_notebook_id, target_block_id } = relation
  const cache = useRef(new Map<string, ReturnType<typeof api.getNotebookDocument>>())
  const [result, setResult] = useState<{ id: string; rows: { label: string; formulas: string[] }[] }>()
  useEffect(() => {
    let active = true
    async function load(courseId: string, notebookId: string, blockId?: string | null) {
      if (!blockId) return []
      const key = JSON.stringify([courseId, notebookId])
      let request = cache.current.get(key)
      if (!request) {
        request = Promise.resolve().then(() => api.getNotebookDocument(courseId, notebookId))
        cache.current.set(key, request)
        if (cache.current.size > 6) cache.current.delete(cache.current.keys().next().value!)
      }
      try { return sectionFormulaPreview((await request).content, blockId) }
      catch {
        if (cache.current.get(key) === request) cache.current.delete(key)
        return []
      }
    }
    void Promise.all([
      load(source_course_id, source_notebook_id, source_block_id),
      load(target_course_id, target_notebook_id, target_block_id),
    ]).then(([source, target]) => {
      if (active) setResult({ id, rows: [{ label: '来源知识点', formulas: source }, { label: '目标知识点', formulas: target }].filter(row => row.formulas.length) })
    })
    return () => { active = false }
  }, [id, source_course_id, source_notebook_id, source_block_id, target_course_id, target_notebook_id, target_block_id])
  if (!source_block_id && !target_block_id) return null
  if (result?.id !== id) return <p className="forest-relation-math-status" role="status">正在读取两端公式…</p>
  if (!result.rows.length) return null
  return <section className="forest-relation-formulas" aria-label="两端笔记公式">
    <h4>两端笔记公式</h4>
    <div className="forest-relation-formula-grid">
      {result.rows.map(({ label, formulas }) => <div key={label}>
        <strong>{label}</strong>
        <NotePreviewMarkdown text={formulas.map(latex => `$$\n${latex}\n$$`).join('\n\n')} />
      </div>)}
    </div>
  </section>
}

function RelationSources({ relation }: { relation: NotebookRelation }) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.getNotebookBlockSources>>>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!open) return
    let active = true
    setRows(undefined)
    setError(undefined)
    void Promise.all([
      relation.source_block_id ? api.getNotebookBlockSources(relation.source_notebook_id, relation.source_block_id) : Promise.resolve([]),
      relation.target_block_id ? api.getNotebookBlockSources(relation.target_notebook_id, relation.target_block_id) : Promise.resolve([]),
    ]).then(groups => { if (active) setRows(groups.flat()) })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : '来源读取失败') })
    return () => { active = false }
  }, [open, relation.source_notebook_id, relation.target_notebook_id, relation.source_block_id,
    relation.target_block_id, relation.source_fingerprint, relation.target_fingerprint, relation.stale])
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>核对两端来源</summary>
    {open && (error ? <p role="alert">{error}</p> : !rows ? <p role="status">正在读取来源…</p>
      : rows.length === 0 ? <p>这些小节尚未关联原始资料，请直接核对笔记正文。</p>
        : rows.map((row, index) => <blockquote key={`${row.parse_run_id}:${index}`}>
          <NotePreviewMarkdown text={row.quote} /><small>{row.asset_name} · {row.original_url
            ? <a href={row.original_url} target="_blank" rel="noreferrer">{row.page_number ? `第 ${row.page_number} 页` : '整份资料'}</a>
            : row.page_number === null ? '整份资料' : `第 ${row.page_number} 页`}{row.status !== 'active' ? ' · 来源待核对' : ''}</small>
        </blockquote>))}
  </details>
}
