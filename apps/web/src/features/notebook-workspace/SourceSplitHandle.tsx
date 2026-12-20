import { useEffect, useRef, useState, type PointerEvent } from 'react'

export function SourceSplitHandle() {
  const ref = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(50)
  const dragging = useRef(false)
  const update = (value: number) => {
    const next = Math.min(70, Math.max(30, value))
    setRatio(next)
    ref.current?.parentElement?.style.setProperty('--note-split', next + '%')
  }
  useEffect(() => {
    const parent = ref.current?.parentElement
    return () => { parent?.style.removeProperty('--note-split') }
  }, [])
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!dragging.current) return
    const bounds = e.currentTarget.parentElement?.getBoundingClientRect()
    if (bounds?.width) update((e.clientX - bounds.left) / bounds.width * 100)
  }
  return <div ref={ref} className="source-split-handle" role="separator" aria-label="调整笔记与资料宽度" aria-orientation="vertical"
    aria-valuemin={30} aria-valuemax={70} aria-valuenow={Math.round(ratio)} tabIndex={0}
    onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId) }}
    onPointerMove={move} onPointerUp={() => { dragging.current = false }} onPointerCancel={() => { dragging.current = false }}
    onLostPointerCapture={() => { dragging.current = false }} onDoubleClick={() => update(50)}
    onKeyDown={e => { const value = e.key === 'ArrowLeft' ? ratio - 2 : e.key === 'ArrowRight' ? ratio + 2 : e.key === 'Home' ? 30 : e.key === 'End' ? 70 : undefined
      if (value !== undefined) { e.preventDefault(); update(value) } }} />
}
