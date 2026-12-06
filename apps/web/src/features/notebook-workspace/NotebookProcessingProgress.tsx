import type { NotebookUploadBatch } from '../../types'
import './processing-progress.css'

export function NotebookProcessingProgress({ phase, batch }: {
  phase: 'uploading' | 'parsing' | 'generating' | 'refreshing'
  batch?: NotebookUploadBatch | null
}) {
  const label = {
    uploading: '资料上传进度',
    parsing: '资料解析进度',
    generating: '笔记生成进度',
    refreshing: '正文载入进度',
  }[phase]
  const inputs = batch?.inputs ?? []
  // The direct-file provider does not report page-by-page progress.
  const pageProgress = phase === 'parsing' && inputs.length > 0 && inputs.every(
    item => (item.processing_route ?? batch?.processing_route) !== 'llm' && (item.total_pages ?? 0) > 0,
  )
  const total = pageProgress ? inputs.reduce((sum, item) => sum + (item.total_pages ?? 0), 0) : undefined
  const completed = pageProgress ? inputs.reduce((sum, item) => {
    const pages = item.total_pages ?? 0
    return sum + Math.min(pages, Math.max(0, item.completed_pages ?? 0))
  }, 0) : undefined
  const description = pageProgress ? `${completed} / ${total} 页`
    : phase === 'parsing' ? '正在等待或读取资料'
      : phase === 'generating' ? '正在等待、生成或审读正文'
        : phase === 'refreshing' ? '正在同步最新正文' : '正在发送资料'
  return <div className="notebook-processing-progress">
    <progress aria-label={label} max={total} value={completed} />
    <small>{description}</small>
  </div>
}
