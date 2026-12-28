import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentExecutionMode, AgentKind, AgentUiMode } from '@shared/types'
import type { Session } from '../../store/sessions'
import { useSessions } from '../../store/sessions'
import { useSettings } from '../../store/settings'
import {
  agentKindGlyph,
  agentKindLabel,
  restartAgent,
  setAgentUiMode,
  stopAgent
} from '../../lib/agent-ui'
import { runsOnlyOnHost, useAgentKindMenu } from '../../store/custom-agents'
import { agentKindIcon } from '../../lib/agent-icons'
import { useEscapeKey } from '../../lib/useEscapeKey'
import Tooltip from '../common/Tooltip'
import {
  IconAgent,
  IconAgentFloat,
  IconAgentHide,
  IconAgentShow,
  IconAgentStop,
  IconChevron,
  IconEye,
  IconRefresh
} from '../common/Icons'

/** Brand icon chip for an agent kind; falls back to the letter glyph. */
function KindMark({ kind }: { kind: AgentKind }) {
  const icon = agentKindIcon(kind)
  return (
    <span className="pane-agent-glyph">
      {icon ? (
        <img className="pane-agent-glyph-img" src={icon} alt="" draggable={false} />
      ) : (
        agentKindGlyph(kind)
      )}
    </span>
  )
}

/**
 * Compact icon cluster on the pane tab strip: sparkle + kind mark to launch,
 * hide / float / stop once the agent is alive. Replaces the old text header
 * (AGENT <select> Hide Float Stop).
 */
