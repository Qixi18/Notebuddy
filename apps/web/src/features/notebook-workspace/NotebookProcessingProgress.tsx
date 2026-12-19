import { useId } from 'react'

import type { JobStageProgress, NotebookUploadBatch } from '../../types'
import './processing-progress.css'

type GenerationStage = JobStageProgress & { id: string; status: string }

function validPercent(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

export function NotebookProcessingProgress({ phase, batch, generationJob }: {
  phase: 'uploading' | 'parsing' | 'generating' | 'refreshing'
  batch?: NotebookUploadBatch | null
  generationJob?: GenerationStage | null
}) {
  const descriptionId = useId()
  const label = {
    uploading: '资料上传进度',
    parsing: '资料解析进度',
    generating: '笔记生成进度',
    refreshing: '正文载入进度',
  }[phase]
  const fallback = {
    uploading: '正在发送资料',
    parsing: '正在等待或读取资料',
    generating: '正在等待、生成或审读正文',
    refreshing: '正在同步最新正文',
  }[phase]
  let stage = ''
  let percent: number | undefined
  let pageCounts: { completed: number; total: number } | undefined

  if (phase === 'parsing') {
    const inputs = batch?.inputs ?? []
    const stages = inputs
      .filter(item => item.status === 'waiting_parse' || item.status === 'parsing')
      .map(item => item.stage_label?.trim())
      .filter(Boolean)
    stage = [...new Set(stages)].join('、')
    const percentages = inputs.map(item => item.progress_percent)
    if (percentages.length > 0 && percentages.every(validPercent)) {
      percent = Math.round(percentages.reduce((sum, value) => sum + value, 0) / percentages.length)
    } else if (inputs.length > 0 && inputs.every(item =>
      item.progress_percent === undefined
      && (item.processing_route ?? batch?.processing_route) !== 'llm'
      && (item.total_pages ?? 0) > 0,
    )) {
      pageCounts = inputs.reduce((counts, item) => {
        const pages = item.total_pages ?? 0
        return {
          completed: counts.completed + Math.min(pages, Math.max(0, item.completed_pages ?? 0)),
          total: counts.total + pages,
        }
      }, { completed: 0, total: 0 })
    }
  } else if (phase === 'generating') {
    const batchJob = batch?.generation_jobs
      .filter(item => ['pending', 'processing', 'cancel_requested'].includes(item.status)).at(-1)
    const job = generationJob && (!batch || generationJob.id === batchJob?.id)
      ? generationJob
      : batchJob
    stage = job?.stage_label?.trim() || batchJob?.stage_label?.trim() || ''
    const serverPercent = job?.progress_percent === undefined ? batchJob?.progress_percent : job.progress_percent
    if (validPercent(serverPercent)) percent = serverPercent
  }
  const detail = pageCounts ? `${pageCounts.completed} / ${pageCounts.total} 页`
    : percent === undefined ? '' : `${percent}%`

  return <div className="notebook-processing-progress">
    <progress
      aria-label={label}
      aria-describedby={descriptionId}
      max={pageCounts?.total ?? (percent === undefined ? undefined : 100)}
      value={pageCounts?.completed ?? percent}
    />
    <small id={descriptionId} aria-live="polite" aria-atomic="true">{[stage || (pageCounts ? '' : fallback), detail].filter(Boolean).join(' · ')}</small>
  </div>
}
