/**
 * 批次 04：画布内快速查找浮层（搜索标题、标签、摘要与对话消息）。
 * 点击命中项自动展开被折叠祖先并平滑聚焦，提供返回原视图入口。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CanvasNode, ChatMessage } from '../types'
import { getAncestors } from '../domain/graph'
import { IconSearch, IconX } from '../components/Icons'

interface SearchPopoverProps {
  open: boolean
  nodes: Record<string, CanvasNode>
  chats: Record<string, ChatMessage[]>
  canReturnView: boolean
  onSelectResult: (nodeId: string) => void
  onReturnView: () => void
  onClose: () => void
}

interface SearchHit {
  nodeId: string
  title: string
  path: string
  snippet: string
  labelText: string
  labelColor: string
}

export function SearchPopover({
  open,
  nodes,
  chats,
  canReturnView,
  onSelectResult,
  onReturnView,
  onClose,
}: SearchPopoverProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  const hits = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: SearchHit[] = []
    for (const n of Object.values(nodes)) {
      const title = n.title || '（未命名）'
      const labelText = n.label?.text || ''
      const summary = n.summary || ''
      const memory = n.memory || ''
      let matchedSnippet = ''

      if (title.toLowerCase().includes(q)) {
        matchedSnippet = summary || memory || '标题匹配'
      } else if (labelText.toLowerCase().includes(q)) {
        matchedSnippet = `标签：${labelText}`
      } else if (summary.toLowerCase().includes(q)) {
        matchedSnippet = summary
      } else if (memory.toLowerCase().includes(q)) {
        matchedSnippet = memory
      } else {
        const msg = (chats[n.id] ?? []).find((m) => m.status !== 'failed' && m.text.toLowerCase().includes(q))
        if (msg) {
          const idx = msg.text.toLowerCase().indexOf(q)
          const start = Math.max(0, idx - 18)
          matchedSnippet = (start > 0 ? '…' : '') + msg.text.slice(start, start + 70)
        }
      }

      if (matchedSnippet) {
        const path = getAncestors(nodes, n.id).map((a) => a.title || '未命名').join(' › ')
        out.push({
          nodeId: n.id,
          title,
          path,
          snippet: matchedSnippet,
          labelText: labelText || '节点',
          labelColor: n.label?.color || 'forest',
        })
      }
    }
    return out.slice(0, 24)
  }, [query, nodes, chats])

  if (!open) return null

  return (
    <div className="ac-search-popover" onMouseDown={(e) => e.stopPropagation()}>
      <div className="ac-search-head">
        <IconSearch size={14} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.stopPropagation(); onClose() }
            if (e.key === 'Enter' && hits.length > 0) { e.preventDefault(); onSelectResult(hits[0].nodeId) }
          }}
          placeholder="搜索节点标题、标签或对话内容…"
        />
        {query && (
          <button type="button" className="ac-search-clear" onClick={() => setQuery('')} title="清空">
            <IconX size={13} />
          </button>
        )}
        <button type="button" className="ac-search-clear" onClick={onClose} title="关闭 (Esc)">
          关闭
        </button>
      </div>

      {canReturnView && (
        <div className="ac-search-return">
          <span>已跳转到搜索位置</span>
          <button type="button" onClick={onReturnView}>返回原视图</button>
        </div>
      )}

      <div className="ac-search-list">
        {!query.trim() ? (
          <div className="ac-search-empty">输入关键词即可定位本画布内的知识点与问答记录</div>
        ) : hits.length === 0 ? (
          <div className="ac-search-empty">
            没有找到匹配「{query}」的节点或对话
            <button type="button" onClick={() => setQuery('')}>清除筛选</button>
          </div>
        ) : (
          hits.map((h) => (
            <button key={h.nodeId} type="button" className="ac-search-item" onClick={() => onSelectResult(h.nodeId)}>
              <div className="ac-search-item-top">
                <span className={`ac-node-label ac-node-label--${h.labelColor}`}>{h.labelText}</span>
                <span className="ac-search-item-title">{h.title}</span>
              </div>
              {h.path && <div className="ac-search-item-path">{h.path}</div>}
              <div className="ac-search-item-snippet">{h.snippet}</div>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
