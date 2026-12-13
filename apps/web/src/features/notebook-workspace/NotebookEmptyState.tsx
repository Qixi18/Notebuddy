import { useState, type DragEvent } from 'react'
import { IconSparkles } from './NotebookIcons'

export function NotebookEmptyState({
  hasExistingSources,
  onOpenUploadModal,
  onOpenExistingGenerate,
  onDropFiles,
  onStartWriting,
}: {
  hasExistingSources: boolean
  onOpenUploadModal: () => void
  onOpenExistingGenerate: () => void
  onDropFiles: (files: File[]) => void
  onStartWriting: () => void
}) {
  const [dragActive, setDragActive] = useState(false)

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setDragActive(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length) onDropFiles(dropped)
  }

  return (
    <section
      className={`notebook-empty-launchpad${dragActive ? ' is-dragover' : ''}`}
      aria-label="开始整理这篇笔记"
      onDragOver={(event) => { event.preventDefault(); setDragActive(true) }}
      onDragLeave={() => setDragActive(false)}
      onDrop={handleDrop}
    >
      <div className="notebook-empty-badge" aria-hidden="true"><IconSparkles width={20} height={20} /></div>
      <div className="notebook-empty-copy">
        <h2>{dragActive ? '松开即可导入这份课件' : '从课件开始，自动生成结构化学习笔记'}</h2>
        <p>拖入 PDF、PPTX、DOCX 或图片资料，可自选精讲 / 考前速览 / 例题强化风格，并保留每段原文出处。</p>
      </div>
      <div className="notebook-empty-actions">
        <button type="button" className="primary-button" onClick={onOpenUploadModal}>
          上传课件并生成笔记
        </button>
        {hasExistingSources && (
          <button type="button" className="secondary-button" onClick={onOpenExistingGenerate}>
            从本篇已有资料生成
          </button>
        )}
        <button type="button" className="text-button" onClick={onStartWriting}>
          直接开始手写（输入 / 插入公式与学习块）
        </button>
      </div>
    </section>
  )
}
