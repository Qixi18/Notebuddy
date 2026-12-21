/**
 * 批次 04：视口变换、光标锚点缩放与 Fit View 纯函数（参考 tldraw Editor 相机行为独立实现）。
 */
export interface ViewState {
  x: number
  y: number
  scale: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface SafeInsets {
  top?: number
  right?: number
  bottom?: number
  left?: number
}

export const MIN_ZOOM = 0.35
export const MAX_ZOOM = 2.0

export function screenToWorld(localX: number, localY: number, view: ViewState): { x: number; y: number } {
  return {
    x: (localX - view.x) / view.scale,
    y: (localY - view.y) / view.scale,
  }
}

export function worldToScreen(worldX: number, worldY: number, view: ViewState): { x: number; y: number } {
  return {
    x: worldX * view.scale + view.x,
    y: worldY * view.scale + view.y,
  }
}

/** 以画布局部坐标 (localX, localY) 为锚点缩放，保证光标下世界点零漂移 */
export function zoomAtPoint(
  view: ViewState,
  localX: number,
  localY: number,
  nextScaleRaw: number,
  minScale = MIN_ZOOM,
  maxScale = MAX_ZOOM,
): ViewState {
  const nextScale = Math.min(maxScale, Math.max(minScale, Number(nextScaleRaw.toFixed(4))))
  const world = screenToWorld(localX, localY, view)
  return {
    x: localX - world.x * nextScale,
    y: localY - world.y * nextScale,
    scale: nextScale,
  }
}

/** 计算矩形并集包围盒 */
export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const r of rects) {
    if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.w) || !Number.isFinite(r.h)) continue
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.w)
    maxY = Math.max(maxY, r.y + r.h)
  }
  if (!Number.isFinite(minX)) return null
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
}

/**
 * 计算 Fit View 视口：扣除停靠抽屉/工具栏安全边距，将目标包围盒居中到净可视区。
 * 超大树允许临时低于常规 MIN_ZOOM（最低 0.15），单节点限制最大放大至 1.15 避免过分贴脸。
 */
export function computeFitView(
  rects: Rect[],
  stageWidth: number,
  stageHeight: number,
  insets: SafeInsets = {},
  padding = 40,
  maxScale = 1.25,
): ViewState | null {
  const bounds = unionRects(rects)
  if (!bounds || stageWidth <= 0 || stageHeight <= 0) return null
  const left = (insets.left ?? 0) + padding
  const right = (insets.right ?? 0) + padding
  const top = (insets.top ?? 0) + padding
  const bottom = (insets.bottom ?? 0) + padding

  const availW = Math.max(120, stageWidth - left - right)
  const availH = Math.max(120, stageHeight - top - bottom)
  const scaleX = availW / bounds.w
  const scaleY = availH / bounds.h
  const targetMax = rects.length === 1 ? Math.min(maxScale, 1.15) : maxScale
  const scale = Math.max(0.15, Math.min(targetMax, scaleX, scaleY))

  const centerWorldX = bounds.x + bounds.w / 2
  const centerWorldY = bounds.y + bounds.h / 2
  const centerScreenX = left + availW / 2
  const centerScreenY = top + availH / 2

  return {
    x: centerScreenX - centerWorldX * scale,
    y: centerScreenY - centerWorldY * scale,
    scale: Number(scale.toFixed(4)),
  }
}

/** 矩形相交测试（用于框选命中） */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y
}
