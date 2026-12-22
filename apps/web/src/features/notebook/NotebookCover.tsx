import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { withApiBase } from '../../api/apiBase'
import type { UnboundNotebookSummary } from '../../api/notebook'
import { Dialog } from '../../components/Dialog'
import { hashId } from '../tree/layout'
import './NotebookCover.css'

const themes = [
  { id: 'math', label: '数学', pattern: /数学|高数|线代|微积分|几何|代数|概率|统计|优化|最小二乘|矩阵|函数|math|calculus/i },
  { id: 'physics', label: '物理', pattern: /物理|力学|光学|天文|电磁|量子|physics/i },
  { id: 'computing', label: '计算机与电子', pattern: /计算机|软件|编程|程序|算法|数据结构|数据库|网络|机器学习|人工智能|电子|电路|数字系统|通信|python|java|c\+\+|computer/i },
  { id: 'chemistry', label: '化学', pattern: /化学|有机|无机|材料科学|chemistry/i },
  { id: 'biology', label: '生命科学', pattern: /生物|生命|医学|细胞|遗传|植物|生态|biology/i },
  { id: 'literature', label: '语言文学', pattern: /语文|语言|文学|英语|日语|法语|德语|写作|阅读|翻译|诗词|english|literature/i },
  { id: 'history', label: '历史地理', pattern: /历史|地理|人文|考古|世界史|中国史|history|geography/i },
  { id: 'economics', label: '经济管理', pattern: /经济|金融|管理|财务|会计|营销|商业|贸易|economics|finance/i },
  { id: 'art', label: '艺术', pattern: /艺术|美术|绘画|音乐|摄影|设计|素描|music|\bart\b/i },
]

type CoverNote = UnboundNotebookSummary
const coverPath = (id: string) => `/assets/notebook-covers/${id}.webp`

function themeFor(note: CoverNote, courseName?: string) {
  return themes.find(theme => theme.pattern.test(courseName ?? ''))
    ?? themes.find(theme => theme.pattern.test(note.title))
    ?? themes[hashId(courseName || note.id) % themes.length]
}

export function NoteCover({ note, courseName }: { note: CoverNote; courseName?: string }) {
  const theme = themeFor(note, courseName)
  const fallback = coverPath(theme.id)
  const [failed, setFailed] = useState<string>()
  const custom = note.cover_url && note.cover_url !== failed ? withApiBase(note.cover_url) : undefined
  return <span className="course-note-cover" aria-hidden="true">
    <img className="course-note-cover-image" src={custom || fallback} alt="" loading="lazy"
      onError={() => { if (custom) setFailed(note.cover_url!) }} />
  </span>
}

export function NotebookCoverDialog({ note, courseName, onSave, onClose }: {
  note: CoverNote
  courseName?: string
  onSave: (url: string | null) => void
  onClose: () => void
}) {
  const defaultTheme = themeFor(note, courseName)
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
      <div className="cover-options" role="group" aria-label="学科主题">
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
