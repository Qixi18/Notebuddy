const BOTANICAL_ASSETS = [
  '/assets/forest/trunks-atlas.webp',
  '/assets/forest/leaves-atlas.webp',
  '/assets/forest/course-garden-stone-a.png',
  '/assets/forest/course-garden-stone-b.png',
  '/assets/forest/tree-root-meadow.png',
  '/assets/forest/painted-vine.webp',
  '/assets/forest/watercolor-garden-background.png',
  '/assets/forest/sage-meadow-background.png',
]

let imagesWarmed = false
const preloadedImages: HTMLImageElement[] = []

/**
 * Decode heavy botanical PNG/WebP atlases once in the background so switching
 * between Home and Knowledge Forest paints immediately without main-thread decode stalls.
 */
export function warmBotanicalAssets(): void {
  const env = import.meta.env as { MODE?: string; VITEST?: unknown } | undefined
  if (imagesWarmed || env?.MODE === 'test' || env?.VITEST || typeof Image === 'undefined') return
  imagesWarmed = true
  for (const src of BOTANICAL_ASSETS) {
    const img = new Image()
    img.decoding = 'async'
    img.src = src
    if (typeof img.decode === 'function') {
      void img.decode().catch(() => undefined)
    }
    preloadedImages.push(img)
  }
}

export function scheduleIdleTask(task: () => void, fallbackDelayMs = 240): () => void {
  if (typeof window === 'undefined') return () => undefined
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(task, { timeout: 1200 })
    return () => win.cancelIdleCallback?.(id)
  }
  const timer = window.setTimeout(task, fallbackDelayMs)
  return () => window.clearTimeout(timer)
}
