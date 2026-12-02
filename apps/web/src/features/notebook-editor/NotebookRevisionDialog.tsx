import { useEffect, useRef, useState, type FormEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

import { api, ApiError } from '../../api'
import { remarkKeyPoint } from '../assistant/AssistantMessageContent'
import type { NotebookDocumentResponse, NotebookEditSuggestion, NotebookRevisionIntent, NotebookSelectionRevisionRequest } from '../../types'
import { useHistoryDialog } from './historyDialog'
import type { RevisionSelection } from './revisionSelection'
import './NotebookRevisionDialog.css'

type RevisionChoice = NotebookRevisionIntent | 'highlight'
const intents: Array<[RevisionChoice, string]> = [
  ['clarify', '讲清楚'], ['correct', '纠正错误'], ['example', '补个例子'], ['highlight', '高亮重点'], ['custom', '自定义'],
]
const highlightInstruction = '找出选区的重点，用 ==重点== 加上高亮。仅增加高亮标记，保留原有文字、顺序、格式和公式。'
const highlightSupplement = ' 补充要求：'
const highlightInstructionLimit = 800 - highlightInstruction.length - highlightSupplement.length

function Preview({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={[remarkMath, remarkGfm, [remarkKeyPoint, { highlight: true }]]} rehypePlugins={[rehypeKatex]}
    skipHtml components={{ a: ({ children }) => <>{children}</>, img: ({ alt }) => <>{alt}</> }}>{text}</ReactMarkdown>
}

export function NotebookRevisionDialog({
  notebookId, target, revision, isDirty, prepare, onApplied, onClose,
}: {
  notebookId: string
  target?: RevisionSelection
  revision: number
  isDirty: () => boolean
  prepare: () => Promise<number | null>
  onApplied: (document: NotebookDocumentResponse) => void
  onClose: () => void
}) {
  const [intent, setIntent] = useState<RevisionChoice>('clarify')
  const [instruction, setInstruction] = useState('')
  const [suggestion, setSuggestion] = useState<NotebookEditSuggestion>()
  const [pending, setPending] = useState<NotebookEditSuggestion[]>()
  const [busy, setBusy] = useState<'generate' | 'review'>()
  const [error, setError] = useState<string>()
  const [blocked, setBlocked] = useState(false)
  const requestRef = useRef<{ signature: string; id: string }>(null)
  const dialogRef = useHistoryDialog(onClose, Boolean(busy))
  const operation = suggestion?.operations.find((item) => item.op === 'replace_selection')
  const obsolete = Boolean(suggestion && suggestion.base_revision !== revision)
  const [listVersion, setListVersion] = useState(0)

  useEffect(() => {
    if (target) return
    let active = true
    void api.listNotebookEditSuggestions(notebookId).then((rows) => {
      if (active) setPending(rows.filter((row) => row.operations.some((item) => item.op === 'replace_selection')))
    }).catch(() => { if (active) setError('无法读取待审修订。') })
    return () => { active = false }
  }, [listVersion, notebookId, target])

  async function generate(event: FormEvent) {
    event.preventDefault()
    if (!target || busy || (intent === 'custom' && !instruction.trim())) return
    setBusy('generate')
    setError(undefined)
    try {
      const base = await prepare()
      if (base === null) {
        setError('正文版本或本地草稿有变化。请保存正文或处理草稿，再重新选择。')
        return
      }
      const fields: Omit<NotebookSelectionRevisionRequest, 'request_id'> = {
        expected_revision: base, block_id: target.block_id, start: target.start, end: target.end, path: target.path,
        intent: intent === 'highlight' ? 'custom' : intent,
        instruction: intent === 'highlight' ? `${highlightInstruction}${instruction.trim()
          ? highlightSupplement + instruction.trim().slice(0, highlightInstructionLimit) : ''}` : instruction.trim(),
      }
      const signature = JSON.stringify(fields)
      if (requestRef.current?.signature !== signature) requestRef.current = { signature, id: crypto.randomUUID() }
      const payload: NotebookSelectionRevisionRequest = { ...fields, request_id: requestRef.current.id }
      const result = await api.createNotebookSelectionRevision(notebookId, payload)
      setSuggestion(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '生成修改建议失败，可重试。')
    } finally { setBusy(undefined) }
  }

  async function review(decision: 'accept' | 'reject') {
    if (!suggestion || busy) return
    if (decision === 'accept' && (obsolete || isDirty())) {
      setError('正文已变化或有本地草稿，请保存后重新选择要修订的内容。')
      return
    }
    setBusy('review')
    setError(undefined)
    try {
      const result = await api.reviewNotebookEditSuggestion(notebookId, suggestion.id, decision, suggestion.base_revision)
      if (decision === 'accept') {
        onApplied(result)
        onClose()
      } else if (target) {
        requestRef.current = null
        setSuggestion(undefined)
        setBlocked(false)
      } else {
        setPending((rows) => rows?.filter((row) => row.id !== suggestion.id))
        setSuggestion(undefined)
        setBlocked(false)
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setBlocked(true)
      setError(cause instanceof Error ? cause.message : '审核失败，可重试。')
    } finally { setBusy(undefined) }
  }

  return <div ref={dialogRef} className="nb-modal-backdrop" role="dialog" aria-modal="true"
    aria-label={target ? 'AI 修订' : '待审修订'} aria-busy={Boolean(busy)} tabIndex={-1}
    onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose() }}>
    <section className="nb-modal is-wide nb-revision-dialog">
      <header className="nb-modal-head">
        <h2>{operation ? '核对修改建议' : target ? 'AI 修订' : '待审修订'}</h2>
        <button type="button" disabled={Boolean(busy)} aria-label="关闭修订" onClick={onClose}>×</button>
      </header>
      {error && <p className="nb-revision-error" role="alert">{error}</p>}
      {busy && <p role="status">{busy === 'generate' ? '正在查找相关资料并生成建议…' : '正在处理建议…'}</p>}
      {operation && suggestion ? <>
        {(obsolete || blocked || suggestion.status !== 'pending') &&
          <p className="nb-revision-error" role="status">这条建议已无法应用。请确认正文与资料为最新版本后重新生成。</p>}
        {suggestion.rationale && <p className="nb-revision-rationale">{suggestion.rationale}</p>}
        <div className="nb-revision-compare">
          <section className="nb-revision-before"><h3>原文</h3><Preview text={operation.before ?? ''} /></section>
          <section className="nb-revision-after"><h3>修改后</h3><Preview text={operation.content ?? ''} /></section>
        </div>
        <section className="nb-revision-sources" aria-label="参考资料">
          <h3>参考资料</h3>
          {operation.sources?.length ? <>
            <p>以下是生成时参考的原文片段，请核对修改是否符合资料。</p>
            {operation.sources.map((source) => <details key={source.id}>
              <summary>{source.title}{source.page_number ? ` · 第 ${source.page_number} 页` : ' · 整份资料'}</summary>
              <blockquote>{source.quote}</blockquote>
              <a href={source.url} target="_blank" rel="noreferrer">打开原件</a>
            </details>)}
          </> : <p>这次修订以笔记原文为依据。</p>}
        </section>
        <div className="nb-modal-actions">
          <button type="button" onClick={() => void review('reject')} disabled={Boolean(busy) || suggestion.status !== 'pending'}>丢弃建议</button>
          <button type="button" onClick={() => {
            if (target) onClose()
            else { setSuggestion(undefined); setError(undefined); setBlocked(false) }
          }} disabled={Boolean(busy)}>{target ? '稍后审核' : '返回待审列表'}</button>
          <button className="primary-button" type="button" onClick={() => void review('accept')}
            disabled={Boolean(busy) || obsolete || blocked || suggestion.status !== 'pending'}>确认应用</button>
        </div>
      </> : target ? <form onSubmit={(event) => void generate(event)}>
        <div className="nb-revision-before"><h3>{target.start === null ? '当前内容块' : '所选文字'}</h3><Preview text={target.preview} /></div>
        <fieldset className="nb-revision-intents" disabled={Boolean(busy)}>
          <legend>怎么修改</legend>
          {intents.filter(([value]) => value !== 'highlight' || !/^\$\$[\s\S]+\$\$$/.test(target.preview.trim())).map(([value, label]) => <label key={value}>
            <input type="radio" name="revision-intent" checked={intent === value} onChange={() => setIntent(value)} />
            {label}
          </label>)}
        </fieldset>
        <label className="nb-revision-instruction">具体要求{intent !== 'custom' && '（可选）'}
          <textarea rows={3} maxLength={intent === 'highlight' ? highlightInstructionLimit : 800} value={instruction} disabled={Boolean(busy)}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="例如：补上公式的使用条件，保留原有符号。" />
        </label>
        <div className="nb-modal-actions">
          <button type="button" onClick={onClose} disabled={Boolean(busy)}>取消</button>
          <button className="primary-button" type="submit" disabled={Boolean(busy) || (intent === 'custom' && !instruction.trim())}>
            {isDirty() ? '保存正文并生成建议' : '生成修改建议'}
          </button>
        </div>
      </form> : <>
        {!pending && !error && <p role="status">正在读取待审修订…</p>}
        {error && <button type="button" className="secondary-button" onClick={() => {
          setError(undefined)
          setListVersion((value) => value + 1)
        }}>重新读取</button>}
        {pending?.length === 0 && <p>这篇笔记暂无待审修订。</p>}
        <ul className="nb-revision-pending">{pending?.map((row) => <li key={row.id}>
          <button type="button" onClick={() => { setSuggestion(row); setError(undefined); setBlocked(false) }}>
            <strong>{row.rationale || 'AI 修改建议'}</strong>
            <small>{row.base_revision === revision ? '待审核' : '正文已有更新'}</small>
          </button>
        </li>)}</ul>
      </>}
    </section>
  </div>
}
