import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, RefreshCw, Search } from 'lucide-react'
import type { AgentChatModelOption, AgentKind } from '@shared/types'
import { EffortGlyph, resolveEffortBars } from './EffortGlyph'
import { formatEffortShort } from '../../lib/chat-commands'
import { agentKindGlyph, agentKindLabel } from '../../lib/agent-ui'
import { useAgentKindMenu } from '../../store/custom-agents'
import { agentKindIcon } from '../../lib/agent-icons'
import { useDismiss } from '../../lib/use-dismiss'

/** Custom agents sit at the end of the list, which scrolls. */
const scrollToSelected = (el: HTMLElement | null): void => el?.scrollIntoView({ block: 'nearest' })

interface ChatModelPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  kind: AgentKind
  onSelectKind: (kind: AgentKind) => void
  /** The agent cannot change while it is answering. */
  kindLocked: boolean
  models: readonly AgentChatModelOption[]
  efforts: readonly string[]
  selectedModel: string
  selectedEffort: string
  onSelectModel: (modelId: string) => void
  onSelectEffort: (effort: string) => void
  onRefreshModels: () => void
  refreshingModels: boolean
  disabled: boolean
}

function KindIcon({ kind, size }: { kind: AgentKind; size: number }) {
  const src = agentKindIcon(kind)
  return src ? (
    <img src={src} alt="" width={size} height={size} />
  ) : (
    <span>{agentKindGlyph(kind)}</span>
  )
}

interface Row {
  id: string
  label: string
  title?: string
  group?: string
}

/** Combined agent, model and effort picker, laid out like T3 Code's. */
export function ChatModelPicker({
  open,
  onOpenChange,
  kind,
  onSelectKind,
  kindLocked,
  models,
  efforts,
  selectedModel,
  selectedEffort,
  onSelectModel,
  onSelectEffort,
  onRefreshModels,
  refreshingModels,
  disabled
}: ChatModelPickerProps) {
  const kinds = useAgentKindMenu(true).flatMap((g) => g.kinds)
  const wrapRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)

  const close = useCallback(() => onOpenChange(false), [onOpenChange])
  useDismiss(wrapRef, open, close)

  useEffect(() => {
    if (open) searchRef.current?.focus()
    setQuery('')
  }, [open, kind])

  const selected = models.find((m) => m.id === selectedModel)
  const modelLabel = selected?.label || selectedModel || agentKindLabel(kind)
  const levels = selected?.reasoningLevels?.length ? selected.reasoningLevels : efforts
  const glyph = resolveEffortBars(levels, selectedEffort)

  const q = query.trim()
  const rows = useMemo<Row[]>(() => {
    const needle = q.toLowerCase()
    const list: Row[] = models
      .filter((m) =>
        [m.label, m.id, m.group ?? ''].some((text) => text.toLowerCase().includes(needle))
      )
      .map((m) => ({ id: m.id, label: m.label, title: m.id, group: m.group || 'Models' }))
    // Keep groups together even when live and preset lists interleave them.
    const order = [...new Set(list.map((r) => r.group))]
    list.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
    if (!needle)
      return [{ id: '', label: 'Default', title: "Use the agent's own default" }, ...list]
    if (!models.some((m) => m.id.toLowerCase() === needle)) {
      list.push({ id: q, label: `Use “${q}”`, title: 'Custom model ID' })
    }
    return list
  }, [models, q])
  const showGroups = new Set(rows.map((r) => r.group).filter(Boolean)).size > 1

  useEffect(() => {
    const current = q ? 0 : rows.findIndex((r) => r.id === selectedModel)
    setActiveIdx(Math.max(0, current))
  }, [q, rows, selectedModel, open])

  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [activeIdx, open])

  const pick = (row: Row | undefined) => {
    if (!row) return
    onSelectModel(row.id)
    close()
  }

  return (
    <div className="agent-chat-picker" ref={wrapRef}>
      <button
        type="button"
        className={`agent-chat-ctl${open ? ' is-open' : ''}`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${agentKindLabel(kind)} · choose agent, model and effort`}
        onClick={() => onOpenChange(!open)}
      >
        <KindIcon kind={kind} size={15} />
        <span className="agent-chat-ctl-label">{modelLabel}</span>
        {levels.length > 0 && (
          <span className="agent-chat-ctl-effort">
            <EffortGlyph count={glyph.count} filled={glyph.filled} height={11} />
            {selectedEffort && <span>{formatEffortShort(selectedEffort)}</span>}
          </span>
        )}
      </button>

      {open && (
        <div className="agent-chat-picker-pop" role="dialog" aria-label="Agent, model and effort">
          <div className="agent-chat-picker-rail" role="radiogroup" aria-label="Agent">
            {kinds.map((k) => (
              <button
                key={k}
                ref={k === kind ? scrollToSelected : undefined}
                type="button"
                role="radio"
                aria-checked={k === kind}
                aria-label={agentKindLabel(k)}
                title={
                  kindLocked && k !== kind
                    ? 'Stop the current reply to switch agents'
                    : agentKindLabel(k)
                }
                disabled={kindLocked && k !== kind}
                onClick={() => k !== kind && onSelectKind(k)}
              >
                <KindIcon kind={k} size={20} />
              </button>
            ))}
          </div>

          <div className="agent-chat-picker-main">
            <div className="agent-chat-picker-search">
              <Search size={14} />
              <input
                ref={searchRef}
                type="text"
                value={query}
                placeholder="Search models..."
                aria-label="Search models or enter a model ID"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    pick(rows[activeIdx])
                  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    if (rows.length === 0) return
                    const step = e.key === 'ArrowDown' ? 1 : -1
                    setActiveIdx((i) => (i + step + rows.length) % rows.length)
                  }
                }}
              />
              <button
                type="button"
                className="agent-chat-icon-btn"
                title={`Refresh models from ${agentKindLabel(kind)}`}
                aria-label="Refresh models"
                disabled={refreshingModels}
                onClick={onRefreshModels}
              >
                <RefreshCw size={13} className={refreshingModels ? 'agent-chat-spin' : ''} />
              </button>
            </div>
            <div className="agent-chat-picker-list" ref={listRef}>
              {rows.map((row, i) => (
                <div key={row.id || 'default'}>
                  {showGroups && row.group && row.group !== rows[i - 1]?.group && (
                    <div className="agent-chat-picker-group">{row.group}</div>
                  )}
                  <button
                    type="button"
                    className={`agent-chat-picker-row${i === activeIdx ? ' is-active' : ''}`}
                    aria-pressed={row.id === selectedModel}
                    title={row.title}
                    onMouseMove={() => i !== activeIdx && setActiveIdx(i)}
                    onClick={() => pick(row)}
                  >
                    <span>{row.label}</span>
                    {row.id === selectedModel && <Check size={14} />}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {levels.length > 0 && (
            <div className="agent-chat-picker-effort" role="radiogroup" aria-label="Effort">
              <div className="agent-chat-picker-group">Effort</div>
              {['', ...levels].map((level) => {
                const active = selectedEffort.toLowerCase() === level.toLowerCase()
                const bars = resolveEffortBars(levels, level || undefined)
                return (
                  <button
                    key={level || 'default'}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className="agent-chat-picker-row"
                    onClick={() => onSelectEffort(level)}
                  >
                    <EffortGlyph count={bars.count} filled={level ? bars.filled : 0} height={12} />
                    <span>{formatEffortShort(level)}</span>
                    {active && <Check size={14} />}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
