/**
 * 批次 04：拖拽磁吸对齐与辅助线计算（独立实现，参考 tldraw SnapManager 交互行为）。
 */
import type { Rect } from './viewport'

export interface SnapGuide {
  axis: 'x' | 'y'
  /** 世界坐标下的对齐线位置 */
  pos: number
  /** 对齐线起止范围（世界坐标） */
  start: number
  end: number
}

export interface SnapResult {
  dx: number
  dy: number
  guides: SnapGuide[]
}

/**
 * 对拖拽选区的整体包围盒与邻近非选中节点比较左/中/右、顶/中/底边缘，
 * 每轴仅取最近的一个吸附候选，屏幕阈值按 6px / scale 换算为世界单位。
 */
export function computeSnap(
  movingBounds: Rect,
  otherRects: Rect[],
  scale: number,
  screenThresholdPx = 6,
): SnapResult {
  const threshold = screenThresholdPx / Math.max(0.2, scale)

  const movingX = [movingBounds.x, movingBounds.x + movingBounds.w / 2, movingBounds.x + movingBounds.w]
  const movingY = [movingBounds.y, movingBounds.y + movingBounds.h / 2, movingBounds.y + movingBounds.h]

  let bestDx = 0
  let minAbsDx = threshold + 0.0001
  let bestGuideX: SnapGuide | null = null

  let bestDy = 0
  let minAbsDy = threshold + 0.0001
  let bestGuideY: SnapGuide | null = null

  for (const target of otherRects) {
    const targetX = [target.x, target.x + target.w / 2, target.x + target.w]
    const targetY = [target.y, target.y + target.h / 2, target.y + target.h]

    for (const mx of movingX) {
      for (const tx of targetX) {
        const diff = tx - mx
        const abs = Math.abs(diff)
        if (abs < minAbsDx) {
          minAbsDx = abs
          bestDx = diff
          bestGuideX = {
            axis: 'x',
            pos: tx,
            start: Math.min(movingBounds.y, target.y) - 16,
            end: Math.max(movingBounds.y + movingBounds.h, target.y + target.h) + 16,
          }
        }
      }
    }

    for (const my of movingY) {
      for (const ty of targetY) {
        const diff = ty - my
        const abs = Math.abs(diff)
        if (abs < minAbsDy) {
          minAbsDy = abs
          bestDy = diff
          bestGuideY = {
            axis: 'y',
            pos: ty,
            start: Math.min(movingBounds.x, target.x) - 16,
            end: Math.max(movingBounds.x + movingBounds.w, target.x + target.w) + 16,
          }
        }
      }
    }
  }

  const guides: SnapGuide[] = []
  if (bestGuideX) guides.push(bestGuideX)
  if (bestGuideY) guides.push(bestGuideY)
  return { dx: bestDx, dy: bestDy, guides }
}
