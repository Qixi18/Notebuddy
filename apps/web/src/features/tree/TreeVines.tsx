import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { TreeRelation } from '../forest/types'
import { Dialog } from '../../components/Dialog'
import { compareRelationImportance, relationArrow } from '../forest/relationPresentation'
import { NotePreviewMarkdown } from '../notebook/NotePreviewMarkdown'
import type { Point } from './treeGeometry'
import type { CourseCanopy } from './courseCanopyGeometry'
import { pointAt } from './naturalBranchGeometry'
import { groupForestVines, selectVineGroups, type VineGroup } from './vineGroups'
import { VineLayer } from './VineLayer'
import { stableHash, type VineExclusionZone, type VineInput } from './vineGeometry'
import type { VineFlow } from './motion/vineFlow'
import './vine.css'
import '../home/note-preview.css'
import '../forest/forest-relations.css'

export type VineCourseGeometry = { x: number; y: number; scale?: number; grove?: number } &
  ({ canopy: CourseCanopy } | { branches: ReadonlyMap<string, Point> })
type Preview = { kind: 'relation' | 'group'; id: string; target: SVGGraphicsElement; pointer?: Point }

function branchAnchor(course: VineCourseGeometry, notebookId: string, order: number): Point | undefined {
  const size = course.scale ?? 1
  if ('branches' in course) {
    const local = course.branches.get(notebookId)
    return local && { x: course.x + local.x * size, y: course.y + local.y * size }
  }
  const item = course.canopy.items.find(item => item.book.id === notebookId)
  if (!item) return undefined
  const local = pointAt(item.branch.primary.curves, [.70, .63, .76, .84][order])
  const scale = item.scaleY ?? 1
  const pivot = item.branch.primary.curves[0][0].y
  return { x: course.x + local.x * size, y: course.y + (pivot + (local.y - pivot) * scale) * size }
}

function GroupPreview({ preview, id, title, text, onEnter, onLeave }: { preview: Preview; id: string; title: string; text: string; onEnter: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 0, ready: false })
  useLayoutEffect(() => {
    const measure = () => {
      const panel = ref.current
      if (!panel) return
      const anchor = preview.target.getBoundingClientRect()
      const x = preview.pointer?.x ?? anchor.left + anchor.width / 2
      const y = preview.pointer?.y ?? anchor.top + anchor.height / 2
      if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) {
        setPosition(current => current.ready ? { ...current, ready: false } : current)
        return
      }
      const inset = 12, gap = 8 + (preview.kind === 'relation' ? Math.min(anchor.height / 2, 10) : 0)
      const width = panel.getBoundingClientRect().width
      const above = y - inset - gap, below = innerHeight - y - inset - gap
      const naturalHeight = Math.min(440, panel.scrollHeight + (panel.offsetHeight - panel.clientHeight))
      const opensAbove = above >= naturalHeight || above >= below
      const maxHeight = Math.max(0, Math.min(440, Math.floor(opensAbove ? above : below)))
      const left = Math.max(inset + width / 2, Math.min(innerWidth - inset - width / 2, x))
      const top = opensAbove ? y - gap - Math.min(naturalHeight, maxHeight) : y + gap
      setPosition(current => current.ready && current.left === left && current.top === top && current.maxHeight === maxHeight
        ? current : { left, top, maxHeight, ready: true })
    }
    measure()
    window.addEventListener('resize', measure); window.addEventListener('scroll', measure, true)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (ref.current) observer?.observe(ref.current)
    if (preview.target.ownerSVGElement) observer?.observe(preview.target.ownerSVGElement)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); observer?.disconnect() }
  }, [preview, title, text])
  return createPortal(
    <div ref={ref} role="tooltip" id={id} className="home-leaf-preview kt-vine-preview" data-preview-kind={preview.kind}
      style={{ left: position.left, top: position.top, maxHeight: position.ready ? position.maxHeight : undefined, visibility: position.ready ? 'visible' : 'hidden' }} onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <strong><NotePreviewMarkdown text={title} inline /></strong>
      {text && <div className="home-leaf-preview-content"><NotePreviewMarkdown text={text} /></div>}
      <span className="home-leaf-preview-hint">{preview.kind === 'group' ? '点击藤茎，查看这组的全部联系' : '点击小叶子，查看依据与两端笔记'}</span>
    </div>, document.body,
  )
}

