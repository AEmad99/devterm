import type { AgentExecutionMode, AgentHistorySession, AgentKind } from '@shared/types'
import { useLayout, DEFAULT_GROUP } from '../store/layout'
import { useSessions } from '../store/sessions'
import { toast } from '../store/toasts'
import { focusTerminal } from './terms'
import { setAgentUiMode } from './agent-ui'

type OpenListener = (historyId?: string) => void

const listeners = new Set<OpenListener>()

/**
 * Ask the main App shell to open the Agent History side-rail panel,
 * optionally pre-selecting a specific saved session record.
 */
export function openAgentHistory(historyId?: string): void {
  for (const cb of listeners) cb(historyId)
}

export function onOpenAgentHistory(cb: OpenListener): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** Human-friendly compact relative timestamp (e.g. "just now", "12m ago", "3d ago"). */
export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (diffSec < 45) return 'just now'
  const min = Math.round(diffSec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h ago`
  const day = Math.round(hr / 24)
  if (day < 30) return `${day}d ago`
  return new Date(ts).toLocaleDateString()
}

/**
 * Reopen/resume a saved agent session inside a local or remote terminal pane.
 * - If its original live session is still open, focus it and dock the agent.
 * - For local history, open a new local terminal in the saved cwd with
 *   `resumeHistoryId` set so AgentPane restores both native transcript and
 *   continuity memory.
 * - For remote history linked to a saved SSH connection, reconnect and open
 *   the agent with `resumeHistoryId` (and optionally `executionMode: 'remote-native'`
 *   to resume a pre-existing remote CLI session directly on the host).
 */
export async function resumeHistorySession(
  entry: AgentHistorySession,
  opts?: { executionMode?: AgentExecutionMode }
): Promise<boolean> {
  const sessionsState = useSessions.getState()
  const nativeResumeId =
    entry.origin && entry.origin !== 'devterm' ? entry.nativeSessionId : undefined
  const launchPayload = {
    prompt: '',
    resumeHistoryId: entry.id,
    executionMode: opts?.executionMode,
    resumeNativeSessionId: nativeResumeId
  }

  const existing = entry.lastLiveSessionId
    ? sessionsState.sessions.find((s) => s.id === entry.lastLiveSessionId && !s.closed)
    : undefined

  if (existing) {
    useLayout.getState().setActiveGroup(existing.groupId ?? DEFAULT_GROUP)
    sessionsState.setActive(existing.id)
    focusTerminal(existing.id)
    sessionsState.setAgentLaunch(existing.id, launchPayload)
    if (existing.agentUiMode) {
      sessionsState.setAgentUi(existing.id, {
        kind: entry.kind,
        executionMode: opts?.executionMode
      })
      sessionsState.bumpAgentRestart(existing.id)
    } else {
      await setAgentUiMode(existing.id, 'docked', { kind: entry.kind, title: existing.title })
    }
    return true
  }

  if (entry.sessionKind === 'local') {
    const sid = sessionsState.addLocal({
      cwd: entry.cwd,
      groupId: useLayout.getState().activeGroupId
    })
    sessionsState.setAgentLaunch(sid, launchPayload)
    await setAgentUiMode(sid, 'docked', { kind: entry.kind, title: entry.title })
    return true
  }

  // Prefer an already-live remote SSH session matching this connection or host
  // so resuming a remote-host session doesn't open a duplicate SSH tab.
  const hostMatch = sessionsState.sessions.find(
    (s) =>
      s.kind === 'remote' &&
      !s.closed &&
      s.context &&
      ((entry.connectionId && s.connectionId === entry.connectionId) ||
        s.context.hostname === entry.hostLabel ||
        s.title === entry.hostLabel ||
        entry.hostLabel.endsWith(`@${s.context.hostname}`))
  )
  if (hostMatch) {
    useLayout.getState().setActiveGroup(hostMatch.groupId ?? DEFAULT_GROUP)
    sessionsState.setActive(hostMatch.id)
    focusTerminal(hostMatch.id)
    sessionsState.setAgentLaunch(hostMatch.id, launchPayload)
    if (hostMatch.agentUiMode) {
      sessionsState.setAgentUi(hostMatch.id, {
        kind: entry.kind,
        executionMode: opts?.executionMode
      })
      sessionsState.bumpAgentRestart(hostMatch.id)
    } else {
      await setAgentUiMode(hostMatch.id, 'docked', { kind: entry.kind, title: hostMatch.title })
    }
    return true
  }

  // Remote: reopen via saved SSH connection profile when available.
  if (entry.connectionId) {
    const saved = await window.devterm.connections.list()
    const match = saved.find((c) => c.id === entry.connectionId)
    if (match) {
      const { id: _id, name: _name, ...profile } = match
      toast(`Connecting to ${match.name} to resume "${entry.title}"…`, 'info')
      const sid = await sessionsState.connectSsh(profile, {
        connectionId: match.id,
        startCwd: entry.cwd,
        groupId: useLayout.getState().activeGroupId
      })
      if (!sid) return false
      sessionsState.setAgentLaunch(sid, launchPayload)
      await setAgentUiMode(sid, 'docked', { kind: entry.kind, title: match.name })
      return true
    }
  }

  toast(
    `Reconnect to "${entry.hostLabel}" first, then click Resume to restore this remote session.`,
    'info'
  )
  return false
}

/**
 * Restart (or launch) the agent in a live session with a brand-new conversation
 * history record while preserving previous saved sessions.
 */
export async function startFreshAgentSession(sessionId: string, kind: AgentKind): Promise<void> {
  const store = useSessions.getState()
  const session = store.sessions.find((s) => s.id === sessionId)
  store.setAgentLaunch(sessionId, {
    prompt: '',
    freshSession: true
  })
  if (session?.agentUiMode) {
    store.bumpAgentRestart(sessionId)
  } else {
    await setAgentUiMode(sessionId, 'docked', { kind, title: session?.title })
  }
}
