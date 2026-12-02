import { useEffect, useId, useMemo, useRef, useState } from 'react'
import katex from 'katex'
import { notebookKatexOptions, unwrapMathLatex } from './legacyMath'

export function MathEditorDialog({ block, initialLatex, editing, onClose, onConfirm }: {
  block: boolean
  initialLatex: string
  editing: boolean
  onClose: () => void
  onConfirm: (latex: string) => boolean
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const headingId = useId()
  const [source, setSource] = useState(initialLatex)
  const [anchorError, setAnchorError] = useState(false)
  const latex = unwrapMathLatex(source)
  const preview = useMemo(() => {
    if (!latex) return null
    try {
      return katex.renderToString(latex, { ...notebookKatexOptions, displayMode: block })
    } catch {
      return null
    }
  }, [block, latex])

  useEffect(() => {
    const dialog = dialogRef.current
    if (typeof dialog?.showModal === 'function') dialog.showModal()
    else dialog?.setAttribute('open', '')
    inputRef.current?.focus()
    return () => { if (dialog?.open) dialog.close?.() }
  }, [])

  function confirm() {
    if (preview && !onConfirm(latex)) setAnchorError(true)
  }

  return <dialog ref={dialogRef} className="nb-modal nb-math-dialog" aria-labelledby={headingId} onCancel={(event) => {
    event.preventDefault()
    onClose()
  }}>
    <form onSubmit={(event) => { event.preventDefault(); confirm() }}>
      <h2 id={headingId}>{editing ? '编辑公式' : block ? '插入公式块' : '插入行内公式'}</h2>
      <label className="nb-math-label">LaTeX 源码
        <textarea ref={inputRef} spellCheck={false} value={source} onChange={(event) => setSource(event.target.value)} rows={3}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault()
              confirm()
            }
          }} />
      </label>
      {preview ? <div className="nb-formula-preview" aria-label="公式预览" dangerouslySetInnerHTML={{ __html: preview }} />
        : latex ? <p className="nb-formula-error" role="status">公式无法预览，请检查命令、括号或输入格式。</p> : null}
      {anchorError && <p className="nb-formula-error" role="alert">正文已变化，或此处无法放置公式。请关闭窗口后重新选择位置。</p>}
      <div className="nb-modal-actions">
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" className="primary-button" disabled={!preview || anchorError}>{editing ? '保存公式' : '插入'}</button>
      </div>
    </form>
  </dialog>
}
