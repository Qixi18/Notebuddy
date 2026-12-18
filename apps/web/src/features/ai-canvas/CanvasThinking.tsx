/**
 * AI 画布专用的思维链展示（不依赖答疑页/assistant 目录）。
 * 生成中实时滚动最新思考（限高、只留尾部），结束后折叠成「已深度思考」。
 */
import { useState } from 'react'

const LIVE_TAIL_CHARS = 600

function liveTail(thinking: string): string {
  const trimmed = thinking.trimStart()
  if (trimmed.length <= LIVE_TAIL_CHARS) return trimmed
  return `…${trimmed.slice(-LIVE_TAIL_CHARS)}`
}

export function CanvasThinking({ thinking, live }: { thinking: string; live: boolean }) {
  const [open, setOpen] = useState(false)
  if (!thinking || !thinking.trim()) return null
  if (live) {
    return (
      <div className="ac-thinking ac-thinking-live" aria-live="polite" aria-label="模型思考中">
        <span className="ac-thinking-head">
          <span className="ac-thinking-spinner" aria-hidden="true" />
          <strong>思考中</strong>
        </span>
        <pre className="ac-thinking-body">{liveTail(thinking)}</pre>
      </div>
    )
  }
  return (
    <div className="ac-thinking ac-thinking-done">
      <button type="button" className="ac-thinking-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="ac-thinking-check" aria-hidden="true">✓</span>
        已深度思考{open ? '（点击收起）' : '（点击展开）'}
      </button>
      {open ? <pre className="ac-thinking-body ac-thinking-body-open">{thinking}</pre> : null}
    </div>
  )
}
