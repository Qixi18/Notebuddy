import { useId, useMemo, useRef } from 'react'
import type { NotebookRead, SectionRead } from '../../types'
import { notebookVineAnchorId } from '../forest/notebookRelations'
import type { CourseCanopy as CanopyGeometry } from './courseCanopyGeometry'
import type { KnowledgeLeaf } from './treeGeometry'
import { NaturalBranchWood } from './NaturalBranchWood'
import { TrunkSprite, RootstockSprite, LeafSprite } from './TreeSprites'
import { SaplingCrown } from './SaplingCrown'
import { TreeAction } from './TreeAction'
import { detailInteraction, operationSize } from './treeInteraction'
import { leafHitCells } from './leafHitCells'
import { sectionGrowthKey, treeGrowthEnabled } from './growth/ledger'

export type LeafPreview = { book: NotebookRead; leaf: KnowledgeLeaf; target: SVGEllipseElement }

export function CourseCanopy({ canopy, empty, previewId, previewNoteId, onPreview, onLeave, onNotebook, onNote, zoom = 1, forest = false, selectedBookId, hoveredBookId, hoveredLeafId, onHoverBook, learningState, growingBooks, growingNotes, highlighted, interactivePins }: {
  canopy: CanopyGeometry; empty: boolean; previewId: string; previewNoteId?: string; zoom?: number; forest?: boolean; selectedBookId?: string
  hoveredBookId?: string; hoveredLeafId?: string; onHoverBook?: (bookId?: string) => void; learningState?: 'planned' | 'learning' | 'completed'
  onPreview: (preview: LeafPreview) => void; onLeave: () => void
  onNotebook: (book: NotebookRead) => void; onNote: (book: NotebookRead, section: SectionRead) => void
  growingBooks?: Set<string>; growingNotes?: Set<string>
  highlighted?: ReadonlySet<string>; interactivePins?: ReadonlySet<string>
}) {
  const texture = `canopy-wood-${useId().replace(/:/g, '')}`
  const targets = useRef(new Map<string, SVGEllipseElement>())
  const { items, variant } = canopy
  // Geometry uses scene IDs; playback receipts use the stable Notebook body ID.
  const growthBlocks = useMemo(() => new Map<string, SectionRead['block_id']>(items.flatMap(item => item.leaves.map(leaf => [`${leaf.section.id}:twig`, leaf.section.block_id] as const))), [items])
  const books = [...new Map(items.map(item => [item.book.id, item.book])).values()]
  const hitCells = useMemo(() => forest ? leafHitCells(items.flatMap(item => item.leaves)) : new Map(), [items, forest])
  const clipIds = new Map([...hitCells.keys()].map((id, index) => [id, `${texture}-hit-${index}`]))
  const detail = !forest || detailInteraction(zoom)
  const canBreeze = treeGrowthEnabled(import.meta.env.VITE_TREE_GROWTH_ENABLED)
  const hitHalf = forest ? Math.min(56, 22 / zoom) : 0
  const barkCrop = (empty ? ['200 796 64 160', '630 792 64 160', '1020 660 64 160'] : ['350 300 64 160', '1010 300 64 160', '1640 300 64 160'])[variant]
  const woodColors = empty ? ['#786c51', '#a18b65', '#c7b68a', '#8c7b5d'] : ['#a29776', '#c5b694', '#ded1b1', '#b3a382']
  const trunk = items[0]?.branch.trunk
  const primaryBook = books.find(book => book.id === selectedBookId) ?? books[0]
  const show = (book: NotebookRead, leaf: KnowledgeLeaf) => {
    const target = targets.current.get(leaf.section.id)
    if (target) onPreview({ book, leaf, target })
  }
  return <>
    <defs>
      {[...hitCells].map(([id, cell]) => <clipPath key={id} id={clipIds.get(id)} clipPathUnits="userSpaceOnUse"><polygon points={cell.map((point: { x: number; y: number }) => `${point.x},${point.y}`).join(' ')} /></clipPath>)}
      <linearGradient id={`${texture}-wood`}><stop stopColor={woodColors[0]} /><stop offset=".3" stopColor={woodColors[1]} /><stop offset=".58" stopColor={woodColors[2]} /><stop offset="1" stopColor={woodColors[3]} /></linearGradient>
      <pattern id={`${texture}-bark`} patternUnits="userSpaceOnUse" width="36" height="90" x="-18" y="-45"><svg width="36" height="90" viewBox={barkCrop} preserveAspectRatio="none"><image href={`/assets/forest/${empty ? 'trunks-atlas.webp' : 'rootstocks-v2.png'}`} width={empty ? 1254 : 1999} height={empty ? 1254 : 787} /></svg></pattern>
      <linearGradient id={`${texture}-bark-feather`} x1="0" x2="0" y1="0" y2="1"><stop stopColor="black" /><stop offset=".2" stopColor="white" /><stop offset=".8" stopColor="white" /><stop offset="1" stopColor="black" /></linearGradient>
      <mask id={`${texture}-bark-edge`} maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill={`url(#${texture}-bark-feather)`} /></mask>
      <linearGradient id={`${texture}-junction`} x1="0" x2="0" y1="-205" y2="-130" gradientUnits="userSpaceOnUse"><stop stopColor="black" /><stop offset="1" stopColor="white" /></linearGradient>
      <mask id={`${texture}-trunk`} maskUnits="userSpaceOnUse" x="-160" y="-280" width="320" height="330"><rect x="-160" y="-280" width="320" height="330" fill={`url(#${texture}-junction)`} /></mask>
    </defs>
    <ellipse cy="9" rx="180" ry="22" fill="#a2ab73" opacity=".14" aria-hidden="true" />
    {empty && <SaplingCrown variant={variant} textureId={texture} />}
    {trunk && <g data-growth-trunk="true"><NaturalBranchWood limb={trunk} textureId={texture} stock /></g>}
    {items.map(({ branch, transform }, index) => {
      const dimmed = Boolean(hoveredBookId && hoveredBookId !== branch.book.id)
      const focused = Boolean(hoveredBookId && hoveredBookId === branch.book.id)
      return <g key={`${branch.book.id}-${index}`} transform={transform} className={`kt-wood-branch${dimmed ? ' is-dimmed' : ''}${focused ? ' is-focused' : ''}`}>
        <g data-wood-notebook-id={branch.book.id} data-vine-pin={interactivePins?.has(notebookVineAnchorId(branch.book.id)) || undefined} className={growingBooks?.has(branch.book.id) ? 'kt-branch-growth' : undefined}>
          {branch.limbs.map(limb => <NaturalBranchWood key={limb.id} limb={limb} textureId={texture} growthBlockId={growthBlocks.get(limb.id)} />)}
        </g>
      </g>
    })}
    <g mask={!empty ? `url(#${texture}-trunk)` : undefined} pointerEvents="none" aria-hidden="true">{empty ? <TrunkSprite variant={variant} empty /> : <RootstockSprite variant={variant} />}</g>
    {!forest && (trunk || empty) && (
      <g
        className={`home-trunk-shield${primaryBook ? ' is-clickable' : ''}`}
        aria-hidden="true"
        pointerEvents="auto"
        onClick={event => {
          event.stopPropagation()
          if (primaryBook) onNotebook(primaryBook)
        }}
      >
        {primaryBook && <title>{primaryBook.title} · 打开笔记本</title>}
        {trunk ? <>
          <path d={trunk.centerPath} fill="none" stroke="transparent" strokeWidth={72} strokeLinecap="round" />
          <path d={`M ${trunk.curves[0][0].x} ${trunk.curves[0][0].y} Q ${trunk.curves[0][0].x * 0.5} -74 0 -22`} fill="none" stroke="transparent" strokeWidth={82} strokeLinecap="round" />
          <ellipse cx={0} cy={-20} rx={84} ry={44} fill="transparent" />
        </> : <path d="M 0 -290 L 0 -16" fill="none" stroke="transparent" strokeWidth={72} strokeLinecap="round" />}
      </g>
    )}
    {books.map(book => <g className="kt-branch" key={book.id} data-notebook-id={book.id} onMouseEnter={() => onHoverBook?.(book.id)} onMouseLeave={() => onHoverBook?.(undefined)}>
      <TreeAction disabled={!detail && !interactivePins?.has(notebookVineAnchorId(book.id))} label={`续读笔记本：${book.title}`} className="kt-book-action" onActivate={() => onNotebook(book)} onFocus={() => onHoverBook?.(book.id)}>
        <title>{book.title} · 打开笔记本</title>{items.filter(item => item.book.id === book.id).map((item, index) => <path key={index} transform={item.transform} d={item.branch.hitPath} fill="none" stroke="transparent" strokeWidth={forest ? Math.min(112, operationSize(zoom)) : 46} strokeLinecap="round" strokeLinejoin="round" />)}
      </TreeAction>
    </g>)}
    {items.flatMap(({ book, leaves }) => leaves.map(leaf => {
      const id = leaf.section.id
      const pinned = interactivePins?.has(id)
      const enabled = detail || pinned
      const growthKey = leaf.section.block_id ? sectionGrowthKey(book.id, leaf.section.block_id) : undefined
      const growing = growthKey && growingNotes?.has(growthKey)
      const petiole = `${leaf.stem.x - leaf.x}px ${leaf.stem.y - leaf.y}px`
      const dimmed = Boolean(hoveredBookId && hoveredBookId !== book.id)
      const leafHovered = hoveredLeafId === id
      const stateClass = forest && learningState ? ` kt-leaf-state-${learningState}` : ''
      return <g key={id} data-note-id={id} data-notebook-id={book.id} data-vine-endpoint={pinned || undefined} className={`${growing ? 'kt-leaf-growth' : ''}${dimmed ? ' is-dimmed' : ''}${leafHovered ? ' is-leaf-hovered' : ''}${stateClass}`.trim() || undefined} onMouseEnter={() => { onHoverBook?.(book.id); if (enabled) show(book, leaf) }} onMouseLeave={() => { onHoverBook?.(undefined); onLeave() }} onBlur={() => { onHoverBook?.(undefined); onLeave() }}>
        <TreeAction disabled={!enabled} label={`打开知识点：${leaf.section.title}`} describedBy={previewNoteId === id ? previewId : undefined} className={`home-tree-leaf${forest ? ' kt-note' : ''}`} onActivate={() => onNote(book, leaf.section)} onFocus={() => show(book, leaf)}>
          <g data-leaf-paint="true" transform={`translate(${leaf.x},${leaf.y})`}>
            <g data-growth-book={book.id} data-growth-leaf={growthKey} data-growth-origin={petiole}>
              <g data-canopy-breeze={canBreeze || undefined} data-canopy-growing={Boolean(growing || growingBooks?.has(book.id)) || undefined} style={{ transformOrigin: petiole }}>
                {[-62, 60].map((angle, index) => <g key={angle} transform={`rotate(${leaf.angle}) translate(0,3) rotate(${angle}) scale(.68) translate(0,-3)`}><LeafSprite variant={(leaf.variant + index + 1) % 4} /></g>)}
                <LeafSprite variant={previewNoteId === id || highlighted?.has(id) ? 4 : leaf.variant} angle={leaf.angle} />
              </g>
            </g>
          </g>
          <g clipPath={forest ? `url(#${clipIds.get(id)})` : undefined}>
            {[-62, 60].map(angle => <ellipse key={angle} transform={`translate(${leaf.x},${leaf.y}) rotate(${leaf.angle}) translate(0,3) rotate(${angle}) scale(.68) translate(0,-3)`} cx="0" cy="-30" rx="22" ry="33" fill="transparent" />)}
            <ellipse ref={element => { if (element) targets.current.set(id, element); else targets.current.delete(id) }} data-home-leaf-id={id} data-leaf-hit-note-id={forest ? id : undefined} transform={`translate(${leaf.x},${leaf.y}) rotate(${leaf.angle})`} cx="0" cy="-30" rx={Math.max(22, hitHalf)} ry={Math.max(33, hitHalf)} fill="transparent" />
          </g>
        </TreeAction>
      </g>
    }))}
  </>
}

