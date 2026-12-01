import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { api } from '../../api'
import { sceneBlockId } from '../forest/notebookRelations'
import { relationEndpoint } from '../forest/relationPresentation'
import { relationLabels } from '../forest/types'
import { NotePreviewMarkdown } from '../notebook/NotePreviewMarkdown'
import { LeafPreviewContext } from './LeafPreviewProvider'
import type { HomeLeafPreview } from './HomeCourseTree'
import './note-preview.css'

export function HomeNotePreview({ id, preview, courseId, layoutKey, onEnter, onLeave, onDismiss }: {
  id: string; preview: HomeLeafPreview; courseId: string
  layoutKey?: string
  onEnter: () => void; onLeave: () => void; onDismiss: () => void
}) {
  const [loaded, setLoaded] = useState<{ id: string; text: string }>()
  const host = useRef<HTMLDivElement>(null)
  const firstLink = useRef<HTMLAnchorElement>(null)
  const context = useContext(LeafPreviewContext)
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 440, ready: false })
  const blockId = preview.leaf.section.block_id ?? preview.leaf.section.id
  const revision = preview.leaf.section.revision_number
  const noteId = JSON.stringify([courseId, preview.book.id, blockId, revision])
  const text = loaded?.id === noteId ? loaded.text : undefined
  const related = context?.relations.get(sceneBlockId(preview.book.id, blockId))
  const loadSections = context?.loadSections
  const leafAction = preview.target.closest<SVGGElement>('[role="button"]')
  useLayoutEffect(() => {
    const measure = () => {
      const panel = host.current
      if (!panel) return
      const bounds = panel.getBoundingClientRect(), anchor = preview.target.getBoundingClientRect()
      if (anchor.right < 0 || anchor.left > innerWidth || anchor.bottom < 0 || anchor.top > innerHeight) {
        setPosition(current => current.ready ? { ...current, ready: false } : current)
        return
      }
      const gap = 12, anchorGap = 6
      const above = anchor.top - gap - anchorGap, below = innerHeight - gap - anchor.bottom - anchorGap
      const opensAbove = above >= Math.min(440, panel.scrollHeight + 2) || above >= below
      const maxHeight = Math.max(0, Math.min(440, Math.floor(opensAbove ? above : below)))
      const left = Math.max(gap + bounds.width / 2, Math.min(innerWidth - gap - bounds.width / 2, anchor.left + anchor.width / 2))
      const top = Math.max(gap, opensAbove ? anchor.top - Math.min(bounds.height, maxHeight) - anchorGap : anchor.bottom + anchorGap)
      setPosition(current => current.ready && current.left === left && current.top === top && current.maxHeight === maxHeight
        ? current : { left, top, maxHeight, ready: true })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (preview.target.ownerSVGElement) observer?.observe(preview.target.ownerSVGElement)
    if (host.current) observer?.observe(host.current)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); observer?.disconnect() }
  }, [preview.target, text, related, layoutKey])
  useEffect(() => {
    let active = true
    if (preview.book.course_id !== courseId || preview.leaf.section.notebook_id !== preview.book.id) return
    const sectionsRequest = loadSections ? loadSections(courseId, preview.book.id, revision) : api.getNotebookSections(courseId, preview.book.id)
    void sectionsRequest.then(sections => {
      const section = sections.find(row => row.block_id === blockId)
      if (active) setLoaded({ id: noteId, text: section ? section.excerpt.trim()
        || '此小节暂时没有正文，点击叶子打开笔记。' : '预览暂不可用，点击叶子打开笔记。' })
    }).catch(() => { if (active) setLoaded({ id: noteId, text: '预览暂不可用，点击叶子打开笔记。' }) })
    return () => { active = false }
  }, [noteId, blockId, preview.book.id, preview.book.course_id, preview.leaf.section.notebook_id, courseId, revision, loadSections])
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (host.current?.contains(document.activeElement)) leafAction?.focus()
      onDismiss()
    }
    const focusLink = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.shiftKey || !firstLink.current) return
      event.preventDefault()
      firstLink.current.focus()
    }
    window.addEventListener('keydown', dismiss)
    leafAction?.addEventListener('keydown', focusLink)
    return () => { window.removeEventListener('keydown', dismiss); leafAction?.removeEventListener('keydown', focusLink) }
  }, [onDismiss, leafAction])
  return createPortal(<div ref={host} className="home-leaf-preview" style={{ left: position.left, top: position.top, maxHeight: position.maxHeight, visibility: position.ready ? 'visible' : 'hidden' }}
    onMouseEnter={onEnter} onMouseLeave={() => { if (!host.current?.contains(document.activeElement)) onLeave() }} onFocus={onEnter}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) onLeave() }}
    onKeyDown={event => {
      if (event.key !== 'Tab' || !event.shiftKey || event.target !== firstLink.current || !leafAction) return
      event.preventDefault()
      leafAction.focus()
    }}>
    <div id={id} className="home-leaf-preview-body" role="tooltip">
      <small>{preview.book.title}{preview.leaf.chapterTitle !== preview.book.title && <> <span>·</span> {preview.leaf.chapterTitle}</>}</small>
      <strong><NotePreviewMarkdown text={preview.leaf.section.title} inline /></strong>
      <div className="home-leaf-preview-content"><NotePreviewMarkdown text={text ?? '正在读取笔记…'} /></div>
      <span className="home-leaf-preview-hint">点击叶子或按 Enter 打开笔记</span>
    </div>
    {related?.length ? <section className="home-leaf-preview-relations" aria-label="跨课藤蔓">
      <h3>跨课藤蔓 <span>{related.length}</span></h3>
      <ul>{related.map(({ relation, otherSide }, index) => {
        const endpoint = relationEndpoint(relation, otherSide)
        return <li key={relation.id}>
          <Link to={endpoint.path} ref={index === 0 ? firstLink : undefined}>
            <small>{endpoint.courseName} · {relationLabels[relation.relation_type]}</small>
            <NotePreviewMarkdown text={endpoint.title} inline /> <span aria-hidden="true">↗</span>
          </Link>
          {relation.reason && <div className="home-leaf-preview-reason"><NotePreviewMarkdown text={relation.reason} /></div>}
        </li>
      })}</ul>
    </section> : null}
  </div>, document.body)
}
