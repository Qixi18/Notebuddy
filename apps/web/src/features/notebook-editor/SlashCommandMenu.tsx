import { useEffect, useRef } from 'react'
import type { SlashCommand } from './slashCommands'

export function SlashCommandMenu({ items, activeIndex, position, takeFocus, onSelect, onHover }: {
  items: SlashCommand[]
  activeIndex: number
  position: { left: number; top: number } | null
  takeFocus?: boolean
  onSelect: (command: SlashCommand) => void
  onHover: (index: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const menu = ref.current
    const active = menu?.querySelector<HTMLElement>('[data-active="true"]')
    if (!menu || !active) return
    if (active.offsetTop < menu.scrollTop) menu.scrollTop = active.offsetTop
    else if (active.offsetTop + active.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = active.offsetTop + active.offsetHeight - menu.clientHeight
    }
  }, [activeIndex, items.length])
  useEffect(() => { if (takeFocus) ref.current?.focus({ preventScroll: true }) }, [takeFocus])

  if (!position) return null
  return <div
    className="nb-slash-menu"
    ref={ref}
    style={{ left: position.left, top: position.top }}
    role="listbox"
    aria-label="插入内容块"
    aria-activedescendant={items[activeIndex] ? `nb-insert-${items[activeIndex].id}` : undefined}
    tabIndex={-1}
    onMouseDown={(event) => event.preventDefault()}
    onKeyDown={(event) => {
      if (!items.length || event.nativeEvent.isComposing) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        onHover((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
      } else if (event.key === 'Enter' && items[activeIndex]) {
        event.preventDefault()
        onSelect(items[activeIndex])
      }
    }}
  >
    <div className="nb-slash-menu-head"><span>插入内容块</span><kbd>↑↓</kbd><kbd>↵</kbd><kbd>esc</kbd></div>
    {items.length === 0 && <p className="nb-slash-empty">没有匹配的内容块</p>}
    {items.map((command, index) => <button
      key={command.id}
      id={`nb-insert-${command.id}`}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={index === activeIndex}
      data-active={index === activeIndex}
      className={`nb-slash-item${index === activeIndex ? ' is-active' : ''}`}
      onMouseEnter={() => onHover(index)}
      onClick={() => onSelect(command)}
    >
      <span className="nb-slash-icon" aria-hidden="true">{command.icon}</span>
      <span className="nb-slash-copy"><strong>{command.label}</strong><small>{command.hint}</small></span>
      <span className="nb-slash-group">{command.group}</span>
    </button>)}
  </div>
}
