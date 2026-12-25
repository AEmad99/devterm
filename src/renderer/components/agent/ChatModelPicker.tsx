import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, RefreshCw, Search } from 'lucide-react'
import type { AgentChatModelOption } from '@shared/types'
import { EffortGlyph, resolveEffortBars } from './EffortGlyph'
import { formatEffortShort } from '../../lib/chat-commands'

interface ChatModelPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  models: readonly AgentChatModelOption[]
  efforts: readonly string[]
  selectedModel: string | undefined
  selectedEffort: string | undefined
  onSelectModel: (modelId: string) => void
  onSelectEffort: (effort: string) => void
  onRefreshModels?: () => void
  refreshingModels?: boolean
  disabled?: boolean
}

/**
 * T3 Code-style combined Model + Effort picker rendered inside the floating
 * composer's controls bar. Left column lists searchable grouped models (with
 * custom ID entry and live CLI refresh); right column lists reasoning effort
 * tiers with rising whole-pixel `EffortGlyph` bars.
 */
export function ChatModelPicker({
  open,
  onOpenChange,
  models,
  efforts,
  selectedModel,
  selectedEffort,
  onSelectModel,
  onSelectEffort,
  onRefreshModels,
  refreshingModels = false,
  disabled = false
}: ChatModelPickerProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const timer = window.setTimeout(() => searchRef.current?.focus(), 20)
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        onOpenChange(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onOpenChange(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenChange])

  const activeModelObj = useMemo(
    () => models.find((m) => m.id === selectedModel),
    [models, selectedModel]
  )
  const modelLabel = activeModelObj?.label || selectedModel || 'Default'
  const effectiveEfforts = activeModelObj?.reasoningLevels?.length
    ? activeModelObj.reasoningLevels
    : efforts
  const glyph = resolveEffortBars(effectiveEfforts, selectedEffort)
  const effortLabel = selectedEffort ? formatEffortShort(selectedEffort) : undefined

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return models
    return models.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.group ?? '').toLowerCase().includes(q)
    )
  }, [models, query])

  const grouped = useMemo(() => {
    const map = new Map<string, AgentChatModelOption[]>()
    for (const m of filtered) {
      const g = m.group || 'Models'
      const arr = map.get(g)
      if (arr) arr.push(m)
      else map.set(g, [m])
    }
    return [...map.entries()]
  }, [filtered])

  const trimmedQuery = query.trim()
  const showCustom =
    trimmedQuery.length > 0 &&
    !models.some((m) => m.id.toLowerCase() === trimmedQuery.toLowerCase())

  return (
    <div className="agent-chat-model-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`agent-chat-model-trigger${open ? ' is-open' : ''}`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Choose model and reasoning effort (/model, /effort)"
        onClick={() => onOpenChange(!open)}
      >
        <span className="agent-chat-model-trigger-label">{modelLabel}</span>
        {effectiveEfforts.length > 0 && (
          <span className="agent-chat-model-trigger-effort">
            <EffortGlyph count={glyph.count} filled={glyph.filled} height={11} />
            {effortLabel && <span>{effortLabel}</span>}
          </span>
        )}
        <ChevronDown size={11} className="agent-chat-model-chev" />
      </button>

      {open && (
        <div
          className="agent-chat-model-pop"
          role="dialog"
          aria-label="Model and effort selector"
        >
          <div className="agent-chat-model-col">
            <div className="agent-chat-model-search">
              <Search size={12} />
              <input
                ref={searchRef}
                type="text"
                value={query}
                placeholder="Search or enter model ID…"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && trimmedQuery) {
                    e.preventDefault()
                    const target = filtered[0]?.id ?? trimmedQuery
                    onSelectModel(target)
                    onOpenChange(false)
                  }
                }}
              />
              {onRefreshModels && (
                <button
                  type="button"
                  className="agent-chat-model-refresh"
                  title="Refresh latest models from CLI"
                  aria-label="Refresh latest models from CLI"
                  disabled={refreshingModels}
                  onClick={() => onRefreshModels()}
                >
                  <RefreshCw size={11} className={refreshingModels ? 'agent-chat-spin' : ''} />
                </button>
              )}
            </div>

            <div className="agent-chat-model-list">
              <button
                type="button"
                className={`agent-chat-model-row${!selectedModel ? ' is-selected' : ''}`}
                onClick={() => {
                  onSelectModel('')
                  onOpenChange(false)
                }}
              >
                <span className="agent-chat-model-row-main">
                  <span>Agent default</span>
                  <span className="agent-chat-model-row-sub">Use CLI/provider default</span>
                </span>
                {!selectedModel && <Check size={12} />}
              </button>

              {grouped.map(([group, items]) => (
                <div key={group} className="agent-chat-model-group">
                  <div className="agent-chat-model-group-label">{group}</div>
                  {items.map((item) => {
                    const isSelected = item.id === selectedModel
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`agent-chat-model-row${isSelected ? ' is-selected' : ''}`}
                        title={item.id}
                        onClick={() => {
                          onSelectModel(item.id)
                          onOpenChange(false)
                        }}
                      >
                        <span className="agent-chat-model-row-main">
                          <span>{item.label}</span>
                          {item.label !== item.id && (
                            <span className="agent-chat-model-row-sub">{item.id}</span>
                          )}
                        </span>
                        {isSelected && <Check size={12} />}
                      </button>
                    )
                  })}
                </div>
              ))}

              {showCustom && (
                <button
                  type="button"
                  className="agent-chat-model-row agent-chat-model-custom"
                  onClick={() => {
                    onSelectModel(trimmedQuery)
                    onOpenChange(false)
                  }}
                >
                  <span className="agent-chat-model-row-main">
                    <span>Use “{trimmedQuery}”</span>
                    <span className="agent-chat-model-row-sub">Custom model ID</span>
                  </span>
                </button>
              )}

              {filtered.length === 0 && !showCustom && (
                <div className="agent-chat-model-empty">No models found</div>
              )}
            </div>
          </div>

          {effectiveEfforts.length > 0 && (
            <div className="agent-chat-effort-col">
              <div className="agent-chat-effort-head">Effort</div>
              <div className="agent-chat-effort-list">
                <button
                  type="button"
                  className={`agent-chat-effort-row${!selectedEffort ? ' is-selected' : ''}`}
                  onClick={() => onSelectEffort('')}
                >
                  <EffortGlyph count={glyph.count} filled={0} height={12} />
                  <span>Default</span>
                  {!selectedEffort && <Check size={11} className="agent-chat-effort-check" />}
                </button>
                {effectiveEfforts.map((level) => {
                  const rowGlyph = resolveEffortBars(effectiveEfforts, level)
                  const active = selectedEffort?.toLowerCase() === level.toLowerCase()
                  return (
                    <button
                      key={level}
                      type="button"
                      className={`agent-chat-effort-row${active ? ' is-selected' : ''}`}
                      onClick={() => onSelectEffort(level)}
                    >
                      <EffortGlyph count={rowGlyph.count} filled={rowGlyph.filled} height={12} />
                      <span>{formatEffortShort(level)}</span>
                      {active && <Check size={11} className="agent-chat-effort-check" />}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
