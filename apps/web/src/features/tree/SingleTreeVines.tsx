import { memo, useMemo } from 'react'
import type { TreeRelation } from '../forest/types'
import { relationLabels } from '../forest/types'
import type { CourseCanopy } from './courseCanopyGeometry'
import { canopyLeafCenter } from './courseCanopyGeometry'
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
  targetCourseId: string
  targetCourseName: string
  targetLabel: string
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

function findLocalAnchor(
  canopy: CourseCanopy,
  notebookId: string,
  blockId?: string | null,
): Point | undefined {
  if (blockId) {
    for (const item of canopy.items) {
      if (item.book.id !== notebookId) continue
      const match = item.leaves.find(
        leaf => leaf.section.id === blockId || leaf.section.block_id === blockId,
      )
      if (match) return canopyLeafCenter(match)
    }
  }
  const branchItem = canopy.items.find(item => item.book.id === notebookId)
  if (!branchItem) return undefined
  const sample = pointAt(branchItem.branch.primary.curves, 0.72)
  const pivot = branchItem.branch.primary.curves[0][0].y
  const scaleY = branchItem.scaleY ?? 1
  return { x: sample.x, y: pivot + (sample.y - pivot) * scaleY }
}

/**
 * Renders delicate short botanical vines extending from the currently focused tree
 * into the clean lower-side margin below the callout column, with lightweight jump pills
 * so vines never slice across knowledge-point labels or leave the viewport.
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

    // Find the lowest callout Y on each side so short vines gracefully droop into
    // the open breathing room below the text columns without crossing labels.
    const lowestLeftY = Math.max(
      -96,
      ...callouts.leafCallouts.filter(c => c.side === -1).map(c => c.labelY),
      ...callouts.branchLabels.filter(b => b.side === -1).map(b => b.y),
    )
    const lowestRightY = Math.max(
      -96,
      ...callouts.leafCallouts.filter(c => c.side === 1).map(c => c.labelY),
      ...callouts.branchLabels.filter(b => b.side === 1).map(b => b.y),
    )

    let leftSlot = 0
    let rightSlot = 0
    const MAX_PER_SIDE = 3

    const items: ShortVineItem[] = []
    for (const relation of relevant) {
      const isSource = relation.source_course_id === courseId
      const localNotebookId = isSource ? relation.source_notebook_id : relation.target_notebook_id
      const localBlockId = isSource ? relation.source_block_id : relation.target_block_id
      const targetCourseId = isSource ? relation.target_course_id : relation.source_course_id
      const targetCourseName = isSource ? relation.target_course_name : relation.source_course_name
      const targetNodeTitle = isSource
        ? (relation.target_section_title || relation.target_title)
        : (relation.source_section_title || relation.source_title)
      const targetBlockId = isSource ? relation.target_block_id : relation.source_block_id

      const anchor = findLocalAnchor(canopy, localNotebookId, localBlockId) ?? {
        x: items.length % 2 === 0 ? -90 : 90,
        y: -160,
      }
      const side: -1 | 1 = anchor.x < 0 ? -1 : 1
      if ((side < 0 ? leftSlot : rightSlot) >= MAX_PER_SIDE) continue
      const slot = side < 0 ? leftSlot++ : rightSlot++
      const sideBottom = Math.min(-24, (side < 0 ? lowestLeftY : lowestRightY) + 34)
      const baseY = sideBottom + slot * 36

      const start = { x: anchor.x * 0.72 + side * 12, y: Math.max(anchor.y, -220) }
      const endX = side < 0 ? callouts.leftColumnX + 20 : callouts.rightColumnX - 20
      const endY = baseY
      const ctrl1 = { x: start.x + side * 24, y: start.y + 42 }
      const ctrl2 = { x: endX - side * 44, y: endY - 8 }
      const path = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${ctrl1.x.toFixed(1)} ${ctrl1.y.toFixed(1)}, ${ctrl2.x.toFixed(1)} ${ctrl2.y.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`

      const labelText = `${truncateText(targetCourseName, 6)} · ${truncateText(targetNodeTitle, 8)}`
      const pillWidth = Math.max(128, Math.min(210, Array.from(labelText).length * 11.5 + 34))
      const pillX = side < 0 ? endX - pillWidth - 6 : endX + 6

      items.push({
        relation,
        side,
        start,
        end: { x: endX, y: endY },
        path,
        targetCourseId,
        targetCourseName,
        targetLabel: labelText,
        targetBlockId,
        direction: isSource ? 'out' : 'in',
        pillX,
        pillY: endY - 14,
        pillWidth,
      })
    }
    return items
  }, [relations, courseId, canopy, callouts])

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
            <circle className="kt-short-vine-dot" cx={vine.start.x} cy={vine.start.y} r="2.8" />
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
                height="28"
                rx="14"
              />
              <text
                className="kt-short-vine-text"
                x={vine.pillX + 12}
                y={vine.pillY + 14}
                dominantBaseline="central"
              >
                {`${arrow} ${vine.targetLabel}`}
              </text>
            </TreeAction>
          </g>
        )
      })}
    </g>
  )
})