export const TreeVines = memo(function TreeVines({ relations, selectedId, onRelation, zoom, courseGeometry, viewKey, locatedRelationId, onLocatedRoute, stemHitRange, stemHitWidth, leafExclusions, layout = 'row' }: {
  relations: TreeRelation[]
  selectedId?: string; onRelation: (relation: TreeRelation) => void; zoom: number
  courseGeometry: ReadonlyMap<string, VineCourseGeometry>; viewKey?: string
  locatedRelationId?: string; onLocatedRoute?: (relationId: string, points: Point[]) => void
  stemHitRange?: [number, number]
  stemHitWidth?: number
  leafExclusions?: VineExclusionZone[]
  layout?: 'row' | 'triangle' | 'grove'
}) {
  const groups = useMemo(() => groupForestVines(relations), [relations])
  const relationMap = useMemo(() => new Map(groups.flatMap(group => group.relations.map(relation => [relation.id, relation] as const))), [groups])
  const [openGroup, setOpenGroup] = useState<string>()
  const [preview, setPreview] = useState<Preview>()
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const keep = () => clearTimeout(timeout.current)
  const dismiss = () => { keep(); setPreview(undefined) }
  const leave = () => { keep(); timeout.current = setTimeout(() => setPreview(undefined), 180) }
  const previewId = `vine-preview-${useId().replace(/:/g, '')}`
  useEffect(() => () => clearTimeout(timeout.current), [])
  useEffect(() => { setPreview(undefined) }, [viewKey, zoom])
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [])
  const exclusions = useMemo<VineExclusionZone[]>(() => [
    ...(leafExclusions ?? []),
    ...[...courseGeometry.values()].filter(course => 'canopy' in course).flatMap(course => {
      const scale = course.scale ?? 1
      return [
        { rect: { x: course.x - 350 * scale, y: course.y - 85 * scale, width: 700 * scale, height: 170 * scale } },
        // Sample the same primary and secondary limbs as CourseCanopy's transparent notebook targets.
        ...course.canopy.items.flatMap(item => {
          const pivot = item.branch.primary.curves[0][0].y
          return item.branch.limbs.filter(limb => limb.level < 3).flatMap(limb => {
            const steps = limb.level === 1 ? 6 : 3
            return Array.from({ length: steps + 1 }, (_, index) => {
              const point = pointAt(limb.curves, index / steps)
              const y = pivot + (point.y - pivot) * (item.scaleY ?? 1)
              return { center: { x: course.x + point.x * scale, y: course.y + y * scale }, radius: (layout === 'grove' ? 54 : 21) * scale }
            })
          })
        }),
        ...[110, 175, 240, 305].map(height => ({
          center: { x: course.x, y: course.y - height * scale }, radius: 39 * scale,
        })),
      ]
    }),
  ], [leafExclusions, courseGeometry, layout])
  const { inputs, flowByRelation, routeMap, leafIdByRecord } = useMemo(() => {
    const result: VineInput[] = []
    const flows = new Map<string, VineFlow>()
    const leafIds = new Map<string, string>()
    const anchors = new Map<string, { a: VineCourseGeometry; b: VineCourseGeometry; first: Point; second: Point }>()
    for (const group of groups) {
      const anchorSlot = stableHash(group.id) % 4
      const a = courseGeometry.get(group.courses[0]), b = courseGeometry.get(group.courses[1])
      if (!a || !b) continue
      const first = branchAnchor(a, group.notebooks[0], anchorSlot), second = branchAnchor(b, group.notebooks[1], anchorSlot)
      if (!first || !second || Math.hypot(second.x - first.x, second.y - first.y) < 30) continue
      anchors.set(group.id, { a, b, first, second })
    }
    const plans = selectVineGroups(groups, new Set(anchors.keys()), locatedRelationId, (primary, other) => {
      const main = anchors.get(primary.id)!
      const side = anchors.get(other.id)!
      const gapA = side.first.y - main.first.y
      const gapB = side.second.y - main.second.y
      // Two routes need separate corridors, with the same vertical order at both ends.
      return gapA * gapB >= 0 && Math.abs(gapA + gapB) >= 190
        && Math.min(Math.abs(side.first.x - side.second.x), Math.abs(main.first.x - main.second.x)) >= 360
    })
    const usedSlots = new Map<string, Set<number>>()
    function graft(course: VineCourseGeometry, notebookId: string, groupId: string, fallback: Point) {
      const preferred = stableHash(groupId) % 4
      const used = usedSlots.get(notebookId) ?? new Set<number>()
      const slot = [preferred, 3, 1, 2, 0].find(value => !used.has(value)) ?? preferred
      used.add(slot)
      usedSlots.set(notebookId, used)
      return slot === preferred ? fallback : branchAnchor(course, notebookId, slot) ?? fallback
    }
    for (const plan of plans) {
      const { group, id, order, links } = plan
      const anchor = anchors.get(group.id)!
      const { a, b } = anchor
      let first = graft(a, group.notebooks[0], id, anchor.first)
      let second = graft(b, group.notebooks[1], id, anchor.second)
      if (Math.hypot(second.x - first.x, second.y - first.y) < 30) {
        first = anchor.first
        second = anchor.second
      }
      const forward = first.x <= second.x
      const start = forward ? first : second, end = forward ? second : first
      const left = forward ? a : b, right = forward ? b : a
      let midpoint: Point | undefined
      let crossing: Point | undefined
      if (layout === 'grove' && Math.abs(left.y - right.y) > 320) {
        // The lower trunk is centred on a gap between two upper root beds.
        const lower = left.y > right.y ? left : right
        const upper = left === lower ? right : left
        crossing = { x: lower.x + Math.sign(upper.x - lower.x) * (85 + order * 95), y: upper.y }
      } else if (layout === 'triangle') {
        const upper = [...courseGeometry.values()].find(course => course.x > start.x + 30 && course.x < end.x - 30
          && course.y < Math.min(left.y, right.y) - 30)
        if (upper) midpoint = { x: upper.x, y: upper.y + 48 + order * 16 }
      }
      const startCourseId = group.courses[forward ? 0 : 1]
      const relationIds = links.map(({ records }) => {
        const leaf = records[0]
        for (const row of records) leafIds.set(row.id, leaf.id)
        flows.set(leaf.id, { reverse: leaf.source_course_id !== startCourseId })
        return leaf.id
      })
      result.push({ id, order, start, end, midpoint, crossing, staggered: layout === 'grove', routeExclusions: exclusions, relationIds,
        leafRange: 'canopy' in a && 'canopy' in b ? [.13, .87] : undefined, stemHitRange })
    }
    return { inputs: result, flowByRelation: flows, routeMap: new Map(plans.map(plan => [plan.id, plan])), leafIdByRecord: leafIds }
  }, [groups, courseGeometry, stemHitRange, layout, exclusions, locatedRelationId])
  const reportLocatedRoute = useCallback((_leafId: string, points: Point[]) => {
    if (locatedRelationId) onLocatedRoute?.(locatedRelationId, points)
  }, [locatedRelationId, onLocatedRoute])
  const groupTitle = (group: VineGroup) => {
    const first = group.relations[0]
    const names = first.source_course_id === group.courses[0]
      ? [first.source_course_name, first.target_course_name] : [first.target_course_name, first.source_course_name]
    return `${names[0] ?? group.courses[0]}与${names[1] ?? group.courses[1]}`
  }
  const sourceTitle = (relation: TreeRelation) => relation.source_section_title ?? relation.source_title
  const targetTitle = (relation: TreeRelation) => relation.target_section_title ?? relation.target_title
  const relationTitle = (relation: TreeRelation) => `查看${sourceTitle(relation)}与${targetTitle(relation)}的${relation.origin === 'ai' ? '模型推断关联' : '手动关联'}`
  const activate = (id: string) => { const relation = relationMap.get(id); if (relation) { dismiss(); setOpenGroup(undefined); onRelation(relation) } }
  const currentGroup = openGroup ? routeMap.get(openGroup) : undefined
  const relationshipRows = (rows: TreeRelation[]) => <div className="forest-relation-list">
    {rows.map(relation => <button key={relation.id} onClick={() => activate(relation.id)} className={relation.id === selectedId ? 'kt-vine-list-selected' : undefined}>
      <strong><NotePreviewMarkdown text={sourceTitle(relation)} inline /> <span aria-hidden="true">{relationArrow(relation.relation_type)}</span> <NotePreviewMarkdown text={targetTitle(relation)} inline /></strong>{' '}<small>{relation.origin === 'ai' ? '模型推断' : '手动关联'}</small>
    </button>)}
  </div>
  const previewRelation = preview?.kind === 'relation' ? relationMap.get(preview.id) : undefined
  const previewGroup = preview?.kind === 'group' ? routeMap.get(preview.id) : undefined
  return <g className="kt-vines">
    <VineLayer groups={inputs} flowByRelation={flowByRelation} leafIdByRecord={leafIdByRecord} screenScale={zoom} leafExclusions={exclusions} stemHitWidth={stemHitWidth}
      selectedRelationId={selectedId ? leafIdByRecord.get(selectedId) : undefined} selectedGroupId={openGroup}
      locatedRelationId={locatedRelationId ? leafIdByRecord.get(locatedRelationId) : undefined} onLocatedRoute={reportLocatedRoute}
      groupMembers={id => routeMap.get(id)!.links.flatMap(link => link.records.map(row => row.id)).join('|')}
      groupLabel={id => {
        const plan = routeMap.get(id)!
        const first = plan.links[0].records[0]
        return `查看${groupTitle(plan.group)}的${plan.allLinks.length}条知识联系，${first.source_title}与${first.target_title}`
      }}
      relationLabel={id => relationTitle(relationMap.get(id)!)} previewId={previewId} previewItemId={preview?.id}
      onPreview={item => { if (item) { keep(); setPreview(item) } else leave() }}
      onGroup={id => { dismiss(); setOpenGroup(id) }} onRelation={activate} />
    {preview && (previewRelation || previewGroup) && <GroupPreview id={previewId} preview={preview} onEnter={keep} onLeave={leave}
      title={previewRelation ? `${sourceTitle(previewRelation)} ${relationArrow(previewRelation.relation_type)} ${targetTitle(previewRelation)}` : `${groupTitle(previewGroup!.group)}的知识联系`}
      text={previewRelation ? previewRelation.reason : `两门课程共有 ${previewGroup!.allLinks.length} 对相关知识点。点开可查看完整列表。`} />}
    {currentGroup && createPortal(<Dialog title="藤蔓上的知识联系" className="forest-relation-panel" closeLabel="关闭藤蔓分组" onClose={() => setOpenGroup(undefined)}>
      <div className="forest-relation-body">
        <p className="kt-vine-group-heading">{groupTitle(currentGroup.group)} · {currentGroup.allLinks.length} 对相关知识点</p>
        {relationshipRows(currentGroup.allLinks.flatMap(link => link.records).sort(compareRelationImportance))}
      </div>
    </Dialog>, document.body)}
  </g>
})