export default function PaneAgentControls({ session }: { session: Session }) {
  const persistAgentKind = useSettings((s) => s.setAgentKind)
  const settingsKind = useSettings((s) => s.agentKind)
  const remoteDefaultMode = useSettings((s) => s.agentPreferences.remoteExecutionMode)
  const setAgentPreferences = useSettings((s) => s.setAgentPreferences)
  const setAgentUi = useSessions((s) => s.setAgentUi)
  const kind = session.agentKind ?? settingsKind
  const execMode: AgentExecutionMode =
    session.kind === 'remote'
      ? runsOnlyOnHost(kind)
        ? 'remote-native'
        : (session.agentExecutionMode ?? remoteDefaultMode ?? 'local-bridge')
      : 'local-bridge'
  const agentUiMode = session.agentUiMode
  const agentAlive = !!agentUiMode
  const canStart = !session.closed && (session.kind === 'local' || !!session.context)
  const hostTitle = session.context?.hostname ?? session.title
  const [menuOpen, setMenuOpen] = useState(false)
  const kindBtnRef = useRef<HTMLButtonElement>(null)

  const pickKind = useCallback(
    (next: AgentKind) => {
      persistAgentKind(next)
      setAgentUi(session.id, { kind: next })
      setMenuOpen(false)
    },
    [persistAgentKind, setAgentUi, session.id]
  )

  const pickExecMode = useCallback(
    (next: AgentExecutionMode) => {
      setAgentPreferences({ remoteExecutionMode: next })
      setAgentUi(session.id, { executionMode: next })
      setMenuOpen(false)
    },
    [setAgentPreferences, setAgentUi, session.id]
  )

  const startDocked = useCallback(() => {
    if (!canStart) return
    void setAgentUiMode(session.id, 'docked', { kind, title: hostTitle })
  }, [canStart, session.id, kind, hostTitle])

  const onStop = useCallback(() => {
    stopAgent(session.id)
  }, [session.id])

  const label = agentKindLabel(kind)
  const pending = !!session.agentPendingApproval

  const onReview = useCallback(() => {
    // Bring the agent into view (docked) and open the activity panel so the
    // operator sees what the agent is waiting on. The approval modal itself
    // renders globally when the request is not snoozed.
    const settings = useSettings.getState()
    settings.setTransfersPanelOpen(false)
    settings.setAgentActivityCollapsed(false)
    void setAgentUiMode(session.id, 'docked', { kind, title: hostTitle })
  }, [session.id, kind, hostTitle])

  const launchTip = !canStart
    ? session.kind === 'remote'
      ? 'Connect the SSH session first'
      : 'This terminal is closed'
    : session.kind === 'remote' && execMode === 'remote-native'
      ? `Open ${label} directly on remote host`
      : `Open ${label}`
  const statusTip =
    agentUiMode === 'floating'
      ? `${label} is in a floating window`
      : agentUiMode === 'hidden'
        ? `${label} is running hidden`
        : `${label} is running`

  const MODES: { id: AgentUiMode; tip: string; icon: typeof IconAgentShow }[] = [
    { id: 'docked', tip: 'Dock the agent into this pane', icon: IconAgentShow },
    { id: 'hidden', tip: 'Hide the agent; keep it running', icon: IconAgentHide },
    { id: 'floating', tip: 'Pop the agent out into a floating window', icon: IconAgentFloat }
  ]

  return (
    <div
      className={`pane-agent${agentAlive ? ' is-live' : ''}${pending ? ' has-pending' : ''}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {!agentAlive ? (
        <div className="pane-agent-launch">
          <Tooltip tip={launchTip} pos="bottom">
            <button
              type="button"
              className="pane-agent-open"
              disabled={!canStart}
              aria-label={launchTip}
              onClick={startDocked}
            >
              <IconAgent size={14} />
            </button>
          </Tooltip>
          <Tooltip tip={`${label} — click to switch agent`} pos="bottom">
            <button
              ref={kindBtnRef}
              type="button"
              className="pane-agent-kind"
              disabled={!canStart}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={`${label} — click to switch agent`}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <KindMark kind={kind} />
              <span className="pane-agent-name">
                {session.kind === 'remote' && execMode === 'remote-native'
                  ? `${label} · SSH`
                  : label}
              </span>
              <IconChevron size={10} />
            </button>
          </Tooltip>
        </div>
      ) : (
        <div className="pane-agent-live">
          <Tooltip tip={statusTip} pos="bottom">
            <span className="pane-agent-status">
              <IconAgent size={14} />
              <KindMark kind={kind} />
              <span className="pane-agent-name">
                {session.kind === 'remote' && execMode === 'remote-native'
                  ? `${label} · SSH`
                  : label}
              </span>
            </span>
          </Tooltip>
          {pending && (
            <Tooltip tip="Review the pending approval request" pos="bottom">
              <button
                type="button"
                className="pane-agent-btn pane-agent-review"
                aria-label="Review the pending approval request"
                onClick={onReview}
              >
                <IconEye size={14} />
              </button>
            </Tooltip>
          )}
          <div className="pane-agent-seg" role="group" aria-label="Agent placement">
            {MODES.map((m) => {
              const Icon = m.icon
              return (
                <Tooltip key={m.id} tip={m.tip} pos="bottom">
                  <button
                    type="button"
                    className={`pane-agent-btn seg${agentUiMode === m.id ? ' active' : ''}`}
                    aria-label={m.tip}
                    aria-pressed={agentUiMode === m.id}
                    onClick={() =>
                      void setAgentUiMode(session.id, m.id, { kind, title: hostTitle })
                    }
                  >
                    <Icon size={13} />
                  </button>
                </Tooltip>
              )
            })}
          </div>
          <Tooltip tip={`Restart ${label} (fresh process + bridge)`} pos="bottom">
            <button
              type="button"
              className="pane-agent-btn"
              aria-label={`Restart ${label}`}
              onClick={() => restartAgent(session.id)}
            >
              <IconRefresh size={13} />
            </button>
          </Tooltip>
          <Tooltip tip={`Stop ${label}`} pos="bottom">
            <button
              type="button"
              className="pane-agent-btn pane-agent-stop"
              aria-label={`Stop ${label}`}
              onClick={onStop}
            >
              <IconAgentStop size={12} />
            </button>
          </Tooltip>
        </div>
      )}
      {menuOpen && (
        <KindMenu
          anchor={kindBtnRef.current}
          selected={kind}
          isRemote={session.kind === 'remote'}
          execMode={execMode}
          onPick={pickKind}
          onPickExecMode={pickExecMode}
          onClose={() => setMenuOpen(false)}
        />
      )}
    </div>
  )
}

function KindMenu({
  anchor,
  selected,
  isRemote,
  execMode,
  onPick,
  onPickExecMode,
  onClose
}: {
  anchor: HTMLElement | null
  selected: AgentKind
  isRemote: boolean
  execMode: AgentExecutionMode
  onPick: (kind: AgentKind) => void
  onPickExecMode: (mode: AgentExecutionMode) => void
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const kindMenu = useAgentKindMenu()
  useEscapeKey(onClose)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (menuRef.current?.contains(t) || anchor?.contains(t)) return
      onClose()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [anchor, onClose])

  if (!anchor) return null
  const r = anchor.getBoundingClientRect()
  const width = 204
  let left = r.right - width
  if (left < 8) left = r.left
  const maxLeft = window.innerWidth - width - 8
  if (left > maxLeft) left = Math.max(8, maxLeft)

  return createPortal(
    <div ref={menuRef} className="pane-agent-menu" role="menu" style={{ top: r.bottom + 6, left }}>
      {isRemote && (
        <div className="pane-agent-menu-group">
          <div className="pane-agent-menu-label">Remote runtime</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={execMode === 'local-bridge'}
            className={`pane-agent-menu-item${execMode === 'local-bridge' ? ' is-selected' : ''}`}
            disabled={runsOnlyOnHost(selected)}
            title={
              runsOnlyOnHost(selected)
                ? 'Add DevTerm tools arguments to this agent in Settings first'
                : undefined
            }
            onClick={() => onPickExecMode('local-bridge')}
          >
            <span className="pane-agent-menu-name">Local MCP bridge</span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={execMode === 'remote-native'}
            className={`pane-agent-menu-item${execMode === 'remote-native' ? ' is-selected' : ''}`}
            onClick={() => onPickExecMode('remote-native')}
          >
            <span className="pane-agent-menu-name">Run CLI on remote host</span>
          </button>
        </div>
      )}
      {kindMenu.map((group) => (
        <div key={group.group} className="pane-agent-menu-group">
          <div className="pane-agent-menu-label">{group.group}</div>
          {group.kinds.map((k) => (
            <button
              key={k}
              type="button"
              role="menuitemradio"
              aria-checked={k === selected}
              className={`pane-agent-menu-item${k === selected ? ' is-selected' : ''}`}
              onClick={() => onPick(k)}
            >
              <KindMark kind={k} />
              <span className="pane-agent-menu-name">{agentKindLabel(k)}</span>
            </button>
          ))}
        </div>
      ))}
    </div>,
    document.body
  )
}
