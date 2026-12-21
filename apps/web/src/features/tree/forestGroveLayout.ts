import { TREE_SPACING, type TreePosition } from './layout'

export const FOREST_SPACING = 680
export const FOREST_LAYOUT_VERSION = 'single-radial-v7-readable'
export const FOREST_CAPTION_BOTTOM = 160
export const FOREST_ROOT_CAPTION_Y = 40
export type GroveTreePosition = TreePosition & { grove: number; captionY: number }

/** Stable physical slots form loose groves; metadata refreshes never shuffle trees. */
export function arrangeForestGroves(trees: TreePosition[], spacing = FOREST_SPACING): GroveTreePosition[] {
  const roots = trees.map(tree => {
    const slot = Math.max(0, Math.round((tree.x - 280) / TREE_SPACING))
    // Leave the gap between the first two trees for a third tree in the back.
    // Continue in alternating half-steps so appending a course never moves its neighbours.
    const step = slot === 1 ? 2 : slot === 2 ? 1 : slot
    const back = step % 2 === 1
    const drift = ((tree.seed >>> 8) % 53) - 26
    return { ...tree, grove: Math.floor(step / 6),
      x: (step + .6) * spacing + ((tree.seed >>> 4) % 71) - 35,
      y: (back ? 220 : 870) + (tree.y - 750) * .35 + drift + [20, -25, -35, 30][step % 4] }
  })
  return roots.map(tree => ({ ...tree, captionY: tree.y + FOREST_ROOT_CAPTION_Y }))
}

/** Include the root bed, crown, and course actions in fit and focus views. */
export function forestTreeFrame(tree: TreePosition, bounds: { x: number; y: number; width: number; height: number }) {
  return [
    { x: tree.x + Math.min(-350, bounds.x), y: tree.y + bounds.y },
    { x: tree.x + Math.max(350, bounds.x + bounds.width), y: (tree.captionY ?? tree.y + FOREST_ROOT_CAPTION_Y) + FOREST_CAPTION_BOTTOM },
  ]
}


