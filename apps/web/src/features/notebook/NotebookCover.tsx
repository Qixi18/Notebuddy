import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { withApiBase } from '../../api/apiBase'
import type { UnboundNotebookSummary } from '../../api/notebook'
import { Dialog } from '../../components/Dialog'
import { hashId } from '../tree/layout'
import './NotebookCover.css'

const themes = [
  { id: 'math', label: '曲面' },
  { id: 'physics', label: '三棱镜' },
  { id: 'computing', label: '芯片' },
  { id: 'chemistry', label: '烧瓶' },
  { id: 'biology', label: '蕨叶' },
  { id: 'literature', label: '羽毛笔' },
  { id: 'history', label: '石柱' },
  { id: 'economics', label: '金币与新芽' },
  { id: 'art', label: '调色盘' },
]

type CoverNote = UnboundNotebookSummary
const coverPath = (id: string) => `/assets/notebook-covers/${id}.webp`

function themeFor(note: CoverNote) {
  return themes[hashId(note.id) % themes.length]
}

export function NoteCover({ note }: { note: CoverNote }) {
  const theme = themeFor(note)
  const fallback = coverPath(theme.id)
  const [failed, setFailed] = useState<string>()
  const custom = note.cover_url && note.cover_url !== failed ? withApiBase(note.cover_url) : undefined
  return <span className="course-note-cover" aria-hidden="true">
    <img className="course-note-cover-image" src={custom || fallback} alt="" loading="lazy"
      onError={() => { if (custom) setFailed(note.cover_url!) }} />
  </span>
}

export function NotebookCoverDialog({ note, onSave, onClose }: {
  note: CoverNote
  onSave: (url: string | null) => void
  onClose: () => void
}) {
  const defaultTheme = themeFor(note)
  const [choice, setChoice] = useState<string | File | null>()
  const [preview, setPreview] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!(choice instanceof File)) return
    const url = URL.createObjectURL(choice)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [choice])

  function selectFile(file?: File) {
    if (!file) return
    if (file.size > 10 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setError('请选择不超过 10 MB 的 PNG、JPEG、WebP 或 GIF 图片。')
      return
    }
    setError(undefined)
    setChoice(file)
  }

  async function save() {
    if (busy || choice === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      if (choice === null) {
        await api.deleteNotebookCover(note.id)
        onSave(null)
        return
      }
      let file = choice
      if (typeof file === 'string') {
        const response = await fetch(file)
        if (!response.ok) throw new Error('封面图片加载失败，请重试。')
        file = new File([await response.blob()], file.split('/').pop()!, { type: 'image/webp' })
      }
      const { cover_url } = await api.uploadNotebookCover(note.id, file)
      onSave(`${cover_url}?v=${Date.now()}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '封面保存失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <input ref={input} type="file" aria-label="选择封面图片" hidden accept="image/png,image/jpeg,image/webp,image/gif"
      onChange={event => { selectFile(event.target.files?.[0]); event.target.value = '' }} />
    <Dialog title="设置封面" className="cover-gallery" description={note.title} onClose={onClose} busy={busy}>
      <div className="cover-options" role="group" aria-label="内置封面">
        {themes.map(theme => {
          const src = coverPath(theme.id)
          const label = theme === defaultTheme ? theme.label + '（默认）' : theme.label
          return <button type="button" key={src} aria-label={label} title={label} aria-pressed={choice === src} disabled={busy}
            onClick={() => { setChoice(src); setError(undefined) }}>
            <img src={src} alt="" />
            {choice === src && <span aria-hidden="true">✓</span>}
          </button>
        })}
      </div>
      {choice instanceof File && <div className="cover-preview"><img src={preview} alt="上传预览" />{choice.name}</div>}
      {error && <p className="course-notes-error" role="alert">{error}</p>}
      <div className="cover-actions">
        <button type="button" disabled={busy} onClick={() => input.current?.click()}>上传图片</button>
        {note.cover_url && <button type="button" disabled={busy} aria-pressed={choice === null}
          onClick={() => { setChoice(null); setError(undefined) }}>恢复默认</button>}
        <button type="button" className="primary-button" disabled={busy || choice === undefined} onClick={() => void save()}>
          {busy ? '保存中…' : choice === null ? '确认恢复' : '保存封面'}
        </button>
      </div>
    </Dialog>
  </>
}
