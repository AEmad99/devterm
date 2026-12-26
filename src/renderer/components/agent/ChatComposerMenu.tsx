import { useLayoutEffect, useRef, type ReactNode } from 'react'

export interface ComposerMenuItem {
  id: string
  label: string
  /** Muted text after the label, e.g. an argument hint. */
  hint?: string
  icon?: ReactNode
  description?: string
  badge?: string
}

/** Drawer that slides out from behind the composer's top edge for `/` and `@`. */
export function ChatComposerMenu({
  listId,
  label,
  items,
  activeIndex,
  loadingText,
  emptyText,
  onHighlight,
  onSelect
}: {
  listId: string
  label: string
  items: readonly ComposerMenuItem[]
  activeIndex: number
  /** Shown while more results are on their way. */
  loadingText?: string
  emptyText: string
  onHighlight: (index: number) => void
  onSelect: (index: number) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  // Only keyboard moves scroll the list; following the pointer would fight it.
  const fromPointer = useRef(false)

  useLayoutEffect(() => {
    if (!fromPointer.current) {
      listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    }
    fromPointer.current = false
  }, [activeIndex, items])

  return (
    <div className="agent-chat-drawer" onMouseDown={(e) => e.preventDefault()}>
      <div
        ref={listRef}
        id={listId}
        className="agent-chat-drawer-list"
        role="listbox"
        aria-label={label}
      >
        {items.map((item, idx) => (
          <div
            key={item.id}
            id={`${listId}-${idx}`}
            role="option"
            aria-selected={idx === activeIndex}
            className="agent-chat-drawer-item"
            onMouseMove={() => {
              if (idx === activeIndex) return
              fromPointer.current = true
              onHighlight(idx)
            }}
            onClick={() => onSelect(idx)}
          >
            {item.icon && <span className="agent-chat-drawer-icon">{item.icon}</span>}
            <span className="agent-chat-drawer-label">
              {item.label}
              {item.hint && <span> {item.hint}</span>}
            </span>
            <span className="agent-chat-drawer-desc" title={item.description}>
              {item.description}
            </span>
            {item.badge && <span className="agent-chat-drawer-badge">{item.badge}</span>}
          </div>
        ))}
      </div>
      {(loadingText || items.length === 0) && (
        <div className="agent-chat-drawer-note" role="status">
          {loadingText ?? emptyText}
        </div>
      )}
    </div>
  )
}
