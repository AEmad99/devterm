import { lazy, memo, Suspense, useEffect, useState } from 'react'
import type { AgentKind } from '@shared/types'
import { useSessions, type Session } from '../../store/sessions'
import { useSettings } from '../../store/settings'
import TerminalView from './TerminalView'
import { AGENT_BRIDGE_POLICY } from '../../lib/agent-ui'
import { useBridgeActivity } from '../../lib/bridge-activity'

const AgentPane = lazy(() => import('../agent/AgentPane'))
const AgentActivityPanel = lazy(() => import('../agent/AgentActivityPanel'))

/**
 * A local session: the shell is a normal PTY. Open Agent lives on the pane
 * tab strip (icon cluster). The agent occupies this pane — not a side split,
 * not an ask bar. The shell stays mounted and hidden so its PTY survives Stop.
 */
function LocalSessionView({ session, hibernated }: { session: Session; hibernated?: boolean }) {
  const [agentKind, setAgentKind] = useState<AgentKind>(
    () => session.agentKind ?? useSettings.getState().agentKind
  )
  const setAgentTask = useSessions((s) => s.setAgentTask)
  const agentUiMode = session.agentUiMode
  const agentAlive = !!agentUiMode
  const agentDocked = agentUiMode === 'docked'
  const agentActivityCollapsed = useSettings((s) => s.agentActivityCollapsed)
  const setAgentActivityCollapsed = useSettings((s) => s.setAgentActivityCollapsed)

  useEffect(() => {
    if (session.agentKind) setAgentKind(session.agentKind)
  }, [session.agentKind])

  const { entries } = useBridgeActivity(session.id, agentAlive)
  useEffect(() => {
    if (!agentAlive) return
    const latest = entries[entries.length - 1]
    if (!latest) return
    if (latest.kind === 'tool_call') {
      setAgentTask(session.id, `${latest.tool}: ${latest.detail ?? ''}`.slice(0, 120), agentKind)
    } else if (latest.kind === 'approval_request') {
      setAgentTask(session.id, 'awaiting approval', agentKind)
    } else if (latest.kind === 'approval_outcome') {
      setAgentTask(session.id, latest.ok ? 'approval granted' : 'approval denied', agentKind)
    }
  }, [entries, agentAlive, session.id, agentKind, setAgentTask])

  return (
    <div className="remote-view">
      <div className="view-body">
        <div className={`view-layer${agentDocked ? ' term-hidden' : ''}`}>
          <TerminalView session={session} hibernated={hibernated} />
        </div>
        {agentAlive && (
          <div
            className={agentDocked ? 'view-layer' : 'agent-ui-stash term-hidden'}
            aria-hidden={!agentDocked}
          >
            <Suspense fallback={null}>
              <AgentPane
                sessionId={session.id}
                kind={agentKind}
                mode={AGENT_BRIDGE_POLICY}
                active={agentDocked}
                closeOnUnmount={false}
                mirrorToStore
              />
            </Suspense>
          </div>
        )}
      </div>
      {agentDocked && (
        <div className={`agent-activity-wrap ${agentActivityCollapsed ? 'is-collapsed' : ''}`}>
          <button
            className="agent-activity-toggle"
            onClick={() => setAgentActivityCollapsed(!agentActivityCollapsed)}
            title={agentActivityCollapsed ? 'Show activity panel' : 'Hide activity panel'}
            aria-expanded={!agentActivityCollapsed}
          >
            <span className="agent-activity-toggle-glyph">
              {agentActivityCollapsed ? '▸' : '▾'}
            </span>
            <span>{agentActivityCollapsed ? 'Activity' : 'Hide activity'}</span>
          </button>
          {!agentActivityCollapsed && (
            <Suspense fallback={null}>
              <AgentActivityPanel
                sessionId={session.id}
                hostLabel={session.context?.hostname ?? session.title}
              />
            </Suspense>
          )}
        </div>
      )}
    </div>
  )
}

export default memo(LocalSessionView)
