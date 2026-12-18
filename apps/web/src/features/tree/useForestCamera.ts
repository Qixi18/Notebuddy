import { useCallback, useEffect, useRef, useState } from 'react'
import { select } from 'd3-selection'
import { zoom, zoomIdentity, type ZoomBehavior } from 'd3-zoom'
import type { Camera } from '../forest/types'

function zoomTier(k: number): number {
  if (k < 0.3) return 0
  if (k < 0.5) return 1
  return 2
}

export function useForestCamera(
  initial: Camera,
  width: number,
  height: number,
  viewportReady = true,
  allowInteractivePan = false,
  onLiveZoom?: (k: number) => void,
) {
  const svgRef = useRef<SVGSVGElement>(null)
  const sceneRef = useRef<SVGGElement>(null)
  const behavior = useRef<ZoomBehavior<SVGSVGElement, unknown>>(undefined)
  const cameraRef = useRef(initial)
  const committedRef = useRef(initial)
  const liveZoomRef = useRef(onLiveZoom)
  liveZoomRef.current = onLiveZoom
  const viewport = useRef(viewportReady ? { width, height } : undefined)
  const [camera, setCamera] = useState(initial)
  useEffect(() => {
    if (!svgRef.current) return
    // Only measured viewports can establish a resize; the initial fallback is not one.
    if (viewportReady && viewport.current) {
      cameraRef.current = {
        ...cameraRef.current,
        x: cameraRef.current.x + (width - viewport.current.width) / 2,
        y: cameraRef.current.y + (height - viewport.current.height) / 2,
      }
    }
    if (viewportReady) viewport.current = { width, height }
    let frame = 0
    let settleTimer = 0
    let dragOrigin: { x: number; y: number } | null = null
    const sceneHost = svgRef.current.closest('.knowledge-tree-scene')
    const setInteracting = (active: boolean) => {
      if (!sceneHost) return
      if (active) sceneHost.setAttribute('data-interacting', 'true')
      else sceneHost.removeAttribute('data-interacting')
    }
    const setDragging = (active: boolean) => {
      if (!sceneHost) return
      if (active) sceneHost.setAttribute('data-dragging', 'true')
      else sceneHost.removeAttribute('data-dragging')
    }
    const commit = (next: Camera) => {
      committedRef.current = next
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setCamera(next))
    }
    const svg = select(svgRef.current)
    const controller = zoom<SVGSVGElement, unknown>()
      .extent([
        [0, 0],
        [width, height],
      ])
      .scaleExtent([allowInteractivePan ? 0.02 : 0.35, 2.5])
      .clickDistance(6)
      .filter(
        (event: MouseEvent | WheelEvent) =>
          (allowInteractivePan || !(event.target as Element)?.closest?.('[data-forest-interactive]')) &&
          (!event.ctrlKey || event.type === 'wheel') &&
          !event.button,
      )
      .on('start', (event: { sourceEvent?: Event }) => {
        const source = event.sourceEvent
        if (!source) return
        window.clearTimeout(settleTimer)
        if (source.type === 'wheel') {
          dragOrigin = null
          setDragging(false)
          setInteracting(true)
          return
        }
        if (source.type === 'mousedown') {
          const mouse = source as MouseEvent
          dragOrigin = { x: mouse.clientX, y: mouse.clientY }
          setDragging(false)
          return
        }
        if (source.type === 'touchstart') {
          const touchEvent = source as TouchEvent
          if (touchEvent.touches.length >= 2) {
            dragOrigin = null
            setInteracting(true)
            setDragging(true)
          } else if (touchEvent.touches[0]) {
            dragOrigin = { x: touchEvent.touches[0].clientX, y: touchEvent.touches[0].clientY }
            setDragging(false)
          }
        }
      })
      .on('zoom', (event: { transform: Camera; sourceEvent?: Event }) => {
        const next = { x: event.transform.x, y: event.transform.y, k: event.transform.k }
        cameraRef.current = next
        if (sceneRef.current) {
          sceneRef.current.setAttribute('transform', `translate(${next.x},${next.y}) scale(${next.k})`)
        }
        liveZoomRef.current?.(next.k)
        const source = event.sourceEvent
        if (!source) {
          commit(next)
          return
        }
        if (source.type === 'mousemove') {
          const mouse = source as MouseEvent
          if (dragOrigin && Math.hypot(mouse.clientX - dragOrigin.x, mouse.clientY - dragOrigin.y) > 6) {
            setInteracting(true)
            setDragging(true)
          }
        } else if (source.type === 'touchmove') {
          const touchEvent = source as TouchEvent
          const touch = touchEvent.touches[0]
          if (
            touchEvent.touches.length >= 2 ||
            (dragOrigin && touch && Math.hypot(touch.clientX - dragOrigin.x, touch.clientY - dragOrigin.y) > 6)
          ) {
            setInteracting(true)
            setDragging(true)
          }
        }
        const committed = committedRef.current
        const crossedTier = zoomTier(next.k) !== zoomTier(committed.k)
        const pannedFar = Math.abs(next.x - committed.x) > Math.max(260, width * 0.45)
        if (crossedTier || pannedFar) {
          commit(next)
        }
        if (source.type === 'wheel') {
          window.clearTimeout(settleTimer)
          settleTimer = window.setTimeout(() => {
            setInteracting(false)
            commit(cameraRef.current)
          }, 120)
        }
      })
      .on('end', (event: { sourceEvent?: Event }) => {
        const source = event.sourceEvent
        if (!source) return
        if (source.type === 'wheel') return
        dragOrigin = null
        window.clearTimeout(settleTimer)
        setInteracting(false)
        setDragging(false)
        const current = cameraRef.current
        const committed = committedRef.current
        if (current.x !== committed.x || current.y !== committed.y || current.k !== committed.k) {
          commit(current)
        }
      })
    behavior.current = controller
    svg
      .call(controller)
      .call(
        controller.transform,
        zoomIdentity.translate(cameraRef.current.x, cameraRef.current.y).scale(cameraRef.current.k),
      )
    svg.on('dblclick.zoom', null)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(settleTimer)
      dragOrigin = null
      setInteracting(false)
      setDragging(false)
      svg.on('.zoom', null)
    }
  }, [width, height, viewportReady, allowInteractivePan])
  const move = useCallback((next: Camera) => {
    if (svgRef.current && behavior.current)
      select(svgRef.current).call(
        behavior.current.transform,
        zoomIdentity.translate(next.x, next.y).scale(next.k),
      )
    else {
      cameraRef.current = next
      committedRef.current = next
      setCamera(next)
    }
  }, [])
  const pan = useCallback(
    (dx: number, dy = 0) =>
      move({ ...cameraRef.current, x: cameraRef.current.x + dx, y: cameraRef.current.y + dy }),
    [move],
  )
  const scale = useCallback(
    (factor: number) => {
      const current = cameraRef.current
      const k = Math.min(2.5, Math.max(allowInteractivePan ? 0.02 : 0.35, current.k * factor))
      move({
        x: width / 2 - ((width / 2 - current.x) * k) / current.k,
        y: height / 2 - ((height / 2 - current.y) * k) / current.k,
        k,
      })
    },
    [move, width, height, allowInteractivePan],
  )
  const focus = useCallback(
    (x: number, y: number) =>
      move({ x: width / 2 - x * 1.05, y: height * 0.82 - y * 1.05, k: 1.05 }),
    [move, width, height],
  )
  return { svgRef, sceneRef, camera, cameraRef, move, pan, scale, focus }
}
