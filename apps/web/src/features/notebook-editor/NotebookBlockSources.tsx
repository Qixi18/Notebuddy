import { useEffect, useState } from 'react'
import { api } from '../../api'

export function NotebookBlockSources({ notebookId, blockId, onClose, onOpenPage }: {
  notebookId: string
  blockId: string
  onClose: () => void
  onOpenPage: (assetId: string, runId: string, pageNumber: number) => void
}) {
  const [sources, setSources] = useState<Awaited<ReturnType<typeof api.getNotebookBlockSources>>>()
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    void api.getNotebookBlockSources(notebookId, blockId)
      .then((rows) => { if (active) setSources(rows) })
      .catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [notebookId, blockId])

  return <div className="document-source-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <section className="document-source-dialog notebook-block-sources" role="dialog" aria-modal="true" aria-label="此段资料来源"
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
      <header className="document-source-header">
        <h2>此段资料来源</h2>
        <button type="button" aria-label="关闭来源" autoFocus onClick={onClose}>×</button>
      </header>
      <div className="document-source-evidence notebook-block-sources-list">
        {error ? <p role="alert">来源暂时无法读取，请关闭后重试。</p>
          : !sources ? <p role="status">正在读取来源…</p>
            : sources.length === 0 ? <p>这段正文没有已记录的资料来源。</p>
              : sources.map((row, index) => {
                const label = row.page_number ? `第 ${row.page_number} 页` : '整份资料'
                const { asset_id: assetId, page_number: pageNumber } = row
                return <article key={`${row.parse_run_id}:${row.document_block_id ?? index}`}>
                  <strong>{row.asset_name}</strong>
                  <p>{row.quote}</p>
                  {row.original_url ? <a href={row.original_url} target="_blank" rel="noreferrer">{label}</a>
                    : assetId && pageNumber ? <button type="button" className="text-button"
                      onClick={() => onOpenPage(assetId, row.parse_run_id, pageNumber)}>{label}</button>
                      : <small>{label}</small>}
                  {row.status !== 'active' && <small> · 正文已修改，请核对原文</small>}
                </article>
              })}
      </div>
    </section>
  </div>
}
