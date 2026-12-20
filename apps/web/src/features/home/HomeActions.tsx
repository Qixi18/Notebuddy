import { Link } from 'react-router-dom'
import { notebookUrl, type CatalogNotebook } from '../library/catalogModel'

type Kind = 'import' | 'read' | 'assistant'

function Illustration({ kind }: { kind: Kind }) {
  return <svg className="home-action-art" viewBox="0 0 160 116" fill="none" aria-hidden="true">
    <ellipse cx="83" cy="104" rx="59" ry="8" fill="#315c41" opacity=".12" />
    {kind === 'import' ? <>
      <g transform="rotate(-12 67 57)"><rect x="39" y="20" width="54" height="67" rx="6" fill="#fffdf2" stroke="#93a984" strokeWidth="2"/><path d="M49 35h30M49 43h24M49 51h27" stroke="#a5b498" strokeWidth="3" strokeLinecap="round"/></g>
      <g transform="rotate(10 94 55)"><rect x="69" y="14" width="48" height="69" rx="6" fill="#faf6df" stroke="#8fa47d" strokeWidth="2"/><path d="M79 29h26M79 38h22M79 47h25" stroke="#a7b695" strokeWidth="3" strokeLinecap="round"/></g>
      <path d="M25 57q0-7 7-7h30l10 9h52q8 0 8 8l-7 29q-2 7-9 7H39q-8 0-10-8z" fill="#88a97b" stroke="#567c55" strokeWidth="2"/>
      <path d="M30 66h97" stroke="#b6caa0" strokeWidth="2"/>
    </> : kind === 'read' ? <>
      <path d="M23 35q29-8 55 9 27-17 58-10v56q-29-7-58 10-28-16-55-10z" fill="#698e68" stroke="#456a50" strokeWidth="2"/>
      <path d="M29 28q26-5 49 12 26-17 52-12v55q-28-3-52 13-23-15-49-13z" fill="#fff9e6" stroke="#93a37e" strokeWidth="2"/>
      <path d="M78 40v55M39 42q15-1 29 8M39 51q15 0 29 8M89 49q15-9 30-8M89 58q15-9 30-8" stroke="#a8b492" strokeWidth="2" strokeLinecap="round"/>
      <path d="M104 30l10-3v27l-5-4-5 7z" fill="#c39b55"/>
    </> : <>
      <path d="M34 29q0-10 12-10h59q12 0 12 12v35q0 11-12 11H71L49 92V77h-3q-12 0-12-12z" fill="#91af80" stroke="#577953" strokeWidth="2"/>
      <path d="M83 49q0-9 10-9h27q10 0 10 10v24q0 10-10 10h-4v12l-16-12h-7q-10 0-10-10z" fill="#e5eacb" stroke="#789267" strokeWidth="2"/>
      <path d="M55 43l3 8 8 3-8 3-3 8-3-8-8-3 8-3zM75 30l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fff8db"/>
    </>}
  </svg>
}

export function HomeActions({ note, onAssistant }: { note?: CatalogNotebook; onAssistant: () => void }) {
  return <section className="home-actions" aria-label="学习快捷入口">
    <Link className="home-action home-action-import" to="/courses" state={{ openCreateNote: true, uploadAfterCreate: true }}>
      <div><h2>导入资料</h2><p>上传资料，创建学习笔记</p></div><Illustration kind="import" />
    </Link>
    <Link className="home-action home-action-read" to={note ? notebookUrl(note) : '/courses'} state={note ? undefined : { openCreateNote: true }}>
      <div><h2>继续阅读</h2><p>{note ? note.title : '创建你的第一本笔记'}</p></div><Illustration kind="read" />
    </Link>
    <button type="button" className="home-action home-action-assistant" onClick={onAssistant}>
      <div><h2>AI 助教</h2><p>围绕学习资料提问</p></div><Illustration kind="assistant" />
    </button>
  </section>
}
