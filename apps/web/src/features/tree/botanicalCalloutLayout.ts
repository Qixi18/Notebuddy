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
  prefixLabel: string
  subtitle: string
  index: number
  leafCount: number
  width: number
}

export type LeafCalloutLayout = {
  book: NotebookRead
  leaf: KnowledgeLeaf
  side: -1 | 1
  textAnchor: 'start' | 'end'
  dot: Point
  tip: Point
  labelX: number
  labelY: number
  statusDotX: number
  hitRect: Rect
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

type Rect = { x: number; y: number; width: number; height: number }

const CHINESE_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

function notebookOrdinal(index: number): string {
  return index < CHINESE_NUMERALS.length ? `笔记${CHINESE_NUMERALS[index]}` : `笔记${index + 1}`
}

function truncateLabel(text: string, maxChars: number): string {
  const glyphs = Array.from(text.trim())
  if (glyphs.length <= maxChars) return glyphs.join('')
  return `${glyphs.slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function estimateTextWidth(text: string, charPx: number): number {
  let width = 0
  for (const ch of Array.from(text)) {
    width += ch.charCodeAt(0) > 127 ? charPx : charPx * 0.56
  }
  return Math.ceil(width)
}

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  )
}

function overlapArea(a: Rect, b: Rect): number {
  const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const oy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return ox * oy
}

/**
 * Scheme B (Natural leaf-proximity radial layout):
 * - Level 2 (Branch = Notebook): anchored near each primary branch's lower fork base
 *   with a serif title ("笔记一 · 矩阵基础") and leaf count subtitle.
 * - Level 3 (Leaf = Knowledge point): positioned organically around the outer rim of each leaf
 *   at R = 20–36px via a gentle curved quadratic Bezier leader + 2px micro-dot, forming a
 *   natural botanical halo around the crown without rigid vertical walls.
 */
export function computeBotanicalCalloutLayout(canopy: CourseCanopy): BotanicalCalloutLayout {
  const { items, bounds } = canopy
  const trunkObstacle: Rect = { x: -34, y: -210, width: 68, height: 225 }

  // Gather all leaf obstacles so text never sits on top of watercolor leaves.
  const allLeaves: Array<{ book: NotebookRead; leaf: KnowledgeLeaf; center: Point; id: string }> = []
  const leafObstacles: Array<{ id: string; rect: Rect }> = []
  for (const item of items) {
    for (const leaf of item.leaves) {
      const center = canopyLeafCenter(leaf)
      allLeaves.push({ book: item.book, leaf, center, id: leaf.section.id })
      leafObstacles.push({
        id: leaf.section.id,
        rect: { x: center.x - 32, y: center.y - 32, width: 64, height: 64 },
      })
    }
  }

  // Group items by notebook and compute primary branch base anchors.
  const bookMap = new Map<
    string,
    {
      book: NotebookRead
      index: number
      basePoint: Point
      midPoint: Point
      leaves: KnowledgeLeaf[]
      side: -1 | 1
    }
  >()
  let bookOrder = 0
  for (const item of items) {
    const existing = bookMap.get(item.book.id)
    if (existing) {
      existing.leaves.push(...item.leaves)
      continue
    }
    const index = bookOrder++
    const pivot = item.branch.primary.curves[0][0].y
    const scaleY = item.scaleY ?? 1
    const baseSample = pointAt(item.branch.primary.curves, 0.28)
    const midSample = pointAt(item.branch.primary.curves, 0.52)
    const basePoint = { x: baseSample.x, y: pivot + (baseSample.y - pivot) * scaleY }
    const midPoint = { x: midSample.x, y: pivot + (midSample.y - pivot) * scaleY }
    const leafMeanX = item.leaves.length
      ? item.leaves.reduce((sum, leaf) => sum + canopyLeafCenter(leaf).x, 0) / item.leaves.length
      : midPoint.x
    const side: -1 | 1 = leafMeanX < -10 ? -1 : leafMeanX > 10 ? 1 : index % 2 === 0 ? -1 : 1
    bookMap.set(item.book.id, {
      book: item.book,
      index,
      basePoint,
      midPoint,
      leaves: [...item.leaves],
      side,
    })
  }

  const occupiedRects: Rect[] = []
  const branchLabels: BranchLabelLayout[] = []

  // Place Level-2 notebook titles near each primary branch's fork base,
  // nudging cleanly outward if needed so they sit comfortably beside the wood.
  for (const group of bookMap.values()) {
    const prefixLabel = notebookOrdinal(group.index)
    const shortTitle = truncateLabel(group.book.title, 12)
    const fullDisplay = `${prefixLabel} · ${shortTitle}`
    const subtitle = `${group.leaves.length} 个知识点`
    const textWidth = Math.max(estimateTextWidth(fullDisplay, 21) + 16, 118)
    const boxHeight = 42

    const baseCandidates: Array<{ x: number; y: number; side: -1 | 1 }> = [
      { x: group.basePoint.x + group.side * 34, y: group.basePoint.y + 8, side: group.side },
      { x: group.basePoint.x + group.side * 58, y: group.basePoint.y + 22, side: group.side },
      { x: group.midPoint.x + group.side * 42, y: group.midPoint.y + 12, side: group.side },
      { x: group.basePoint.x + group.side * 78, y: group.basePoint.y + 38, side: group.side },
      { x: group.side * 126, y: -158 - group.index * 44, side: group.side },
    ]

    let chosen = baseCandidates[0]
    let chosenRect: Rect = {
      x: chosen.side < 0 ? chosen.x - textWidth : chosen.x,
      y: chosen.y - 14,
      width: textWidth,
      height: boxHeight,
    }
    let bestPenalty = Number.POSITIVE_INFINITY

    for (const candidate of baseCandidates) {
      const rect: Rect = {
        x: candidate.side < 0 ? candidate.x - textWidth : candidate.x,
        y: candidate.y - 14,
        width: textWidth,
        height: boxHeight,
      }
      let penalty = 0
      if (rectsOverlap(rect, trunkObstacle, 4)) penalty += 5000
      for (const other of occupiedRects) {
        if (rectsOverlap(rect, other, 8)) penalty += 4000 + overlapArea(rect, other) * 10
      }
      for (const leafObs of leafObstacles) {
        if (rectsOverlap(rect, leafObs.rect, 2)) penalty += 600 + overlapArea(rect, leafObs.rect) * 2
      }
      if (penalty < bestPenalty) {
        bestPenalty = penalty
        chosen = candidate
        chosenRect = rect
        if (penalty === 0) break
      }
    }

    occupiedRects.push(chosenRect)
    branchLabels.push({
      book: group.book,
      x: chosen.x,
      y: chosen.y,
      side: chosen.side,
      textAnchor: chosen.side < 0 ? 'end' : 'start',
      anchorPoint: group.basePoint,
      displayTitle: fullDisplay,
      prefixLabel,
      subtitle,
      index: group.index,
      leafCount: group.leaves.length,
      width: textWidth,
    })
  }

  // Compute canopy centroid to guide outward radial angles for every leaf.
  const canopyCenter: Point = allLeaves.length
    ? {
        x: 0,
        y: allLeaves.reduce((sum, item) => sum + item.center.y, 0) / allLeaves.length + 34,
      }
    : { x: 0, y: -300 }

  // Place outer leaves first (farther from trunk) so inner leaves adapt cleanly around them.
  const orderedLeaves = [...allLeaves].sort((a, b) => Math.abs(b.center.x) - Math.abs(a.center.x))

  const radii = [30, 40, 52, 66, 82, 92, 110]
  const angleStepsDeg = [0, -14, 14, -28, 28, -44, 44, -62, 62, -82, 82]
  const leafCallouts: LeafCalloutLayout[] = []

  for (const entry of orderedLeaves) {
    const { book, leaf, center, id } = entry
    const displayTitle = truncateLabel(leaf.section.title, 14)
    const textWidth = estimateTextWidth(displayTitle, 20) + 18
    const textHeight = 30

    // Natural outward radial angle from crown center through leaf center.
    let baseAngle = Math.atan2(center.y - canopyCenter.y, center.x - canopyCenter.x)
    // Gently bias side leaves toward horizontal-outward readability while keeping upper leaves radial.
    if (center.x < -30 && Math.abs(center.y - canopyCenter.y) < 160) {
      baseAngle = Math.PI + (center.y - canopyCenter.y) * 0.0022
    } else if (center.x > 30 && Math.abs(center.y - canopyCenter.y) < 160) {
      baseAngle = (center.y - canopyCenter.y) * 0.0022
    }

    let bestCandidate: {
      side: -1 | 1
      dot: Point
      tip: Point
      labelX: number
      labelY: number
      statusDotX: number
      rect: Rect
      penalty: number
    } | null = null

    for (const r of radii) {
      for (const deg of angleStepsDeg) {
        const theta = baseAngle + (deg * Math.PI) / 180
        const cos = Math.cos(theta)
        const sin = Math.sin(theta)
        const dot = { x: center.x + cos * 20, y: center.y + sin * 20 }
        const tip = { x: dot.x + cos * r, y: dot.y + sin * r }
        const side: -1 | 1 = cos < -0.08 ? -1 : cos > 0.08 ? 1 : center.x < 0 ? -1 : 1
        const statusDotX = tip.x + side * 9
        const labelX = tip.x + side * 18
        const labelY = tip.y
        const rect: Rect = {
          x: side < 0 ? labelX - textWidth : statusDotX - 6,
          y: labelY - textHeight / 2,
          width: textWidth + 16,
          height: textHeight,
        }

        let penalty = (r - 22) * 0.8 + Math.abs(deg) * 0.45
        if (rectsOverlap(rect, trunkObstacle, 6)) penalty += 6000
        // Keep labels above the root ground line.
        if (rect.y + rect.height > -36) penalty += 5000
        for (const other of occupiedRects) {
          if (rectsOverlap(rect, other, 5)) {
            penalty += 3500 + overlapArea(rect, other) * 12
          }
        }
        for (const leafObs of leafObstacles) {
          if (leafObs.id === id) continue
          if (rectsOverlap(rect, leafObs.rect, 2)) {
            penalty += 1400 + overlapArea(rect, leafObs.rect) * 6
          }
        }

        if (!bestCandidate || penalty < bestCandidate.penalty) {
          bestCandidate = { side, dot, tip, labelX, labelY, statusDotX, rect, penalty }
        }
        if (penalty < 10) break
      }
      if (bestCandidate && bestCandidate.penalty < 10) break
    }

    if (!bestCandidate) continue
    occupiedRects.push(bestCandidate.rect)

    // Smooth gentle upward-arching quadratic Bezier curve from leaf tip to label start.
    const midX = (bestCandidate.dot.x + bestCandidate.tip.x) / 2
    const midY = (bestCandidate.dot.y + bestCandidate.tip.y) / 2
    const dx = bestCandidate.tip.x - bestCandidate.dot.x
    const dy = bestCandidate.tip.y - bestCandidate.dot.y
    const dist = Math.hypot(dx, dy) || 1
    const arch = Math.min(9, Math.max(4, dist * 0.18))
    // Gentle upward curve normal
    const nx = -dy / dist
    const ny = dx / dist
    const sign = ny <= 0 ? 1 : -1
    const ctrlX = midX + nx * arch * sign
    const ctrlY = midY + ny * arch * sign
    const leaderPath = `M ${bestCandidate.dot.x.toFixed(1)} ${bestCandidate.dot.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${bestCandidate.tip.x.toFixed(1)} ${bestCandidate.tip.y.toFixed(1)}`

    leafCallouts.push({
      book,
      leaf,
      side: bestCandidate.side,
      textAnchor: bestCandidate.side < 0 ? 'end' : 'start',
      dot: bestCandidate.dot,
      tip: bestCandidate.tip,
      labelX: bestCandidate.labelX,
      labelY: bestCandidate.labelY,
      statusDotX: bestCandidate.statusDotX,
      hitRect: bestCandidate.rect,
      leaderPath,
      displayTitle,
    })
  }

  let minX = bounds.x
  let maxX = bounds.x + bounds.width
  let minY = bounds.y - 24
  let maxY = bounds.y + bounds.height

  for (const rect of occupiedRects) {
    minX = Math.min(minX, rect.x - 10)
    maxX = Math.max(maxX, rect.x + rect.width + 10)
    minY = Math.min(minY, rect.y - 14)
    maxY = Math.max(maxY, rect.y + rect.height + 10)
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
    leftColumnX: minX,
    rightColumnX: maxX,
  }
}


