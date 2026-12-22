import { useId, useLayoutEffect, useRef, useState } from 'react'

type ResourcePickerProps = {
  label: string
  placeholder: string
  options?: { id: string; name: string }[]
  value: string
  onChange: (id: string) => void
  create?: { label: string; run: () => void }
}

export function ResourcePicker({ label, placeholder, options = [], value, onChange, create }: ResourcePickerProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const current = options.find(option => option.id === value)?.name ?? placeholder

  useLayoutEffect(() => {
    if (!open) return
    const popup = menu.current!
    const anchor = trigger.current!
    function position() {
      const rect = anchor.getBoundingClientRect()
      const width = Math.min(innerWidth - 24, Math.max(rect.width, 184))
      const below = innerHeight - rect.bottom - 16
      const above = rect.top - 16
      const flip = below < Math.min(290, popup.scrollHeight + 2) && above > below
      Object.assign(popup.style, {
        width: width + 'px', left: Math.max(12, Math.min(rect.left, innerWidth - width - 12)) + 'px',
        maxHeight: Math.min(290, flip ? above : below) + 'px',
        top: flip ? 'auto' : rect.bottom + 5 + 'px',
        bottom: flip ? innerHeight - rect.top + 5 + 'px' : 'auto',
      })
    }
    position()
    popup.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [open])

  function close() {
    menu.current?.hidePopover()
    trigger.current?.focus()
  }

  return <div className="nb-res-picker">
    <button ref={trigger} type="button" className="course-bulk-picker-trigger" popoverTarget={id}
      aria-haspopup="menu" aria-expanded={open} aria-label={label + '，' + current} title={current}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          menu.current?.showPopover()
        }
      }}>
      <span>{current}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4 4.5-4" /></svg>
    </button>
    <div ref={menu} id={id} role="menu" aria-label={label} popover="auto"
      className="course-bulk-picker-options nb-res-menu"
      onToggle={event => setOpen(event.currentTarget.matches(':popover-open'))}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) {
          event.currentTarget.hidePopover()
        }
      }}
      onKeyDown={event => {
        const items = Array.from(event.currentTarget.querySelectorAll('button'))
        const index = items.indexOf(event.target as HTMLButtonElement)
        if (event.key === 'Escape') { event.preventDefault(); close(); return }
        if (event.key === 'Tab') { close(); return }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next].focus()
      }}>
      {[{ id: '', name: placeholder }, ...options].map(option =>
        <button key={option.id} type="button" role="menuitemradio" tabIndex={-1} title={option.name}
          aria-checked={option.id === value} className={option.id === value ? 'is-selected' : ''}
          onClick={() => { close(); onChange(option.id) }}>
          <span>{option.name}</span>
          {option.id === value && <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.5" /></svg>}
        </button>)}
      {create && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { close(); create.run() }}>
        ＋ {create.label}
      </button>}
    </div>
  </div>
}
