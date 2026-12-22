import { memo, useMemo } from 'react'
import type { TreeRelation } from '../forest/types'
import { relationLabels } from '../forest/types'
import type { CourseCanopy } from './courseCanopyGeometry'
import { pointAt } from './naturalBranchGeometry'
import type { BotanicalCalloutLayout } from './botanicalCalloutLayout'
import { TreeAction } from './TreeAction'
import type { Point } from './treeGeometry'

type ShortVineItem = {
  relation: TreeRelation
  side: -1 | 1
  start: Point
  end: Point
  path: string
  leaves: Array<{ x: number; y: number; angle: number }>
  targetCourseId: string
  targetCourseName: string
  targetLabel: string
  displayLabel: string
  targetBlockId?: string | null
  direction: 'out' | 'in'
  pillX: number
  pillY: number
  pillWidth: number
}

function truncateText(text: string | null | undefined, maxChars: number): string {
  const glyphs = Array.from((text ?? '').trim())
  if (glyphs.length <= maxChars) return glyphs.join('')
  return `${glyphs.slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function cubicAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t
  return {
    x: u ** 3 * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t ** 3 * p3.x,
    y: u ** 3 * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t ** 3 * p3.y,
  }
}

function findBranchVineOrigin(canopy: CourseCanopy, notebookId: string): Point | undefined {
  const branchItem = canopy.items.find(item => item.book.id === notebookId)
  if (!branchItem) return undefined
  const sample = pointAt(branchItem.branch.primary.curves, 0.24)
  const pivot = branchItem.branch.primary.curves[0][0].y
  const scaleY = branchItem.scaleY ?? 1
  return { x: sample.x, y: pivot + (sample.y - pivot) * scaleY }
}

/**
 * Renders organic short watercolor vines (~65–85px) sprouting gently from the lower branch
 * with 2–3 tiny tender green vine leaves and a translucent sage-glow jump pill.
 */
export const SingleTreeVines = memo(function SingleTreeVines({
  courseId,
  treeX,
  treeY,
  canopy,
  callouts,
  relations,
  selectedId,
  locatedRelationId,
  onJumpToCourse,
  onRelation,
}: {
  courseId: string
  treeX: number
  treeY: number
  canopy: CourseCanopy
  callouts: BotanicalCalloutLayout
  relations: TreeRelation[]
  selectedId?: string
  locatedRelationId?: string
  onJumpToCourse?: (targetCourseId: string, relation: TreeRelation, targetBlockId?: string | null) => void
  onRelation: (relation: TreeRelation) => void
}) {
  const vines = useMemo<ShortVineItem[]>(() => {
    const relevant = relations.filter(
      relation =>
        relation.source_course_id !== relation.target_course_id &&
        (relation.source_course_id === courseId || relation.target_course_id === courseId),
    )
    if (!relevant.length) return []

    // Find the lowest branch-base card bottom on each side so short vines sprout cleanly below it.
    const lowestBranchBottom = (side: -1 | 1) => {
      const sameSide = callouts.branchLabels.filter(b => b.side === side)
      if (!sameSide.length) return -130
      return Math.max(...sameSide.map(b => b.y + 28))
    }

    // Deduplicate to at most 2 distinct compact vines per side to keep the tree calm and uncluttered.
    let leftSlot = 0
    let rightSlot = 0
    const MAX_PER_SIDE = 2

    const items: ShortVineItem[] = []
    for (const relation of relevant) {
      const isSource = relation.source_course_id === courseId
      const localNotebookId = isSource ? relation.source_notebook_id : relation.target_notebook_id
      const targetCourseId = isSource ? relation.target_course_id : relation.source_course_id
      const targetCourseName = (isSource ? relation.target_course_name : relation.source_course_name)?.trim() || targetCourseId
      const targetNodeTitle = isSource
        ? (relation.target_section_title || relation.target_title)
        : (relation.source_section_title || relation.source_title)
      const targetBlockId = isSource ? relation.target_block_id : relation.source_block_id

      const origin = findBranchVineOrigin(canopy, localNotebookId) ?? { x: 24, y: -110 }
      const side: -1 | 1 = origin.x < -8 ? -1 : 1
      if ((side < 0 ? leftSlot : rightSlot) >= MAX_PER_SIDE) continue
      const slot = side < 0 ? leftSlot++ : rightSlot++

      const clearanceY = lowestBranchBottom(side)
      const startY = Math.max(origin.y + 16, clearanceY - 6) + slot * 12
      const start = { x: side * 24, y: Math.min(-34, startY) }
      const endY = Math.min(-68, Math.max(clearanceY + 32, start.y + 32)) + slot * 44
      const end = { x: start.x + side * (78 + slot * 10), y: endY }
      const ctrl1 = { x: start.x + side * 26, y: start.y + 12 }
      const ctrl2 = { x: end.x - side * 26, y: end.y - 4 }
      const path = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${ctrl1.x.toFixed(1)} ${ctrl1.y.toFixed(1)}, ${ctrl2.x.toFixed(1)} ${ctrl2.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`

      const leaves = [0.34, 0.62, 0.82].map((t, idx) => {
        const pt = cubicAt(start, ctrl1, ctrl2, end, t)
        const angle = (side > 0 ? -38 : 218) + (idx % 2 === 0 ? -24 : 34)
        return { x: pt.x, y: pt.y, angle }
      })

      const courseLabel = truncateText(targetCourseName, 5)
      const topic = truncateText(targetNodeTitle, 12 - Array.from(courseLabel).length)
      const labelText = `${courseLabel} · ${topic}`
      const pillWidth = Math.max(150, (Array.from(courseLabel).length + Array.from(topic).length) * 15 + 56)
      const pillX = side < 0 ? end.x - pillWidth - 4 : end.x + 4

      items.push({
        relation,
        side,
        start,
        end,
        path,
        leaves,
        targetCourseId,
        targetCourseName,
        targetLabel: targetNodeTitle || labelText,
        displayLabel: labelText,
        targetBlockId,
        direction: isSource ? 'out' : 'in',
        pillX,
        pillY: end.y - 17,
        pillWidth,
      })
    }
    return items
  }, [relations, courseId, canopy, callouts.branchLabels])

  if (!vines.length) return null

  return (
    <g
      className="kt-single-tree-vines"
      transform={`translate(${treeX},${treeY})`}
      aria-label="当前课程的跨课藤蔓"
    >
      {vines.map(vine => {
        const active = vine.relation.id === selectedId || vine.relation.id === locatedRelationId
        const arrow = vine.direction === 'out' ? '↗' : '↙'
        return (
          <g
            key={vine.relation.id}
            className={`kt-short-vine${active ? ' is-active' : ''}`}
            data-relation-id={vine.relation.id}
          >
            <path className="kt-short-vine-stem" d={vine.path} fill="none" />
            {vine.leaves.map((leaf, idx) => (
              <path
                key={idx}
                className="kt-short-vine-leaf"
                d="M 0 0 Q 5 -5 10 0 Q 5 5 0 0 Z"
                transform={`translate(${leaf.x.toFixed(1)},${leaf.y.toFixed(1)}) rotate(${leaf.angle})`}
              />
            ))}
            <TreeAction
              className="kt-short-vine-pill-action"
              label={`跳转到关联课程 ${vine.targetCourseName}：${vine.targetLabel}（${relationLabels[vine.relation.relation_type]}）`}
              onActivate={() => {
                if (onJumpToCourse) onJumpToCourse(vine.targetCourseId, vine.relation, vine.targetBlockId)
                else onRelation(vine.relation)
              }}
            >
              <title>{`${relationLabels[vine.relation.relation_type]}：${vine.targetCourseName} · ${vine.targetLabel}（点击跳转）`}</title>
              <rect
                className="kt-short-vine-pill"
                x={vine.pillX}
                y={vine.pillY}
                width={vine.pillWidth}
                height="34"
                rx="10"
              />
              <text
                className="kt-short-vine-text"
                x={vine.pillX + 12}
                y={vine.pillY + 17}
                dominantBaseline="central"
              >
                {`${arrow} ${vine.displayLabel}`}
              </text>
            </TreeAction>
          </g>
        )
      })}
    </g>
  )
})
