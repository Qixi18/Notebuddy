import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'

import { api } from '../../../api'
import type {
  Material, NotebookGenerationJob, NotebookGenerationOptions, NotebookUploadBatch,
} from '../../../types'
import type { DocumentRefreshResult } from './useNotebookDocument'

export type UploadProgressPhase = 'uploading' | 'parsing' | 'generating' | 'refreshing' | 'complete' | 'complete-protected' | 'failed'
export type UploadProgressErrorKind = 'upload' | 'parse' | 'generation' | 'refresh'
const UNSAVED_GENERATION_MESSAGE = '当前有未保存的本地编辑，已保留草稿；保存后可重新载入最新内容。'

export type GenerationSummary = {
  newCount?: number
  extendCount?: number
  skipCount?: number
  firstNewBlockId?: string
  addedBlockCount?: number
  autoGenerate: boolean
}

export type UploadProgressState = {
  phase: UploadProgressPhase
  batchId?: string
  jobId?: string
  fileNames: string[]
  message?: string
  errorKind?: UploadProgressErrorKind
  needsSettings?: boolean
  autoGenerate?: boolean
  summary?: GenerationSummary
}

export function uploadBatchFailureMessage(batch: NotebookUploadBatch): { message: string; errorKind: UploadProgressErrorKind; needsSettings?: boolean } {
  const parseFailures = batch.inputs.filter((input) => input.status === 'parse_failed').length
  const generationFailures = batch.inputs.filter((input) => input.status === 'generation_failed').length
  const failed = batch.inputs.filter((input) => ['parse_failed', 'generation_failed'].includes(input.status))
  const labels: Record<string, string> = {
    DEEPSEEK_PRICE_SOURCE: '文本价格来源 URL', DEEPSEEK_PRICE_VERSION: '文本价格版本',
    DEEPSEEK_INPUT_COST_PER_MILLION: '文本输入单价', DEEPSEEK_OUTPUT_COST_PER_MILLION: '文本输出单价',
    NOTEBOOK_VISION_PRICE_SOURCE: '视觉价格来源 URL', NOTEBOOK_VISION_PRICE_VERSION: '视觉价格版本',
    NOTEBOOK_BUDGET_USD_CNY_RATE: '美元兑人民币汇率', NOTEBOOK_BUDGET_FX_RATE_SOURCE: '汇率来源 URL',
    NOTEBOOK_BUDGET_FX_RATE_AS_OF: '汇率日期',
  }
  const reasons = [...new Set(failed.map((input) => {
    let reason = input.error_message?.trim() ?? ''
    for (const [key, label] of Object.entries(labels)) reason = reason.replaceAll(key, label)
    return reason.slice(0, 400)
  }).filter(Boolean))].slice(0, 3)
  const summary = parseFailures && generationFailures
    ? `${parseFailures} 份资料解析失败，${generationFailures} 份笔记生成失败。`
    : parseFailures ? `${parseFailures} 份资料解析失败。`
      : generationFailures ? `${generationFailures} 份笔记生成失败。` : '部分资料未能处理完成。'
  const needsSettings = failed.some(input => input.error_code === 'budget_config_missing' || input.error_code === 'model_not_configured')
  const nextStep = failed.some(input => input.error_code === 'budget_config_missing')
    ? '请先在设置中补齐模型价格与汇率，再重试。' : '可重试失败项。'
  return {
    message: `${summary}${nextStep}${reasons.length ? ` 原因：${reasons.join('；')}` : ''}`,
    errorKind: parseFailures || !generationFailures ? 'parse' : 'generation',
    needsSettings,
  }
}

/**
 * Notebook 上传批次与生成任务：幂等批次、轮询、进度提示、失败重试。
 *
 * 正文刷新通过 `onRefresh` 回调交给正文 hook，两边不互相 import，避免
 * "生成侧改正文" 这条最容易丢数据的耦合（路线图 §5.2 第 4 条）。
 */
