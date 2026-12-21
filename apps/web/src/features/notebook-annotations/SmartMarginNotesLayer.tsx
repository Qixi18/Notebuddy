import { useCallback, useEffect, useState } from 'react'
import { annotationApi, type AnnotationType, type NotebookAnnotation } from '../../api/annotations'

const TYPE_LABELS: Record<AnnotationType, string> = {
  ai_concept: '概念辨析',
  ai_derivation: '推导补充',
  ai_pitfall: '易错提醒',
  ai_quiz: '自测思考',
  user_note: '个人批注',
  lecture_note: '课堂补充',
  source_note: '来源说明',
}

export function SmartMarginNotesLayer({
  notebookId,
  visible,
  activeBlockId,
  onJumpToBlock, onClose,
}: {
  notebookId: string
  onClose: () => void
  visible: boolean
  activeBlockId?: string
  onJumpToBlock: (blockId: string) => void
}) {
  const [items, setItems] = useState<NotebookAnnotation[]>([])
  const [draftBlock, setDraftBlock] = useState<string>()
  const [draftOpen, setDraftOpen] = useState(false)
  const [draftBody, setDraftBody] = useState('')
  const [draftType, setDraftType] = useState<AnnotationType>('user_note')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  const refresh = useCallback(async () => {
    try {
      const rows = await annotationApi.listAnnotations(notebookId)
      setItems(rows)
    } catch {
      setError("旁注读取失败，请重新打开面板。")
    }
  }, [notebookId])

  useEffect(() => {
    if (!visible || !notebookId) return
    void refresh()
  }, [notebookId, refresh, visible])

  if (!visible) return null

  async function handleCreate() {
    if (!draftBody.trim() || !draftBlock || saving) return
    setSaving(true)
    setError(undefined)
    try {
      const created = await annotationApi.createAnnotation(notebookId, {
        block_id: draftBlock!,
        body_markdown: draftBody.trim(),
        annotation_type: draftType,
        author_type: 'user',
        side_hint: 'auto',
      })
      setItems((prev) => [...prev, created])
      setDraftBody('')
      setDraftOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存旁注失败')
    } finally {
      setSaving(false)
    }
  }

  async function handleDismiss(id: string) {
    try {
      await annotationApi.updateAnnotation(notebookId, id, { status: 'dismissed' })
      setItems((prev) => prev.filter((item) => item.id !== id))
    } catch {
      // ignore
    }
  }

  return (
    <aside className="nb-margin-notes-layer" aria-label="智能旁注与批注">
      <div className="nb-margin-notes-head">
        <strong>智能旁注</strong>
        <small>{items.length}</small>
        <button
          type="button"
          className="nb-margin-add-btn"
          disabled={!activeBlockId}
          title={activeBlockId ? '为当前段落添加批注' : '请先点选正文段落'}
          onClick={() => { setDraftBlock(activeBlockId); setDraftOpen(v => !v) }}
        >
          {draftOpen ? '收起' : '＋ 批注'}
        </button>
        <button type="button" className="nb-margin-close" aria-label="关闭旁注" onClick={onClose}>×</button>
      </div>

      {error && !draftOpen && <p role="alert">{error}</p>}
      {draftOpen && (
        <div className="nb-margin-draft">
          <select
            value={draftType}
            aria-label="旁注类型"
            onChange={(e) => setDraftType(e.target.value as AnnotationType)}
          >
            <option value="user_note">个人批注</option>
            <option value="lecture_note">课堂补充</option>
            <option value="ai_concept">概念辨析</option>
            <option value="ai_pitfall">易错提醒</option>
          </select>
          <textarea
            value={draftBody}
            rows={3}
            placeholder="写下你的理解、易错点或课堂补充…"
            onChange={(e) => setDraftBody(e.target.value)}
          />
          {error && <p className="nb-margin-error">{error}</p>}
          <div className="nb-margin-draft-actions">
            <button type="button" onClick={() => setDraftOpen(false)}>取消</button>
            <button type="button" className="is-primary" disabled={saving || !draftBody.trim()} onClick={() => void handleCreate()}>
              {saving ? '保存中…' : '保存旁注'}
            </button>
          </div>
        </div>
      )}

      {items.length === 0 && !draftOpen ? (
        <p className="nb-margin-empty">在正文中点选一段文字，再点「＋ 批注」记录你的理解。</p>
      ) : (
        <ul className="nb-margin-list">
          {items.map((item) => (
            <li
              key={item.id}
              className={`nb-margin-card is-${item.annotation_type}${item.status === 'needs_reanchor' ? ' is-stale' : ''}${activeBlockId === item.block_id ? ' is-focused' : ''}`}
            >
              <div className="nb-margin-card-head">
                <span className="nb-margin-tag">{TYPE_LABELS[item.annotation_type] ?? '旁注'}</span>
                {item.status === 'needs_reanchor' && (
                  <span className="nb-margin-stale-badge" title="原段落已被修改，建议重新关联位置">待重新关联</span>
                )}
                <button
                  type="button"
                  className="nb-margin-close"
                  aria-label="隐藏此旁注"
                  onClick={() => void handleDismiss(item.id)}
                >×</button>
              </div>
              {item.anchor_quote && (
                <blockquote className="nb-margin-quote">“{item.anchor_quote}”</blockquote>
              )}
              <p className="nb-margin-body">{item.body_markdown}</p>
              <button
                type="button"
                className="nb-margin-jump"
                onClick={() => onJumpToBlock(item.block_id)}
              >定位原句 →</button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
