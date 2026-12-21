import { useEffect, useRef, useState } from 'react'
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react'

const KIND_LABELS: Record<string, string> = {
  proof: '证明过程',
  solution: '详细解答',
  quiz: '自测答案',
  section: '折叠小节',
  note: '展开详情',
}

export function ToggleView({ node, updateAttributes, editor }: NodeViewProps) {
  const kind = String(node.attrs.kind ?? 'solution')
  const title = String(node.attrs.title ?? (KIND_LABELS[kind] ?? '查看详情'))
  const defaultOpen = Boolean(node.attrs.defaultOpen)
  const locked = Boolean(node.attrs.locked)
  const [open, setOpen] = useState(defaultOpen)

  const beforeReview = useRef<boolean | undefined>(undefined)
  useEffect(() => {
    const onReviewToggle = (event: Event) => {
      const detail = (event as CustomEvent<{ active: boolean }>).detail
      if (!detail) return
      if (detail.active && (kind === 'proof' || kind === 'solution' || kind === 'quiz')) {
        beforeReview.current = open
        setOpen(false)
      } else if (!detail.active && beforeReview.current !== undefined) {
        setOpen(beforeReview.current)
        beforeReview.current = undefined
      }
    }
    window.addEventListener('notebuddy:review-mode', onReviewToggle)
    return () => window.removeEventListener('notebuddy:review-mode', onReviewToggle)
  }, [kind, open])

  return (
    <NodeViewWrapper
      className={`nb-toggle-block nb-toggle-${kind}${open ? ' is-open' : ''}`}
      data-type="toggle"
      data-kind={kind}
      data-locked={locked ? 'true' : undefined}
    >
      <div className="nb-toggle-head" contentEditable={false}>
        <button
          type="button"
          className="nb-toggle-trigger"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className="nb-toggle-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>
        {editor.isEditable ? (
          <input
            className="nb-toggle-title"
            value={title}
            maxLength={80}
            aria-label="折叠块标题"
            onChange={(event) => updateAttributes({ title: event.target.value })}
          />
        ) : (
          <button
            type="button"
            className="nb-toggle-title-btn"
            onClick={() => setOpen((prev) => !prev)}
          >
            {title}
          </button>
        )}
        {locked && <span className="nb-block-lock-badge" title="已锁定">已锁定</span>}
      </div>
      <div className="nb-toggle-body" hidden={!open}>
        <NodeViewContent className="nb-toggle-content" />
      </div>
    </NodeViewWrapper>
  )
}