export function useNotebookGeneration({
  notebookId, courseId, isUnbound, loaded, bookMaterials, refreshCurrentMaterials,
  uploadMaterial, reloadOutline, onRefresh, refreshIfNewer, onNotice,
}: {
  notebookId?: string
  courseId: string | null
  isUnbound: boolean
  loaded: boolean
  bookMaterials: Material[]
  refreshCurrentMaterials: () => Promise<unknown>
  uploadMaterial: (
    file: File, lectureTitle: string, notebookId: string, topicTitle?: string,
    allowDuplicate?: boolean, batchId?: string,
  ) => Promise<unknown>
  reloadOutline: () => Promise<void>
  onRefresh: (batchId: string) => Promise<DocumentRefreshResult>
  /** 后台生成完成后刷新正文；返回 dirty 表示有未保存修改、已保留草稿 */
  refreshIfNewer: () => Promise<'updated' | 'unchanged' | 'dirty' | 'failed'>
  onNotice: (message: string) => void
}) {
  const [generationJob, setGenerationJob] = useState<NotebookGenerationJob | null>(null)
  const [generationBusy, setGenerationBusy] = useState(false)
  const [generationError, setGenerationError] = useState<string>()
  const [uploadBatchId, setUploadBatchId] = useState<string>()
  const [uploadBatch, setUploadBatch] = useState<NotebookUploadBatch | null>(null)
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null)
  const [uploadError, setUploadError] = useState<string>()
  const [allowDuplicateUploads, setAllowDuplicateUploads] = useState(false)
  const uploadCompletionStartedRef = useRef<string | undefined>(undefined)
  const uploadProgressTimerRef = useRef<number | undefined>(undefined)

  const uploadBatchGenerationJobIds = uploadBatch?.generation_jobs.map((job) => job.id).join('|') ?? ''

  const finishUploadProgress = useCallback((
    matchId: string,
    message?: string,
    protectedEdits = false,
    summary?: GenerationSummary,
  ) => {
    setUploadProgress((current) => (current?.batchId === matchId || current?.jobId === matchId)
      ? {
        ...current,
        phase: protectedEdits ? 'complete-protected' : 'complete',
        ...(message ? { message } : {}),
        ...(summary ? { summary } : {}),
      }
      : current)
    if (uploadProgressTimerRef.current) window.clearTimeout(uploadProgressTimerRef.current)
    // Keep protected edits notice visible until user saves & reloads or dismisses.
    if (protectedEdits) return
    uploadProgressTimerRef.current = window.setTimeout(() => {
      setUploadProgress((current) => (current?.batchId === matchId || current?.jobId === matchId) ? null : current)
    }, 8000)
  }, [])

  useEffect(() => () => {
    if (uploadProgressTimerRef.current) window.clearTimeout(uploadProgressTimerRef.current)
  }, [])

  const relationsActive = uploadBatch?.relation_jobs?.some(item => ['pending', 'processing'].includes(item.status)) ?? false
  useEffect(() => {
    if (!notebookId || !uploadBatch?.id || !relationsActive) return
    let active = true
    const timer = window.setInterval(() => {
      void api.getNotebookUploadBatch(notebookId, uploadBatch.id).then(next => { if (active) setUploadBatch(next) }).catch(() => {})
    }, 2000)
    return () => { active = false; window.clearInterval(timer) }
  }, [notebookId, uploadBatch?.id, relationsActive])

  /* 进入页面时接管最近一个未结束批次：刷新页面后进度提示不能凭空消失。 */
  useEffect(() => {
    if (!loaded || !notebookId || isUnbound) return
    let active = true
    void api.listNotebookUploadBatches(notebookId).then((batches) => {
      if (!active || !batches.length) return
      const activeBatch = batches.find((batch) => ['open', 'waiting_parse', 'parsing', 'generating'].includes(batch.status))
        ?? batches.find((batch) => batch.status === 'partial_failure')
      const current = activeBatch ?? batches[0]
      setUploadBatch(current)
      setUploadBatchId(current.id)
      if (activeBatch) {
        if (activeBatch.status === 'partial_failure') {
          const failure = uploadBatchFailureMessage(activeBatch)
          setUploadProgress({ batchId: activeBatch.id, phase: 'failed', fileNames: [], ...failure })
        } else {
          setUploadProgress({ batchId: activeBatch.id, phase: activeBatch.status === 'generating' ? 'generating' : 'parsing', fileNames: [] })
        }
      }
    }).catch(() => undefined)
    return () => { active = false }
  }, [isUnbound, loaded, notebookId])

  useEffect(() => {
    if (!notebookId || !uploadBatchId || (uploadBatch?.id === uploadBatchId && uploadBatch.status === 'completed')) return
    let active = true
    const refresh = async () => {
      try {
        const batch = await api.getNotebookUploadBatch(notebookId, uploadBatchId)
        if (!active) return
        setUploadBatch(batch)
        const generationId = batch.generation_jobs.at(-1)?.id
        if (generationId && generationId !== generationJob?.id) {
          const job = await api.getNotebookGenerationJob(notebookId, generationId)
          if (active) setGenerationJob(job)
        }
      } catch (cause) {
        if (active) setGenerationError(cause instanceof Error ? cause.message : '上传批次状态读取失败')
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 2000)
    return () => { active = false; window.clearInterval(timer) }
  }, [generationJob?.id, notebookId, uploadBatch?.id, uploadBatch?.status, uploadBatchId])

  useEffect(() => {
    const batch = uploadBatch
    if (!batch || !uploadProgress?.batchId || uploadProgress.batchId !== batch.id) return
    if (batch.status === 'partial_failure') {
      const failure = uploadBatchFailureMessage(batch)
      setUploadProgress((current) => {
        if (current?.batchId !== batch.id) return current
        if (current.phase === 'failed' && current.errorKind === failure.errorKind && current.message === failure.message) return current
        return { ...current, phase: 'failed', ...failure }
      })
    } else if (batch.status === 'generating') {
      setUploadProgress((current) => current?.batchId === batch.id && current.phase !== 'generating'
        ? { ...current, phase: 'generating', errorKind: undefined }
        : current)
    } else if (batch.status === 'completed') {
      setUploadProgress((current) => current?.batchId === batch.id && current.phase !== 'refreshing' && current.phase !== 'complete' && current.phase !== 'complete-protected'
        ? { ...current, phase: 'refreshing', errorKind: undefined }
        : current)
    } else if (['open', 'waiting_parse', 'parsing'].includes(batch.status)) {
      setUploadProgress((current) => current?.batchId === batch.id && current.phase !== 'parsing'
        ? { ...current, phase: 'parsing', errorKind: undefined }
        : current)
    }
  }, [uploadBatch, uploadProgress?.batchId])

  /* 批次完成 → 交给正文 hook 安全刷新 → 由结果决定进度提示（成功/保留草稿/失败）。 */
  useEffect(() => {
    const batch = uploadBatch
    if (!batch || batch.status !== 'completed' || !uploadBatchId || batch.id !== uploadBatchId) return
    if (uploadCompletionStartedRef.current === batch.id) return
    uploadCompletionStartedRef.current = batch.id
    const autoGenerate = batch.auto_generate !== false
    if (!autoGenerate) {
      void refreshCurrentMaterials().catch(() => undefined)
      finishUploadProgress(batch.id, '资料解析已完成。可随时从侧栏或「生成笔记」选择生成正文。', false, { autoGenerate: false })
      return
    }
    const lastBatchJob = batch.generation_jobs.at(-1)
    const plan = lastBatchJob?.plan ?? generationJob?.plan
    void onRefresh(batch.id).then((result) => {
      if (result.status === 'protected') {
        finishUploadProgress(batch.id, result.message, true, {
          autoGenerate: true,
          newCount: plan?.new_count,
          extendCount: plan?.extend_count,
          skipCount: plan?.skip_count,
        })
      } else if (result.status === 'updated') {
        void reloadOutline().catch(() => undefined)
        finishUploadProgress(batch.id, result.message, false, {
          autoGenerate: true,
          newCount: plan?.new_count,
          extendCount: plan?.extend_count,
          skipCount: plan?.skip_count,
          firstNewBlockId: result.firstNewBlockId,
          addedBlockCount: result.addedBlockCount,
        })
      } else {
        setUploadProgress((current) => current?.batchId === batch.id
          ? { ...current, phase: 'failed' as const, errorKind: 'refresh' as const, message: result.message }
          : current)
      }
    })
  }, [finishUploadProgress, generationJob?.plan, onRefresh, refreshCurrentMaterials, reloadOutline, uploadBatch, uploadBatchId])

  /* 直接由生成任务触发的刷新（非上传批次）：生成完成后正文可能变新。 */
  useEffect(() => {
    if (!notebookId || !generationJob || !['pending', 'processing', 'cancel_requested'].includes(generationJob.status)) return
    let active = true
    const timer = window.setInterval(() => {
      void api.getNotebookGenerationJob(notebookId, generationJob.id).then(async (job) => {
        if (!active) return
        setGenerationJob(job)
        const trackedByUploadBatch = uploadBatchGenerationJobIds.split('|').includes(job.id)
        if (['failed', 'conflict'].includes(job.status) && !trackedByUploadBatch) {
          setUploadProgress((current) => current?.jobId === job.id ? {
            ...current,
            phase: 'failed',
            errorKind: 'generation',
            message: job.error_message || '学习笔记生成失败，可重试。',
            needsSettings: job.error_code === 'budget_config_missing' || job.error_code === 'model_not_configured',
          } : current)
          return
        }
        if (job.status === 'cancelled' && !trackedByUploadBatch) {
          setUploadProgress((current) => current?.jobId === job.id ? null : current)
          onNotice('已取消生成任务。')
          return
        }
        if (job.status === 'completed' && generationJob.status !== 'completed') {
          if (!trackedByUploadBatch) {
            const refreshed = await onRefresh(job.id)
            if (refreshed.status === 'protected') {
              onNotice(`学习笔记已生成。${UNSAVED_GENERATION_MESSAGE}`)
              finishUploadProgress(job.id, UNSAVED_GENERATION_MESSAGE, true, {
                autoGenerate: true,
                newCount: job.plan?.new_count,
                extendCount: job.plan?.extend_count,
                skipCount: job.plan?.skip_count,
              })
              return
            }
            if (refreshed.status === 'updated') {
              void reloadOutline().catch(() => undefined)
              finishUploadProgress(job.id, '学习笔记已生成并写入正文。', false, {
                autoGenerate: true,
                newCount: job.plan?.new_count,
                extendCount: job.plan?.extend_count,
                skipCount: job.plan?.skip_count,
                firstNewBlockId: refreshed.firstNewBlockId,
                addedBlockCount: refreshed.addedBlockCount,
              })
              return
            }
            setUploadProgress(current => current?.jobId === job.id
              ? { ...current, phase: 'failed', errorKind: 'refresh', message: '正文已生成，载入失败。请重试载入。' }
              : current)
            return
          }
          /* 有未保存修改时保留草稿：这是「后台生成不能覆盖用户正在写的内容」的硬边界。 */
          const outcome = await refreshIfNewer()
          if (outcome === 'dirty') {
            const message = UNSAVED_GENERATION_MESSAGE
            onNotice(`学习笔记已生成。${message}`)
            if (uploadBatch?.id) finishUploadProgress(uploadBatch.id, message, true)
            return
          }
        }
      }).catch((cause: unknown) => {
        if (active) setGenerationError(cause instanceof Error ? cause.message : '生成状态读取失败')
      })
    }, 1500)
    return () => { active = false; window.clearInterval(timer) }
  }, [finishUploadProgress, generationJob?.id, generationJob?.status, notebookId, onNotice, onRefresh, refreshIfNewer, reloadOutline, uploadBatch?.id, uploadBatchGenerationJobIds])

  async function uploadFilesWithOptions(
    files: File[],
    options?: NotebookGenerationOptions & { allowDuplicate?: boolean },
  ) {
    if (!files.length || !notebookId) return false
    if (!isUnbound && !courseId) return false
    const autoGenerate = options?.auto_generate ?? true
    const duplicateAllowed = options?.allowDuplicate ?? allowDuplicateUploads
    if (uploadProgressTimerRef.current) window.clearTimeout(uploadProgressTimerRef.current)
    setUploadError(undefined)
    setGenerationError(undefined)
    setUploadProgress({ phase: 'uploading', fileNames: files.map((file) => file.name), autoGenerate })
    try {
      const batchId = crypto.randomUUID()
      const results: PromiseSettledResult<unknown>[] = []
      for (const file of files) {
        const isImage = /\.(png|jpe?g)$/i.test(file.name) || /^image\/(png|jpeg)$/i.test(file.type)
        const lectureTitle = file.name.replace(/\.[^.]+$/, '').trim() || '新资料'
        try {
          const value = !isImage && (options?.local_parse || /\.(md|txt)$/i.test(file.name))
            ? await api.uploadNotebookFile(notebookId, file, lectureTitle, '', duplicateAllowed, crypto.randomUUID(), batchId, true)
            : isUnbound || isImage
            ? await api.uploadNotebookAsset(notebookId, file, batchId)
            : await uploadMaterial(file, lectureTitle, notebookId, '', duplicateAllowed, batchId)
          results.push({ status: 'fulfilled', value })
        } catch (reason) {
          results.push({ status: 'rejected', reason })
        }
      }
      const uploadFailures = results.filter((result) => result.status === 'rejected').length
      const uploadedFiles = files.filter((_, index) => results[index]?.status === 'fulfilled')
      setAllowDuplicateUploads(false)
      if (uploadFailures < files.length) {
        const closeOptions = (
          !autoGenerate || options?.style || options?.custom_instruction?.trim()
        ) ? {
          auto_generate: autoGenerate,
          style: options?.style,
          custom_instruction: options?.custom_instruction,
        } : undefined
        const submitting = closeOptions
          ? api.closeNotebookUploadBatch(notebookId, batchId, closeOptions)
          : api.closeNotebookUploadBatch(notebookId, batchId)
        const refreshing = Promise.allSettled([refreshCurrentMaterials(), reloadOutline()])
        const batch = await submitting
        setUploadBatchId(batchId)
        setUploadBatch(batch)
        setUploadProgress({
          batchId,
          autoGenerate,
          phase: batch.status === 'generating' ? 'generating' : batch.status === 'partial_failure' ? 'failed' : 'parsing',
          fileNames: uploadedFiles.map((file) => file.name),
          ...(uploadFailures ? { message: `${uploadedFiles.length} 份资料已上传，${uploadFailures} 份上传失败。` } : {}),
          ...(batch.status === 'partial_failure' ? uploadBatchFailureMessage(batch) : {}),
        })
        if (uploadFailures) setUploadError(`${uploadedFiles.length} 份资料已上传，${uploadFailures} 份上传失败。`)
        const projections = await refreshing
        if (projections.some(result => result.status === 'rejected')) {
          onNotice('资料已提交。列表暂时未刷新，后台处理会继续。')
        }
        return true
      }
      setUploadError('所选资料均未成功上传。')
      setUploadProgress({ phase: 'failed', fileNames: files.map((file) => file.name), errorKind: 'upload', message: '所选资料均未成功上传。请重新选择文件后重试。' })
      return false
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '资料上传失败'
      setUploadError(message)
      setUploadProgress((current) => current?.phase === 'uploading'
        ? { ...current, phase: 'failed', errorKind: 'upload', message }
        : current)
      return false
    }
  }

  async function handleUploadMaterial(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length || isUnbound || !courseId || !notebookId) return
    await uploadFilesWithOptions(files, { auto_generate: true, allowDuplicate: allowDuplicateUploads })
  }

  async function startManualGeneration(
    assetIds: string[],
    options?: Pick<NotebookGenerationOptions, 'style' | 'custom_instruction' | 'source_configs' | 'organization_mode' | 'include_blocks'>,
    fileNames: string[] = [],
  ) {
    if (!notebookId || generationBusy) return false
    setGenerationBusy(true)
    setGenerationError(undefined)
    try {
      const job = await api.createNotebookGenerationJob(notebookId, assetIds, {
        ...options,
        idempotencyNonce: crypto.randomUUID(),
      })
      setGenerationJob(job)
      setUploadProgress({
        phase: 'generating',
        jobId: job.id,
        fileNames,
        autoGenerate: true,
        message: fileNames.length
          ? `正在基于 ${fileNames.length} 份资料整理学习笔记…`
          : '正在整理学习笔记…',
      })
      return true
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '无法启动笔记生成任务'
      setGenerationError(message)
      return false
    } finally {
      setGenerationBusy(false)
    }
  }

  async function retryUploadProgress(localPdf = false) {
    const progress = uploadProgress
    if (!progress || generationBusy) return
    if (progress.jobId && !progress.batchId && progress.errorKind === 'generation') {
      const retried = await retryGenerationJob(progress.jobId)
      if (!retried) return 'done' as const
      setUploadProgress((current) => current && current.jobId === progress.jobId
        ? { ...current, jobId: retried.id, phase: 'generating', errorKind: undefined, message: '正在重新生成学习笔记…' }
        : current)
      return 'done' as const
    }
    if (progress.errorKind === 'refresh' && progress.jobId && !progress.batchId) {
      const result = await onRefresh(progress.jobId)
      if (result.status !== 'failed') finishUploadProgress(progress.jobId, result.message, result.status === 'protected')
      return 'done' as const
    }
    if (progress.errorKind === 'upload' || !progress.batchId) {
      setUploadProgress(null)
      return 'pick-file' as const
    }
    if (progress.errorKind === 'refresh') {
      uploadCompletionStartedRef.current = undefined
      const result = await onRefresh(progress.batchId)
      if (result.status === 'protected') finishUploadProgress(progress.batchId, result.message, true)
      else if (result.status === 'updated') finishUploadProgress(progress.batchId, result.message)
      else setUploadProgress((current) => current?.batchId === progress.batchId
        ? { ...current, phase: 'failed', errorKind: 'refresh', message: result.message, fileNames: current?.fileNames ?? [] }
        : current)
      return 'done' as const
    }
    const batch = uploadBatch?.id === progress.batchId ? uploadBatch : null
    if (!batch || !notebookId) return 'done' as const
    const failedInputs = batch.inputs.filter((input) => input.status === 'parse_failed' || input.status === 'generation_failed')
    if (localPdf && !window.confirm('只重试解析失败的 PDF，改用本地提取文字。扫描件可能无法识别，自动生成正文仍使用原配置。')) return
    if (!failedInputs.length) return 'done' as const
    setGenerationBusy(true)
    setGenerationError(undefined)
    setUploadProgress((current) => current?.batchId === batch.id
      ? { ...current, phase: failedInputs.some((input) => input.status === 'parse_failed') ? 'parsing' : 'generating', errorKind: undefined, message: '正在重试失败项…' }
      : current)
    try {
      const generationJobIds = new Set<string>()
      for (const input of failedInputs) {
        if (input.status === 'parse_failed') {
          const material = bookMaterials.find((item) => item.asset_id === input.asset_id)
          if (localPdf) {
            if (input.can_retry_local_pdf && input.material_id) await api.retryMaterial(input.material_id, true)
            continue
          }
          if (!material && input.material_id) {
            await api.retryMaterial(input.material_id)
            continue
          }
          if (!material) throw new Error('找不到解析失败的资料，请从侧栏重新上传。')
          if (material.status === 'failed') await api.retryMaterial(material.id)
          else if (!['pending', 'processing'].includes(material.status)) await api.reparseMaterial(material.id)
        } else if (localPdf) {
          continue
        } else if (input.generation_job_id) {
          generationJobIds.add(input.generation_job_id)
        } else {
          throw new Error('找不到笔记生成任务，请从资料侧栏检查状态。')
        }
      }
      for (const jobId of generationJobIds) {
        const retriedJob = await api.retryNotebookGenerationJob(notebookId, jobId)
        setGenerationJob(retriedJob)
      }
      await refreshCurrentMaterials()
      const nextBatch = await api.getNotebookUploadBatch(notebookId, batch.id)
      setUploadBatch(nextBatch)
      setUploadProgress((current) => current?.batchId === batch.id ? {
        ...current,
        phase: nextBatch.status === 'generating' ? 'generating' : 'parsing',
        errorKind: undefined,
        message: '失败项已重新排队。',
      } : current)
    } catch (cause) {
      setUploadProgress((current) => current?.batchId === batch.id ? {
        ...current,
        phase: 'failed',
        errorKind: failedInputs.some((input) => input.status === 'parse_failed') ? 'parse' : 'generation',
        message: cause instanceof Error ? cause.message : '重试失败，请从资料侧栏重试。',
      } : current)
    } finally { setGenerationBusy(false) }
    return 'done' as const
  }

  async function retryGenerationJob(jobId = generationJob?.id) {
    if (!notebookId || !jobId || generationBusy) return
    setGenerationBusy(true)
    try {
      setGenerationError(undefined)
      const retried = await api.retryNotebookGenerationJob(notebookId, jobId)
      setGenerationJob(retried)
      return retried
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '重试失败'
      setGenerationError(message)
      setUploadProgress(current => current?.jobId === jobId ? { ...current, phase: 'failed', message } : current)
    } finally { setGenerationBusy(false) }
  }

  async function cancelGenerationJob() {
    if (!notebookId || !generationJob || generationBusy) return
    setGenerationBusy(true)
    setGenerationError(undefined)
    try {
      setGenerationJob(await api.cancelNotebookGenerationJob(notebookId, generationJob.id))
    } catch (cause) {
      setGenerationError(cause instanceof Error ? cause.message : '取消生成失败')
    } finally { setGenerationBusy(false) }
  }

  async function retryRelationJob(jobId: string) {
    if (!notebookId || !uploadBatch) return
    try {
      await api.retryForestJob(jobId)
      setUploadBatch(await api.getNotebookUploadBatch(notebookId, uploadBatch.id))
    } catch (cause) {
      setGenerationError(cause instanceof Error ? cause.message : '重试联系分析失败')
    }
  }

  const pendingReadCount = uploadBatch?.inputs.filter(item => ['waiting_parse', 'parsing'].includes(item.status)).length ?? 0

  const generationStatusCoveredByToast = Boolean(
    (uploadProgress?.batchId && generationJob?.id && uploadBatchGenerationJobIds.split('|').includes(generationJob.id))
    || (uploadProgress?.jobId && generationJob?.id && uploadProgress.jobId === generationJob.id),
  )

  return {
    generationJob, setGenerationJob, generationBusy, generationError, setGenerationError,
    uploadBatchId, setUploadBatchId, uploadBatch, setUploadBatch, uploadProgress, setUploadProgress,
    uploadError, setUploadError, allowDuplicateUploads, setAllowDuplicateUploads,
    uploadCompletionStartedRef, uploadProgressTimerRef, uploadBatchGenerationJobIds,
    pendingReadCount, generationStatusCoveredByToast, relationsActive,
    finishUploadProgress, uploadFilesWithOptions, startManualGeneration, handleUploadMaterial,
    retryUploadProgress, retryGenerationJob, cancelGenerationJob, retryRelationJob,
  }
}
