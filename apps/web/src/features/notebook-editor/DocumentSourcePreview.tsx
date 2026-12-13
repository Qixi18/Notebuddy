import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

import { api } from '../../api'
import { withApiBase } from '../../api/apiBase'
import type { AssetDocument, DocumentBlock, DocumentCoverage, DocumentParseRunSummary, Page, WebSource } from '../../types'
import { IconExpand, IconExternalLink, IconSplitView } from '../notebook-workspace/NotebookIcons'

type SourceViewMode = 'both' | 'original' | 'parsed'

function ParsedBlockContent({ text, latex }: { text: string; latex: string | null }) {
  const source = text.trim() || (latex ? `$$\n${latex}\n$$` : '')
  if (!source) return <p>该块没有可展示文本。</p>
  return (
    <div className="document-source-evidence-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkMath, remarkGfm]}
        rehypePlugins={[rehypeKatex]}
        skipHtml
        components={{
          a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
          img: ({ alt }) => <span>{alt || '[图片]'}</span>,
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}

export function DocumentSourcePreview({
  assetId, notebookId, materialId, initialPage, initialRunId, fileName, mimeType, originalUrl,
  mode = 'modal', onToggleMode, onClose,
}: {
  assetId: string
  notebookId: string
  materialId?: string
  initialPage?: number
  initialRunId?: string
  fileName?: string
  mimeType?: string
  originalUrl?: string
  mode?: 'modal' | 'split'
  onToggleMode?: () => void
  onClose: () => void
}) {
  const [runs, setRuns] = useState<DocumentParseRunSummary[]>([])
  const [runId, setRunId] = useState<string>()
  const [document, setDocument] = useState<AssetDocument>()
  const [pageNumber, setPageNumber] = useState(initialPage ?? 1)
  const [blocks, setBlocks] = useState<DocumentBlock[]>([])
  const [coverage, setCoverage] = useState<DocumentCoverage>()
  const [webSources, setWebSources] = useState<WebSource[]>([])
  const [legacyPages, setLegacyPages] = useState<Page[]>([])
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [viewMode, setViewMode] = useState<SourceViewMode>(mode === 'split' ? 'original' : 'both')
  const [imageZoom, setImageZoom] = useState(1)
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null)
  const [pdfBlobFailed, setPdfBlobFailed] = useState(false)

  useEffect(() => {
    setImageZoom(1)
  }, [assetId])

  useEffect(() => {
    let active = true
    void api.listAssetParseRuns(assetId, notebookId).then((items) => {
      if (!active) return
      setRuns(items)
      if (initialRunId) {
        if (items.some((item) => item.id === initialRunId && item.status === 'completed')) setRunId(initialRunId)
        else setError('引用指向的解析版本已不可用。')
        return
      }
      const current = items.find((item) => item.is_current && item.status === 'completed')
      setRunId(current?.id ?? items.find((item) => item.status === 'completed')?.id)
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '读取解析版本失败')
    })
    return () => { active = false }
  }, [assetId, notebookId, initialRunId])

  useEffect(() => {
    if (!materialId) { setWebSources([]); return }
    let active = true
    void api.listMaterialWebSources(materialId).then((items) => { if (active) setWebSources(items) })
      .catch(() => { if (active) setWebSources([]) })
    return () => { active = false }
  }, [materialId])

  useEffect(() => {
    if (!materialId) { setLegacyPages([]); return }
    let active = true
    void api.listPages(materialId).then((items) => { if (active) setLegacyPages(items) })
      .catch(() => { if (active) setLegacyPages([]) })
    return () => { active = false }
  }, [materialId])

  useEffect(() => {
    if (!runId) return
    let active = true
    setLoading(true)
    setError(undefined)
    void Promise.all([
      api.getAssetDocument(assetId, notebookId, runId),
      api.getAssetCoverage(assetId, notebookId, runId).catch(() => undefined),
    ]).then(([data, report]) => {
      if (!active) return
      setDocument(data)
      setCoverage(report)
      const requested = initialPage && data.pages.some((page) => page.page_number === initialPage)
        ? initialPage : data.pages[0]?.page_number ?? 1
      setPageNumber((current) => data.pages.some((page) => page.page_number === current) ? current : requested)
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '读取资料解析结果失败')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [assetId, notebookId, runId, initialPage])

  useEffect(() => {
    if (!runId || !pageNumber) return
    let active = true
    void api.getAssetPageEvidence(assetId, notebookId, pageNumber, runId)
      .then((items) => { if (active) setBlocks(items) })
      .catch(() => { if (active) setBlocks([]) })
    return () => { active = false }
  }, [assetId, notebookId, pageNumber, runId])

  const page = document?.pages.find((item) => item.page_number === pageNumber)
  const legacyPage = legacyPages.find((item) => item.page_number === pageNumber)
  const run = document?.run
  const fileLevel = run?.file_level_source === true
  const originalFileUrl = originalUrl ?? withApiBase(`/api/v1/notebooks/${encodeURIComponent(notebookId)}/assets/${encodeURIComponent(assetId)}/content`)
  const renderUrl = api.assetPageRenderUrl(assetId, notebookId, pageNumber, runId)
  const lowerMime = (mimeType ?? '').toLowerCase()
  const lowerName = (fileName ?? '').toLowerCase()
  const isPdf = lowerMime.includes('pdf') || lowerName.endsWith('.pdf')
  const isImage = lowerMime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(lowerName)
  const officeFormat = lowerName.endsWith('.pptx') || lowerMime.includes('presentation')
    ? 'PPTX'
    : lowerName.endsWith('.docx') || lowerMime.includes('wordprocessingml')
      ? 'DOCX'
      : null
  const supportsViewTabs = (fileLevel && isPdf) || isImage
  const showOriginalPane = !supportsViewTabs || viewMode === 'both' || viewMode === 'original'
  const showParsedPane = !supportsViewTabs || viewMode === 'both' || viewMode === 'parsed'
  const targetPdfPage = initialPage && initialPage > 0 ? initialPage : 1

  /* 通过临时 Blob URL 承载 PDF 预览，避免 Edge 等浏览器内置 PDF 查看器因记住原 URL 历史而弹出「从上次中断的地方继续」。 */
  useEffect(() => {
    if (!fileLevel || !isPdf || !showOriginalPane) {
      setPdfBlobUrl(null)
      setPdfBlobFailed(false)
      return
    }
    if (typeof fetch !== 'function' || typeof URL.createObjectURL !== 'function') {
      setPdfBlobFailed(true)
      return
    }
    const controller = new AbortController()
    let objectUrl: string | null = null
    setPdfBlobUrl(null)
    setPdfBlobFailed(false)
    void fetch(originalFileUrl, { credentials: 'include', signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.blob()
      })
      .then((blob) => {
        if (controller.signal.aborted) return
        const typedBlob = blob.type ? blob : new Blob([blob], { type: 'application/pdf' })
        objectUrl = URL.createObjectURL(typedBlob)
        setPdfBlobUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setPdfBlobFailed(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [fileLevel, isPdf, showOriginalPane, originalFileUrl])

  const pdfHash = `#page=${targetPdfPage}&navpanes=0&view=FitH`
  const pdfFrameUrl = pdfBlobUrl
    ? `${pdfBlobUrl}${pdfHash}`
    : pdfBlobFailed
      ? `${originalFileUrl}${pdfHash}`
      : null

  const panel = (
    <section
      className={mode === 'split' ? 'document-source-dialog is-split' : 'document-source-dialog'}
      role={mode === 'split' ? 'complementary' : 'dialog'}
      aria-modal={mode === 'split' ? undefined : true}
      aria-label="资料来源预览"
    >
      <header className="document-source-header">
        <div className="document-source-title-block">
          <h2 title={fileName ?? document?.run.asset_id ?? '资料预览'}>{fileName ?? document?.run.asset_id ?? '资料预览'}</h2>
          {run && (
            <small className="document-source-header-meta">
              解析质量：{run.quality_status} · {fileLevel ? '原文件' : `${run.page_count} 页`} · {run.text_chars.toLocaleString('zh-CN')} 字
            </small>
          )}
        </div>
        <div className="document-source-header-actions">
          {(fileLevel || isImage) && (
            <a className="document-source-original" href={originalFileUrl} target="_blank" rel="noreferrer" title="在新标签页打开原文件">
              <IconExternalLink /><span>打开原文件</span>
            </a>
          )}
          {onToggleMode && (
            <button
              type="button"
              className="document-source-mode-toggle"
              onClick={onToggleMode}
              title={mode === 'split' ? '以大图弹窗查看' : '切回分屏对照'}
            >
              {mode === 'split' ? <><IconExpand /> 大图</> : <><IconSplitView /> 分屏</>}
            </button>
          )}
          <button type="button" className="document-source-close" onClick={onClose} aria-label="关闭资料预览">×</button>
        </div>
      </header>
      {error && <p className="document-source-error" role="alert">{error}</p>}
      {(runs.length > 1 || supportsViewTabs) && (
        <div className="document-source-toolbar">
          {runs.length > 1 && <label className="document-source-run">解析版本
            <select value={runId ?? ''} onChange={(event) => setRunId(event.target.value)}>
              {runs.map((item) => <option key={item.id} value={item.id} disabled={item.status !== 'completed'}>
                {new Date(item.created_at).toLocaleString('zh-CN')} · {item.is_current ? '当前版本' : item.status}
              </option>)}
            </select>
          </label>}
          {supportsViewTabs && (
            <div className="document-source-view-tabs" role="tablist" aria-label="预览模式">
              <button type="button" role="tab" aria-selected={viewMode === 'original'}
                className={viewMode === 'original' ? 'is-active' : ''} onClick={() => setViewMode('original')}>仅看原件</button>
              <button type="button" role="tab" aria-selected={viewMode === 'both'}
                className={viewMode === 'both' ? 'is-active' : ''} onClick={() => setViewMode('both')}>原件 + 解析</button>
              <button type="button" role="tab" aria-selected={viewMode === 'parsed'}
                className={viewMode === 'parsed' ? 'is-active' : ''} onClick={() => setViewMode('parsed')}>仅看解析</button>
            </div>
          )}
        </div>
      )}
      {run && ((!fileLevel && run.quality_status === 'partial') || run.quality?.generation_block_reason || (run.quality?.issues?.some((issue) => issue.severity === 'blocking' || issue.severity === 'warning'))) && (
        <div className="document-source-quality">
          {!fileLevel && run.quality_status === 'partial' && run.quality?.generation_allowed &&
            <p role="status">部分页面未能完整解析；生成内容仅依据已识别页面，请先检查下方页码状态与提示。</p>}
          {!fileLevel && run.quality_status === 'partial' && !run.quality?.generation_allowed &&
            <p role="alert">旧解析不完整。可检查下方页面，或从资料列表用 DeepSeek 重新读取。</p>}
          {run.quality?.generation_block_reason && <p role="alert">{run.quality.generation_block_reason}</p>}
          {run.quality?.issues?.filter((issue) => issue.severity === 'blocking' || issue.severity === 'warning')
            .map((issue) => <p key={issue.code}>{issue.message}</p>)}
        </div>
      )}
      {loading && <p role="status">正在读取解析内容…</p>}
      {!document && isImage && showOriginalPane && (
        <div className="document-source-body is-file-level">
          <main className="document-source-page is-pdf-full">
            <div className="document-source-image-wrap is-full">
              <div className="document-source-image-toolbar" role="group" aria-label="图片缩放控制">
                <button type="button" onClick={() => setImageZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))} aria-label="缩小图片">−</button>
                <span>{Math.round(imageZoom * 100)}%</span>
                <button type="button" onClick={() => setImageZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))} aria-label="放大图片">＋</button>
                {imageZoom !== 1 && <button type="button" onClick={() => setImageZoom(1)}>重置</button>}
              </div>
              <div className="document-source-image-stage">
                <img
                  className="document-source-image-preview"
                  src={originalFileUrl}
                  alt={`${fileName ?? '图片'} 原件预览`}
                  style={{ width: `${Math.round(imageZoom * 100)}%` }}
                  onClick={() => setImageZoom((z) => (z === 1 ? 1.5 : 1))}
                />
              </div>
            </div>
          </main>
        </div>
      )}
      {document && <div className={`document-source-body${fileLevel ? ' is-file-level' : ''}`}>
        {!fileLevel && <nav className="document-source-pages" aria-label="资料页码">
          {document.pages.map((item) => <button key={item.page_number} type="button"
            className={pageNumber === item.page_number ? 'is-active' : ''}
            onClick={() => setPageNumber(item.page_number)}>
            第 {item.page_number} 页 {item.confidence !== null ? `· ${Math.round(item.confidence * 100)}%` : ''}
          </button>)}
        </nav>}
        <main className={`document-source-page${viewMode === 'original' && supportsViewTabs ? ' is-pdf-full' : ''}`}>
          {!fileLevel && (
            <div className="document-source-page-heading">
              <h3>第 {pageNumber} 页</h3>
              {page?.extraction && <small>{page.extraction}{page.status !== 'parsed' ? ` · ${page.status}` : ''}</small>}
            </div>
          )}
          {page?.warnings.length ? <p className="document-source-warning">{page.warnings.join('；')}</p> : null}
          {!fileLevel && legacyPage?.parse_status === 'ocr_candidate' && <div className="document-source-ocr">
            <span>{legacyPage.warning ?? '旧解析结果在这一页没有可靠文本。'}</span>
          </div>}
          {isImage && showOriginalPane ? (
            <div className={`document-source-image-wrap${viewMode === 'original' ? ' is-full' : ''}`}>
              <div className="document-source-image-toolbar" role="group" aria-label="图片缩放控制">
                <button type="button" onClick={() => setImageZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))} aria-label="缩小图片">−</button>
                <span>{Math.round(imageZoom * 100)}%</span>
                <button type="button" onClick={() => setImageZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))} aria-label="放大图片">＋</button>
                {imageZoom !== 1 && <button type="button" onClick={() => setImageZoom(1)}>重置</button>}
              </div>
              <div className="document-source-image-stage">
                <img
                  className="document-source-image-preview"
                  src={originalFileUrl}
                  alt={`${fileName ?? '图片'} 原件预览`}
                  style={{ width: `${Math.round(imageZoom * 100)}%` }}
                  onClick={() => setImageZoom((z) => (z === 1 ? 1.5 : 1))}
                />
              </div>
            </div>
          ) : fileLevel ? (
            isPdf && showOriginalPane ? (
              <div className={`document-source-pdf-wrap${viewMode === 'original' ? ' is-full' : ''}`}>
                {pdfFrameUrl ? (
                  <iframe
                    className="document-source-pdf-frame"
                    src={pdfFrameUrl}
                    title={`${fileName ?? 'PDF'} 原件预览`}
                  />
                ) : (
                  <p className="document-source-pdf-loading" role="status">正在加载原件预览…</p>
                )}
              </div>
            ) : !isPdf ? (
              <p className="document-source-office-hint" role="note">
                当前为 {officeFormat ?? '文档'} 原件，浏览器暂不支持直接内嵌渲染；下方展示结构化解析内容，也可点击右上角「打开原文件」查看。
              </p>
            ) : null
          ) : page?.render_url ? isPdf
            ? <img className="document-source-render" src={renderUrl} alt={`${fileName ?? '资料'} 第 ${pageNumber} 页`} />
            : <a className="document-source-original" href={renderUrl} target="_blank" rel="noreferrer">在新标签打开原始文件</a>
            : <p className="document-source-warning">此解析版本没有保存页面预览；可查看下方解析块。{originalUrl && <> <a href={originalUrl} target="_blank" rel="noreferrer">打开原始文件</a></>}</p>}
          {showParsedPane && <section className="document-source-evidence">
            <h4>{fileLevel ? '原文件解析块' : '本页解析块'} · {blocks.length}</h4>
            {blocks.length ? blocks.map((block) => {
              const citations = coverage?.blocks.find((item) => item.block_id === block.block_id)?.citations ?? []
              return <article key={block.block_id}>
                <div className="document-source-block-meta">
                  <small>{block.type}{block.confidence !== null ? ` · 置信度 ${Math.round(block.confidence * 100)}%` : ''}</small>
                  {fileLevel && <small className="document-source-location">
                    {isPdf && block.original_pdf_page
                      ? <a href={`${originalFileUrl}#page=${block.original_pdf_page}`} target="_blank" rel="noreferrer">第 {block.original_pdf_page} 页</a>
                      : '整份资料'}
                  </small>}
                </div>
                <ParsedBlockContent text={block.text} latex={block.latex} />
                {block.figure?.image_key && <img className="document-source-render"
                  src={withApiBase(block.figure.image_key)} alt={block.figure.description || '解析出的图像区域'} />}
                {block.warnings.length > 0 && <small className="document-source-warning">{block.warnings.join('；')}</small>}
                {citations.length > 0 && <small>关联 Notebook：{citations.map((citation) => citation.notebook_title).join('、')}</small>}
              </article>
            }) : <p>此版本没有可展示的页面块；原始页仍可查看。</p>}
          </section>}
          {showParsedPane && coverage && <section className="document-source-coverage" aria-label="资料来源覆盖">
            <h4>来源覆盖 · {coverage.cited_blocks}/{coverage.total_blocks} 个解析块已关联</h4>
            {!fileLevel && (coverage.pages.length > 0 ? <div className="document-source-coverage-pages">
              {coverage.pages.map((item) => <button key={item.page_number} type="button"
                className={pageNumber === item.page_number ? 'is-active' : ''}
                onClick={() => setPageNumber(item.page_number)}>
                第 {item.page_number} 页 · {item.cited}/{item.total}
              </button>)}
            </div> : <p>当前解析版本没有可统计的页级来源覆盖。</p>)}
          </section>}
          {showParsedPane && <details className="document-source-web-sources"><summary>联网补充来源 · {webSources.length}</summary>
            {webSources.length ? webSources.map((source) => <a key={source.id} href={source.url} target="_blank" rel="noreferrer">
              <strong>{source.title}</strong><small>{source.site_name} · {source.snippet}</small>
            </a>) : <p>这份资料没有保存联网补充来源。</p>}
          </details>}
        </main>
      </div>}
    </section>
  )

  if (mode === 'split') {
    return <aside className="document-source-split-dock" aria-label="资料分屏对照">{panel}</aside>
  }

  return <div className="document-source-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}>
    {panel}
  </div>
}
