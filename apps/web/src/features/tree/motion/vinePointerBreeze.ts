import type { Point } from '../vineGeometry'

const REACH = 72
const MAX_TURN = 5

export function attachVinePointerBreeze(root: SVGGElement) {
  const surface = root.closest<HTMLElement>('[data-vine-breeze-surface]') ?? root.ownerSVGElement
  const leaves = Array.from(root.querySelectorAll<SVGGElement>('.vine-leaf'), control => {
    const anchor = control.querySelector('[data-vine-preview-anchor]')!
    const paint = control.querySelector<SVGGElement>('.vine-leaf-breeze')!
    return { control, paint, x: Number(anchor.getAttribute('cx')), y: Number(anchor.getAttribute('cy')) }
  })
  if (!surface || !leaves.length || typeof leaves[0].paint.animate !== 'function') return

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const active = new Map<Element, Animation>()
  let previous: Point | undefined
  let pointer: Point | undefined
  let frame: number | undefined

  const resetPointer = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    previous = pointer = undefined
  }
  const stop = () => {
    resetPointer()
    for (const animation of active.values()) animation.cancel()
    active.clear()
  }

  const paintGust = () => {
    frame = undefined
    if (!previous || !pointer) return
    const dx = pointer.x - previous.x, dy = pointer.y - previous.y
    const movement = Math.hypot(dx, dy)
    if (movement < 4) return
    previous = pointer
    const matrix = root.getScreenCTM?.()
    if (!matrix) return
    const direction = Math.sign(Math.abs(dx) >= Math.abs(dy) ? dx : dy)
    for (const { control, paint, x, y } of leaves) {
      const screenX = matrix.a * x + matrix.c * y + matrix.e
      const screenY = matrix.b * x + matrix.d * y + matrix.f
      const distance = Math.hypot(pointer.x - screenX, pointer.y - screenY)
      const turn = MAX_TURN * (1 - distance / REACH) * Math.min(movement / 24, 1)
      if (turn < .5 || active.has(control) || control.matches(':hover, :focus-visible')) continue

      // The individual rotate composes with the ambient transform on the same paint group.
      const tilt = turn * direction
      const animation = paint.animate([
        { rotate: '0deg' },
        { rotate: `${tilt}deg`, offset: .26 },
        { rotate: `${-tilt * .15}deg`, offset: .68 },
        { rotate: '0deg' },
      ], { duration: 580, easing: 'ease-in-out' })
      active.set(control, animation)
      animation.onfinish = () => active.delete(control)
    }
  }

  const move = (input: Event) => {
    const event = input as PointerEvent
    if (reduced?.matches || event.pointerType !== 'mouse' || event.buttons !== 0) {
      resetPointer()
      return
    }
    pointer = { x: event.clientX, y: event.clientY }
    if (!previous) previous = pointer
    else if (frame === undefined) frame = requestAnimationFrame(paintGust)
  }
  const steadyLeaf = (event: Event) => {
    const leaf = event.target instanceof Element ? event.target.closest('.vine-leaf') : null
    if (!leaf) return
    active.get(leaf)?.cancel()
    active.delete(leaf)
  }
  surface.addEventListener('pointermove', move, { passive: true })
  surface.addEventListener('pointerleave', resetPointer)
  root.addEventListener('pointerover', steadyLeaf)
  root.addEventListener('focusin', steadyLeaf)
  reduced?.addEventListener?.('change', stop)
  return () => {
    surface.removeEventListener('pointermove', move)
    surface.removeEventListener('pointerleave', resetPointer)
    root.removeEventListener('pointerover', steadyLeaf)
    root.removeEventListener('focusin', steadyLeaf)
    reduced?.removeEventListener?.('change', stop)
    stop()
  }
}
