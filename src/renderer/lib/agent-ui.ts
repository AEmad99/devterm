import { isCustomAgentKind } from '@shared/types'
import type {
  AgentEffort,
  AgentExecutionMode,
  AgentKind,
  AgentOpenResult,
  AgentUiMode,
  PolicyMode
} from '@shared/types'
import { useSessions } from '../store/sessions'
import { useSettings } from '../store/settings'
import { customAgentName, runsOnlyOnHost } from '../store/custom-agents'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * MCP bridge policy. Session UI no longer picks read_only/confirm/full —
 * those did not map onto Claude/Grok/Codex permission flags. The agent CLI
 * owns prompts; DevTerm Settings approval rules remain a hard MCP pre-check.
 */
export const AGENT_BRIDGE_POLICY: PolicyMode = 'full'

/**
 * Ensure the agent process is running for `sessionId` (idempotent open).
 * Updates session store with pty id / kind. Does not change UI mode
 * unless `uiMode` is provided.
 */
export async function ensureAgent(opts: {
  sessionId: string
  kind: AgentKind
  mode?: PolicyMode
  cols?: number
  rows?: number
  cwd?: string
  forceRestart?: boolean
  uiMode?: AgentUiMode
  initialPrompt?: string
  model?: string
  effort?: AgentEffort
  title?: string
  /**
   * Which surface the agent is bound to. Derived from the session store when
   * omitted, so callers never need to care.
   */
  sessionKind?: 'local' | 'remote'
  resumeHistoryId?: string
  freshSession?: boolean
  executionMode?: AgentExecutionMode
  resumeNativeSessionId?: string
}): Promise<AgentOpenResult> {
  const preferences = useSettings.getState().agentPreferences
  const mode = opts.mode ?? AGENT_BRIDGE_POLICY
  const session = useSessions.getState().sessions.find((x) => x.id === opts.sessionId) ?? undefined
  const sessionKind = opts.sessionKind ?? (session?.kind === 'local' ? 'local' : 'remote')
  const executionMode: AgentExecutionMode =
    sessionKind === 'local'
      ? 'local-bridge'
      : (opts.executionMode ?? session?.agentExecutionMode ?? preferences.remoteExecutionMode ?? 'local-bridge')
  const result = await window.devterm.agent.open({
    sessionId: opts.sessionId,
    kind: opts.kind,
    mode,
    preferences,
    cwd: opts.cwd,
    cols: opts.cols ?? 100,
    rows: opts.rows ?? 30,
    forceRestart: opts.forceRestart,
    initialPrompt: opts.initialPrompt,
    model: opts.model,
    effort: opts.effort,
    title: opts.title,
    sessionKind,
    browserTools: useSettings.getState().agentPreferences.browserTools !== false,
    resumeHistoryId: opts.resumeHistoryId,
    freshSession: opts.freshSession,
    executionMode,
    resumeNativeSessionId: opts.resumeNativeSessionId
  })
  useSessions.getState().setAgentUi(opts.sessionId, {
    mode: opts.uiMode,
    kind: opts.kind,
    policyMode: mode,
    ptyId: result.ptyId,
    // An agent without a choice must not change the one made for others.
    executionMode: runsOnlyOnHost(opts.kind) ? undefined : (result.executionMode ?? executionMode)
  })
  return result
}

/** Stop the agent process and clear UI placement. */
export function stopAgent(sessionId: string): void {
  window.devterm.agent.close(sessionId)
  window.devterm.agent.closeWindow(sessionId)
  useSessions.getState().setAgentUi(sessionId, { mode: null })
}

/**
 * Ask the mounted AgentPane to relaunch the agent (fresh PTY + bridge) while
 * keeping the current UI placement. Works from the pane cluster, the agent
 * overview, and the floating window (which owns a local nonce instead).
 */
export function restartAgent(sessionId: string): void {
  useSessions.getState().bumpAgentRestart(sessionId)
}

/**
 * Wait until the MCP bridge looks ready enough to accept work, or until timeout.
 * "connected" means the agent CLI has completed the MCP handshake (TUI is up).
 * "listening" is only the HTTP server — the CLI may still be drawing its banner.
 */
export async function waitForAgentBridge(
  sessionId: string,
  timeoutMs = 20000,
  opts?: { requireConnected?: boolean }
): Promise<boolean> {
  const start = Date.now()
  const requireConnected = opts?.requireConnected === true
  while (Date.now() - start < timeoutMs) {
    const st = await window.devterm.agent.status(sessionId)
    const state = st?.bridge.state
    if (state === 'connected') return true
    if (!requireConnected && state === 'listening') return true
    if (state === 'error' || state === 'stopped') return false
    await sleep(250)
  }
  return false
}

/**
 * Resolve once the PTY has gone quiet. A brand-new spawn has a silent gap
 * before the TUI prints anything — that must not count as "ready".
 */
