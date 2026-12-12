import { useEffect, useState } from 'react'

import type { ConversationMessage } from '../../types'

/**
 * 对话区右侧的「多轮历史轴」：默认一条带刻度的竖线，
 * 鼠标靠近展开用户发过的消息列表，可上下滚动，点击跳转到对应消息。
 * 只有「当前所在」的那一轮带绿色高亮，其余为中性。
 */
export function ThreadTimeline({ messages, threadRef }: {
  messages: ConversationMessage[]
  threadRef: React.RefObject<HTMLDivElement | null>
}) {
  const [open, setOpen] = useState(false)

  /* 本会话用户发过的消息（本地开场白等非用户消息不算） */
  const turns = messages.filter((message) => message.role === 'user' && message.id !== 'local-greeting')
  const [activeId, setActiveId] = useState<string | undefined>(() => turns[turns.length - 1]?.id)

  /* 跟随对话滚动：视野内最靠前的一条用户消息视为「当前所在」 */
  useEffect(() => {
    if (turns.length === 0) return
    const container = threadRef.current
    if (!container) return

    function updateActive() {
      const top = container!.getBoundingClientRect().top
      let current = turns[0].id
      for (const turn of turns) {
        const node = container!.querySelector<HTMLElement>(`[data-message-id="${turn.id}"]`)
        if (node && node.getBoundingClientRect().top - top <= 80) current = turn.id
      }
      setActiveId(current)
    }

    updateActive()
    container.addEventListener('scroll', updateActive, { passive: true })
    return () => container.removeEventListener('scroll', updateActive)
  }, [messages, threadRef])

  if (turns.length === 0) return null

  function jumpTo(id: string) {
    const node = threadRef.current?.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
    if (!node) return
    /* 只滚对话容器，与既有定位逻辑一致；不调用 scrollIntoView 以免带动整页 */
    const container = threadRef.current
    if (container) {
      container.scrollTop += Math.round(node.getBoundingClientRect().top - container.getBoundingClientRect().top) - 40
    }
    node.classList.add('is-flash')
    window.setTimeout(() => node.classList.remove('is-flash'), 1800)
    setActiveId(id)
    setOpen(false)
  }

  return (
    <nav
      className={`thread-timeline${open ? ' is-open' : ''}`}
      aria-label="本会话提问历史"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <div className="thread-timeline-rail" aria-hidden="true">
        {turns.map((turn) => (
          <span
            key={turn.id}
            className={`thread-timeline-tick${turn.id === activeId ? ' is-active' : ''}`}
          />
        ))}
      </div>
      <div className="thread-timeline-panel" role="list">
        <div className="thread-timeline-panel-title">本轮对话 · {turns.length} 次提问</div>
        <div className="thread-timeline-list">
          {turns.map((turn, index) => (
            <button
              key={turn.id}
              type="button"
              role="listitem"
              className={`thread-timeline-item${turn.id === activeId ? ' is-active' : ''}`}
              title={turn.content}
              onClick={() => jumpTo(turn.id)}
            >
              <span className="thread-timeline-index">{index + 1}</span>
              <span className="thread-timeline-text">{turn.content}</span>
            </button>
          ))}
        </div>
      </div>
    </nav>
  )
}
