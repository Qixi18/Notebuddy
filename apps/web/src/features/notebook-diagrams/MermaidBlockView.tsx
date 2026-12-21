import { useEffect, useId, useState } from 'react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'

type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void
  render: (id: string, source: string) => Promise<{ svg: string }>
}

let mermaidLoader: Promise<MermaidApi | null> | null = null

async function loadMermaid(): Promise<MermaidApi | null> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid')
      .then((mod) => {
        const api = (mod.default ?? mod) as unknown as MermaidApi
        api.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'neutral',
          fontFamily: 'inherit',
        })
        return api
      })
      .catch(() => null)
  }
  return mermaidLoader
}

export function MermaidBlockView({ node, updateAttributes, editor }: NodeViewProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const source = String(node.attrs.source ?? '')
  const title = String(node.attrs.title ?? '知识结构图')
  const caption = String(node.attrs.caption ?? '')
  const locked = Boolean(node.attrs.locked)
  const [tab, setTab] = useState<'preview' | 'source'>('preview')
  const [svg, setSvg] = useState<string>('')
  const [error, setError] = useState<string>('')
  const [zoomed, setZoomed] = useState(false)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      if (!source.trim()) {
        if (active) { setSvg(''); setError('') }
        return
      }
      void loadMermaid().then(async (api) => {
        if (!active) return
        if (!api) {
          setError('图表渲染引擎加载失败，可切换至源码视图查看。')
          return
        }
        try {
          const result = await api.render(`nb-mmd-${reactId}-${Date.now()}`, source)
          if (active) {
            setSvg(result.svg)
            setError('')
          }
        } catch (cause) {
          if (active) {
            setError(cause instanceof Error ? cause.message : 'Mermaid 语法解析失败')
          }
        }
      })
    }, 180)
    return () => { active = false; window.clearTimeout(timer) }
  }, [reactId, source])

  function downloadSvg() {
    if (!svg) return
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${title || 'diagram'}.svg`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <NodeViewWrapper
      className={`nb-mermaid-block${zoomed ? ' is-zoomed' : ''}`}
      data-type="mermaid"
      data-locked={locked ? 'true' : undefined}
      contentEditable={false}
    >
      <div className="nb-mermaid-head">
        {editor.isEditable ? (
          <input
            className="nb-mermaid-title"
            value={title}
            maxLength={120}
            aria-label="图表标题"
            onChange={(event) => updateAttributes({ title: event.target.value })}
          />
        ) : (
          <strong className="nb-mermaid-title-text">{title}</strong>
        )}
        <div className="nb-mermaid-actions">
          <button type="button" className={tab === 'preview' ? 'is-active' : ''} onClick={() => setTab('preview')}>预览</button>
          {editor.isEditable && (
            <button type="button" className={tab === 'source' ? 'is-active' : ''} onClick={() => setTab('source')}>源码</button>
          )}
          <button type="button" onClick={() => setZoomed((v) => !v)}>{zoomed ? '还原' : '放大'}</button>
          {svg && <button type="button" onClick={downloadSvg}>下载</button>}
        </div>
      </div>

      {tab === 'source' && editor.isEditable ? (
        <textarea
          className="nb-mermaid-source"
          value={source}
          rows={8}
          spellCheck={false}
          aria-label="Mermaid 图表源码"
          onChange={(event) => updateAttributes({ source: event.target.value })}
        />
      ) : (
        <div className="nb-mermaid-canvas">
          {error ? (
            <div className="nb-mermaid-error" role="alert">
              <p>图表渲染提示：{error}</p>
              <pre>{source}</pre>
            </div>
          ) : svg ? (
            <div className="nb-mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
          ) : (
            <p className="nb-mermaid-empty">正在渲染图表…</p>
          )}
        </div>
      )}

      {(caption || editor.isEditable) && (
        <div className="nb-mermaid-foot">
          {editor.isEditable ? (
            <input
              className="nb-mermaid-caption"
              value={caption}
              placeholder="添加图表说明…"
              maxLength={300}
              onChange={(event) => updateAttributes({ caption: event.target.value })}
            />
          ) : (
            <span className="nb-mermaid-caption-text">{caption}</span>
          )}
        </div>
      )}
    </NodeViewWrapper>
  )
}