function waitForPtyQuiet(
  ptyId: string,
  opts?: { quietMs?: number; timeoutMs?: number; requireData?: boolean }
): Promise<void> {
  const quietMs = opts?.quietMs ?? 500
  const timeoutMs = opts?.timeoutMs ?? 20000
  const requireData = opts?.requireData === true
  return new Promise((resolve) => {
    let last = Date.now()
    let seenData = !requireData
    let settled = false
    let quietTimer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(quietTimer)
      clearTimeout(limit)
      unsub()
      resolve()
    }
    const scheduleQuiet = () => {
      clearTimeout(quietTimer)
      quietTimer = setTimeout(() => {
        if (seenData && Date.now() - last >= quietMs) finish()
      }, quietMs)
    }
    const bump = () => {
      seenData = true
      last = Date.now()
      scheduleQuiet()
    }
    const unsub = window.devterm.pty.onData(ptyId, bump)
    if (!requireData) scheduleQuiet()
    const limit = setTimeout(finish, timeoutMs)
  })
}

/**
 * Type a prompt into a *running* agent PTY and submit it.
 * Text and Enter are separate writes so the TUI does not treat the burst as a paste.
 * First-launch DevTerm Agent / Pi should pass `initialPrompt` to `ensureAgent` instead.
 */
export async function injectAgentPrompt(
  sessionId: string,
  ptyId: string,
  text: string,
  opts?: { fresh?: boolean }
): Promise<void> {
  const trimmed = text.replace(/\s+$/u, '')
  if (!trimmed) return
  if (opts?.fresh) await sleep(400)
  // Wait for the bridge handshake AND PTY quiet concurrently: a fresh TUI
  // draws its banner (PTY data) while the MCP client connects, so the two
  // readiness signals overlap instead of stacking two full timeouts.
  const quiet = waitForPtyQuiet(ptyId, {
    requireData: !!opts?.fresh,
    quietMs: opts?.fresh ? 600 : 280
  })
  const ready = await waitForAgentBridge(sessionId, 20000)
  if (!ready) {
    throw new Error('Agent is not ready yet. Wait until the pane shows a prompt, then Ask again.')
  }
  await quiet
  await sleep(80)
  window.devterm.pty.input(ptyId, trimmed)
  await sleep(80)
  window.devterm.pty.input(ptyId, '\r')
  window.devterm.agentHistory.recordPrompt(sessionId, trimmed)
}

export async function setAgentUiMode(
  sessionId: string,
  mode: AgentUiMode,
  meta?: { kind?: AgentKind; title?: string }
): Promise<void> {
  const s = useSessions.getState().sessions.find((x) => x.id === sessionId)
  const kind = meta?.kind ?? s?.agentKind ?? useSettings.getState().agentKind
  const policyMode = AGENT_BRIDGE_POLICY

  if (mode === 'floating') {
    // setAgentUi reports mode to main; openWindow focuses/creates the OS window.
    useSessions.getState().setAgentUi(sessionId, { mode, kind, policyMode })
    await window.devterm.agent.openWindow({
      sessionId,
      kind,
      mode: policyMode,
      title: meta?.title ?? s?.context?.hostname ?? s?.title
    })
    return
  }

  // Docked / hidden: setAgentUi → setUiMode closes any float window without
  // treating it as a user X-close (no agent:window:closed demotion to hidden).
  useSessions.getState().setAgentUi(sessionId, { mode, kind, policyMode })
}

export function agentKindLabel(kind: AgentKind): string {
  if (isCustomAgentKind(kind)) return customAgentName(kind)
  switch (kind) {
    case 'devterm':
      return 'DevTerm Agent'
    case 'claude':
      return 'Claude'
    case 'opencode':
      return 'OpenCode'
    case 'kimi':
      return 'Kimi'
    case 'grok':
      return 'Grok'
    case 'codex':
      return 'Codex'
    case 'antigravity':
      return 'Antigravity'
    case 'muse':
      return 'Muse Code'
    case 'cursor':
      return 'Cursor'
    default:
      return 'Pi'
  }
}

/** Compact 1–2 letter mark for the tab-strip kind picker. */
export function agentKindGlyph(kind: AgentKind): string {
  if (isCustomAgentKind(kind)) return [...customAgentName(kind)][0].toUpperCase()
  switch (kind) {
    case 'devterm':
      return 'DT'
    case 'claude':
      return 'CL'
    case 'opencode':
      return 'OC'
    case 'kimi':
      return 'KI'
    case 'grok':
      return 'G'
    case 'codex':
      return 'CX'
    case 'antigravity':
      return 'AG'
    case 'muse':
      return 'MU'
    case 'cursor':
      return 'CU'
    default:
      return 'π'
  }
}
