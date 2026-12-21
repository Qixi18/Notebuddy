import type { NotebookRead } from '../../types'
import type { CourseCanopy } from './courseCanopyGeometry'
import { canopyLeafCenter } from './courseCanopyGeometry'
import { pointAt } from './naturalBranchGeometry'
import type { KnowledgeLeaf, Point } from './treeGeometry'

export type BranchLabelLayout = {
  book: NotebookRead
  x: number
  y: number
  side: -1 | 1
  textAnchor: 'start' | 'end'
  anchorPoint: Point
  displayTitle: string
  index: number
}

export type LeafCalloutLayout = {
  book: NotebookRead
  leaf: KnowledgeLeaf
  side: -1 | 1
  textAnchor: 'start' | 'end'
  dot: Point
  labelX: number
  labelY: number
  leaderPath: string
  displayTitle: string
}

export type BotanicalCalloutLayout = {
  branchLabels: BranchLabelLayout[]
  leafCallouts: LeafCalloutLayout[]
  bounds: { x: number; y: number; width: number; height: number }
  leftColumnX: number
  rightColumnX: number
}

const MIN_ROW_GAP = 27

function truncateLabel(text: string, maxChars: number): string {
  const glyphs = Array.from(text.trim())
  if (glyphs.length <= maxChars) return glyphs.join('')
  return `${glyphs.slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function estimateTextWidth(text: string, charPx: number): number {
  let width = 0
  for (const ch of Array.from(text)) {
    width += ch.charCodeAt(0) > 127 ? charPx : charPx * 0.58
  }
  return Math.ceil(width) + 14
}

function resolveVerticalCollisions<T extends { idealY: number }>(
  items: T[],
  minGap: number,
  topLimit: number,
  bottomLimit: number,
): Array<T & { y: number }> {
  if (!items.length) return []
  const sorted = [...items].sort((a, b) => a.idealY - b.idealY)
  const ys = sorted.map(item => Math.max(topLimit, Math.min(bottomLimit, item.idealY)))

  for (let i = 1; i < ys.length; i += 1) {
    if (ys[i] - ys[i - 1] < minGap) {
      ys[i] = ys[i - 1] + minGap
    }
  }

  const overflow = ys[ys.length - 1] - bottomLimit
  if (overflow > 0) {
    ys[ys.length - 1] -= overflow
    for (let i = ys.length - 2; i >= 0; i -= 1) {
      if (ys[i + 1] - ys[i] < minGap) {
        ys[i] = ys[i + 1] - minGap
      }
    }
  }

  const idealMean = sorted.reduce((sum, item) => sum + item.idealY, 0) / sorted.length
  const actualMean = ys.reduce((sum, value) => sum + value, 0) / ys.length
  const shift = idealMean - actualMean
  const maxUp = ys[0] - topLimit
  const maxDown = bottomLimit - ys[ys.length - 1]
  const applied = shift < 0 ? -Math.min(-shift, Math.max(0, maxUp)) : Math.min(shift, Math.max(0, maxDown))

  return sorted.map((item, index) => ({ ...item, y: ys[index] + applied }))
}

/**
 * Computes botanical field-guide typography positions for a single focused tree:
 * - Each notebook (branch) is assigned cleanly to the left or right outer margin based on its canopy side
 *   so its leaves never cross the trunk to the opposite side.
 * - Level 2 (Branch = Notebook): frameless forest-green heading placed cleanly above its leaf cluster
 *   in the outer margin with a delicate dotted pointer to the primary limb.
 * - Level 3 (Leaf = Knowledge point): frameless outer-margin callouts with hairline leaders.
 */
export function computeBotanicalCalloutLayout(canopy: CourseCanopy): BotanicalCalloutLayout {
  const { items, bounds } = canopy
  const leftColumnX = Math.min(bounds.x - 28, -248)
  const rightColumnX = Math.max(bounds.x + bounds.width + 28, 248)

  // Group canopy items by notebook so every notebook has a consistent side.
  const bookGroups = new Map<
    string,
    {
      book: NotebookRead
      index: number
      anchorPoint: Point
      leaves: KnowledgeLeaf[]
      side: -1 | 1
    }
  >()

  let bookOrder = 0
  for (const item of items) {
    const existing = bookGroups.get(item.book.id)
    if (existing) {
      existing.leaves.push(...item.leaves)
      continue
    }
    const index = bookOrder++
    const pivot = item.branch.primary.curves[0][0].y
    const scaleY = item.scaleY ?? 1
    const sample = pointAt(item.branch.primary.curves, 0.58)
    const anchorPoint = {
      x: sample.x,
      y: pivot + (sample.y - pivot) * scaleY,
    }
    const leafMeanX = item.leaves.length
      ? item.leaves.reduce((sum, leaf) => sum + canopyLeafCenter(leaf).x, 0) / item.leaves.length
      : anchorPoint.x
    const side: -1 | 1 = leafMeanX < -4 ? -1 : leafMeanX > 4 ? 1 : index % 2 === 0 ? -1 : 1
    bookGroups.set(item.book.id, {
      book: item.book,
      index,
      anchorPoint,
      leaves: [...item.leaves],
      side,
    })
  }

  type ColumnRow =
    | {
        kind: 'branch'
        book: NotebookRead
        index: number
        anchorPoint: Point
        side: -1 | 1
        idealY: number
        displayTitle: string
      }
    | {
        kind: 'leaf'
        book: NotebookRead
        leaf: KnowledgeLeaf
        dot: Point
        side: -1 | 1
        idealY: number
        displayTitle: string
      }

  const leftRows: ColumnRow[] = []
  const rightRows: ColumnRow[] = []

  for (const group of bookGroups.values()) {
    const target = group.side < 0 ? leftRows : rightRows
    const leafCenters = group.leaves.map(leaf => ({
      leaf,
      center: canopyLeafCenter(leaf),
    }))
    const topLeafY = leafCenters.length
      ? Math.min(...leafCenters.map(entry => entry.center.y))
      : group.anchorPoint.y

    // Place the notebook heading just above its own leaves in the same outer column
    // so it never overlaps leaves or branches and visually groups its knowledge points.
    target.push({
      kind: 'branch',
      book: group.book,
      index: group.index,
      anchorPoint: group.anchorPoint,
      side: group.side,
      idealY: topLeafY - 30,
      displayTitle: truncateLabel(group.book.title, 15),
    })

    for (const { leaf, center } of leafCenters) {
      target.push({
        kind: 'leaf',
        book: group.book,
        leaf,
        dot: {
          x: center.x + group.side * 14,
          y: center.y,
        },
        side: group.side,
        idealY: center.y,
        displayTitle: truncateLabel(leaf.section.title, 15),
      })
    }
  }

  const topLimit = Math.min(bounds.y - 36, -540)
  const bottomLimit = -48

  const placedLeft = resolveVerticalCollisions(leftRows, MIN_ROW_GAP, topLimit, bottomLimit)
  const placedRight = resolveVerticalCollisions(rightRows, MIN_ROW_GAP, topLimit, bottomLimit)

  const branchLabels: BranchLabelLayout[] = []
  const leafCallouts: LeafCalloutLayout[] = []

  for (const row of [...placedLeft, ...placedRight]) {
    const columnX = row.side < 0 ? leftColumnX : rightColumnX
    if (row.kind === 'branch') {
      branchLabels.push({
        book: row.book,
        x: columnX,
        y: row.y,
        side: row.side,
        textAnchor: row.side < 0 ? 'end' : 'start',
        anchorPoint: row.anchorPoint,
        displayTitle: row.displayTitle,
        index: row.index,
      })
    } else {
      const lineEndX = columnX - row.side * 8
      const horizontalSpan = Math.abs(lineEndX - row.dot.x)
      const elbowOffset = Math.min(24, Math.max(10, horizontalSpan * 0.22))
      const elbowX =
        row.side < 0
          ? Math.max(lineEndX + 10, row.dot.x - elbowOffset)
          : Math.min(lineEndX - 10, row.dot.x + elbowOffset)
      const leaderPath = `M ${row.dot.x.toFixed(1)} ${row.dot.y.toFixed(1)} L ${elbowX.toFixed(1)} ${row.y.toFixed(1)} L ${lineEndX.toFixed(1)} ${row.y.toFixed(1)}`
      leafCallouts.push({
        book: row.book,
        leaf: row.leaf,
        side: row.side,
        textAnchor: row.side < 0 ? 'end' : 'start',
        dot: row.dot,
        labelX: columnX,
        labelY: row.y,
        leaderPath,
        displayTitle: row.displayTitle,
      })
    }
  }

  let minX = bounds.x
  let maxX = bounds.x + bounds.width
  let minY = bounds.y - 26
  let maxY = bounds.y + bounds.height

  for (const row of placedLeft) {
    const w = estimateTextWidth(row.displayTitle, row.kind === 'branch' ? 15.5 : 14)
    minX = Math.min(minX, leftColumnX - w)
    minY = Math.min(minY, row.y - 24)
    maxY = Math.max(maxY, row.y + 24)
  }
  for (const row of placedRight) {
    const w = estimateTextWidth(row.displayTitle, row.kind === 'branch' ? 15.5 : 14)
    maxX = Math.max(maxX, rightColumnX + w)
    minY = Math.min(minY, row.y - 24)
    maxY = Math.max(maxY, row.y + 24)
  }

  return {
    branchLabels,
    leafCallouts,
    bounds: {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    },
    leftColumnX,
    rightColumnX,
  }
}
