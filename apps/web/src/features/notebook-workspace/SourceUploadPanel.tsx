import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import type { NotebookGenerationJob, NotebookUploadBatch } from '../../types'
import { NotebookProcessingProgress } from './NotebookProcessingProgress'
import { SourceUploadNotice, useSourceUploadReadiness } from './SourceUploadReadiness'

const inputStatusLabels: Record<string, string> = {
  waiting_parse: '等待解析',
  parsing: 'DeepSeek 读取中',
  parse_failed: '解析未通过',
  ready: '已解析，等待生成',
  generating: '正在生成讲解',
  generation_failed: '生成失败',
  completed: '已写入笔记',
}

/** Upload PDF/images, follow parse + generation, then let the editor refresh. */
export function SourceUploadPanel({
  progressOnly = false,
  notebookId,
  onDocumentUpdated,
  onOpenSettings,
}: {
  progressOnly?: boolean
  notebookId: string
  onDocumentUpdated: (revision?: number) => void
  onOpenSettings?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const readiness = useSourceUploadReadiness()
  const [busy, setBusy] = useState(false)
  const [jobBusy, setJobBusy] = useState(false)
  const [batch, setBatch] = useState<NotebookUploadBatch>()
  const [job, setJob] = useState<NotebookGenerationJob>()
  const [error, setError] = useState<string>()
  const [fileNames, setFileNames] = useState<Record<string, string>>({})
  const [lastFiles, setLastFiles] = useState<string[]>([])
  const notified = useRef<string | undefined>(undefined)
  const updateDocument = useRef(onDocumentUpdated)
  useEffect(() => { updateDocument.current = onDocumentUpdated }, [onDocumentUpdated])

  const poll = useCallback(async (batchId?: string, stillCurrent: () => boolean = () => true) => {
    try {
      const [next, jobs] = await Promise.all([
        batchId ? api.getNotebookUploadBatch(notebookId, batchId) : undefined,
        api.listNotebookGenerationJobs(notebookId),
      ])
      if (!stillCurrent()) return
      if (next) setBatch(next)
      const latest = next ? jobs.find(candidate => next.generation_jobs.some(item => item.id === candidate.id)) : jobs[0]
      if (latest) setJob(latest)
      if (latest?.status === 'completed' && notified.current !== latest.id) {
        notified.current = latest.id
        updateDocument.current(latest.base_document_revision)
      }
      if (latest?.status === 'failed') setError(latest.error_message ?? '生成失败，请重试')
      if (latest?.error_code === 'parse_quality_insufficient' && latest.error_message) {
        setError(latest.error_message)
      }
    } catch (cause) {
      if (stillCurrent()) setError(cause instanceof Error ? cause.message : '处理状态读取失败')
    }
  }, [notebookId])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const batches = await api.listNotebookUploadBatches(notebookId)
        if (!active) return
        const recent = batches.find(item => ['open', 'waiting_parse', 'parsing', 'generating'].includes(item.status))
          ?? batches.find(item => item.status === 'partial_failure') ?? batches[0]
        setBatch(current => current ?? recent)
        await poll(undefined, () => active)
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : '无法恢复资料处理状态')
      }
    })()
    return () => { active = false }
  }, [notebookId, poll])

  const activeBatchId = batch?.id
  const tracking = ['open', 'waiting_parse', 'parsing', 'generating'].includes(batch?.status ?? '')
    || ['pending', 'processing', 'cancel_requested'].includes(job?.status ?? '')
    || Boolean(batch?.relation_jobs?.some(item => ['pending', 'processing'].includes(item.status)))
  useEffect(() => {
    if (!tracking) return
    let activeRequest = true
    let polling = false
    const timer = window.setInterval(() => {
      if (polling) return
      polling = true
      void poll(activeBatchId, () => activeRequest).finally(() => { polling = false })
    }, 1500)
    return () => { activeRequest = false; window.clearInterval(timer) }
  }, [activeBatchId, poll, tracking])

  async function upload(files: FileList | null) {
    if (!files?.length || busy) return
    setBusy(true)
    setError(undefined)
    const batchId = crypto.randomUUID()
    setLastFiles(Array.from(files).map((file) => file.name))
    try {
      const failures: string[] = []
      for (const file of Array.from(files)) {
        try {
          const result = await api.uploadNotebookAsset(notebookId, file, batchId)
          const id = result?.asset?.id
          if (id) setFileNames(names => ({ ...names, [id]: file.name }))
        } catch (cause) {
          failures.push(`${file.name} · ${cause instanceof Error ? cause.message : '上传失败'}`)
        }
      }
      if (failures.length === files.length) throw new Error(failures.join('；'))
      const closed = await api.closeNotebookUploadBatch(notebookId, batchId)
      setBatch(closed)
      notified.current = undefined
      if (failures.length) setError(`${files.length - failures.length} 份资料已上传，${failures.length} 份上传失败。${failures.join('；')}`)
      setJob(undefined)
      void poll(closed.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '资料上传失败')
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  const jobLabel = job
    ? job.status === 'pending' ? '生成任务排队中'
      : job.status === 'processing' ? '正在生成讲解正文'
        : job.status === 'cancel_requested' ? '正在取消生成'
          : job.status === 'cancelled' ? '已取消生成'
        : job.status === 'completed' ? '讲解已写入笔记正文'
          : job.status === 'failed' ? '生成失败'
            : job.status
    : undefined
  const progressPhase = busy ? 'uploading'
    : batch && ['open', 'parsing', 'waiting_parse'].includes(batch.status) ? 'parsing'
      : ['pending', 'processing'].includes(job?.status ?? '') || batch?.status === 'generating' ? 'generating' : undefined

  async function cancelGeneration() {
    if (!job || jobBusy) return
    setJobBusy(true)
    setError(undefined)
    try {
      setJob(await api.cancelNotebookGenerationJob(notebookId, job.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '取消生成失败')
    } finally {
      setJobBusy(false)
    }
  }

  const progress = progressPhase && <NotebookProcessingProgress phase={progressPhase}
    batch={progressPhase === 'generating' && batch?.status !== 'generating' ? undefined : batch} generationJob={job} />
  if (progressOnly) return progress || null

  return (
    <section className="notebook-source-panel" aria-label="学习资料与生成状态">
      <div className="notebook-source-head">
        <strong>资料与生成</strong>
        <span>{busy ? '正在上传…' : '支持 PDF / PPTX / DOCX / PNG / JPG'}</span>
      </div>
      <input
        ref={input}
        type="file"
        accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg"
        multiple
        hidden
        onChange={(event) => void upload(event.target.files)}
      />

      <button type="button" className="primary-button" disabled={busy || readiness.status === 'checking'}
        onClick={() => void readiness.check(() => input.current?.click())}>
        {busy ? '正在上传…' : '上传资料'}
      </button>
      <SourceUploadNotice status={readiness.status} onOpenSettings={onOpenSettings} />
      {progress}
      {lastFiles.length > 0 && <p className="notebook-source-files">本次上传：{lastFiles.join('、')}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {batch && (
        <ul className="notebook-source-status">
          {batch.inputs.map((item, index) => (
            <li key={item.asset_id} className={`status-${item.status}`}>
              <strong title={fileNames[item.asset_id]}>{fileNames[item.asset_id] ?? `资料 ${index + 1}`}</strong>
              <span>{inputStatusLabels[item.status] ?? item.status}</span>
              {item.error_message && <small>{item.error_message}</small>}
              {item.status === 'parse_failed' && <button type="button" onClick={() => {
                const retry = item.material_id ? api.reparseMaterial(item.material_id) : api.retryAssetParse(item.asset_id)
                void retry.then(() => poll(batch.id)).catch(cause => setError(String(cause)))
              }}>重试解析</button>}
              {item.status === 'parse_failed' && item.can_retry_local_pdf && item.material_id && (
                <button type="button" disabled={jobBusy} onClick={async () => {
                  if (!window.confirm('改用本地文本解析这份 PDF？后续重试沿用本地解析，正文生成仍使用原配置。')) return
                  setJobBusy(true)
                  setError(undefined)
                  try {
                    await api.retryMaterial(item.material_id!, true)
                    await poll(batch.id)
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : '本地重试失败')
                  } finally { setJobBusy(false) }
                }}>本地重试 PDF</button>
              )}

              {['waiting_parse', 'parsing'].includes(item.status) && <button type="button" onClick={() => {
                void api.cancelAssetProcessing(item.asset_id).then(() => poll(batch.id)).catch(cause => setError(String(cause)))
              }}>取消读取</button>}
            </li>
          ))}
        </ul>
      )}
      {jobLabel && (
        <p className="notebook-source-job">
          {jobLabel}
          {job?.generator === 'offline-extractive' && <small>（离线结构化整理，未调用模型）</small>}
          {job?.plan && <small>新增 {job.plan.new_count ?? 0} · 补充 {job.plan.extend_count ?? 0} · 跳过 {job.plan.skip_count ?? 0}</small>}
        </p>
      )}
      {job && ['pending', 'processing'].includes(job.status) && <button type="button" className="secondary-button" disabled={jobBusy}
        onClick={() => void cancelGeneration()}>取消生成</button>}
      {batch?.relation_jobs?.map(item => <p key={item.id} role="status">知识联系：{item.status === 'completed' ? '分析完成' : item.status === 'failed' ? item.error_message ?? '分析失败，笔记已保留' : '正在分析藤蔓关系'}{item.status === 'failed' && <button type="button" onClick={() => { void api.retryForestJob(item.id).then(() => poll(batch.id)).catch(cause => setError(String(cause))) }}>重试联系分析</button>}</p>)}
      {job?.status === 'failed' && (
        <button type="button" className="secondary-button" onClick={() => {
          void api.retryNotebookGenerationJob(notebookId, job.id).then(next => {
            setJob(next)
            setError(undefined)
          }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '重试失败'))
        }}>重试生成</button>
      )}
    </section>
  )
}
