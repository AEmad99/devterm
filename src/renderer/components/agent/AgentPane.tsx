import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { isCustomAgentKind } from '@shared/types'
import type {
  AgentBridgeStatus,
  AgentExecutionMode,
  AgentKind,
  AgentSurfaceMode,
  PolicyMode
} from '@shared/types'
import { useSessions } from '../../store/sessions'
import { useSettings } from '../../store/settings'
import { fitNow, fitSoon } from '../../lib/fit'
import { createPtyResizeGate, keepTerminalFollowTail, waitForHostBox } from '../../lib/term-follow'
import { attachRenderer, attachClipboard } from '../../lib/renderer'
import {
  createIdleChime,
  signalAttention,
  AGENT_ATTENTION_BODY,
  type AttentionNotice
} from '../../lib/attention'
import { useBridgeActivity } from '../../lib/bridge-activity'
import { agentSurface, runsOnlyOnHost, useCustomAgents } from '../../store/custom-agents'
import { AGENT_BRIDGE_POLICY, agentKindLabel, injectAgentPrompt } from '../../lib/agent-ui'
import { openAgentHistory, startFreshAgentSession } from '../../lib/agent-history-ui'
import { createPromptInputCapture } from '../../lib/prompt-capture'
import { getTheme, xtermTheme } from '../../lib/themes'
import { toast } from '../../store/toasts'

const AgentChatPane = lazy(() => import('./AgentChatPane'))

const ANSI_STRIP_RE =
  /\x1b\][^\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<=>]*[!-/]*[@-~]|[\x00-\x1f\x7f]/g

function hasPrintableOutput(chunk: string): boolean {
  return chunk.replace(ANSI_STRIP_RE, '').trim().length > 0
}

/** Live state of the agent's link to this host (what the status pill reflects). */
type BridgeState = AgentBridgeStatus['state'] | 'connecting' | 'exited'

/**
 * Build a compact agent-task string for the session tab.
 * Bridge activity detail is often `key=value` dumps (e.g.
 * `command=python3 <<'PY' …`); keep the tool name plus the useful value.
 */
function formatAgentTabTask(tool: string | undefined, detail: string | undefined): string {
  const d = (detail ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!tool) return d
  if (!d) return tool

  const commandEq = d.match(/(?:^|\s)command=([\s\S]+)$/)
  if (commandEq) {
    const cmd = commandEq[1].replace(/\s+\w[\w]*=\S+\s*$/, '').trim()
    return `${tool}: ${cmd}`
  }
  const pathEq = d.match(/(?:^|\s)path=(\S+)/)
  if (pathEq) return `${tool}: ${pathEq[1]}`

  // Generic first key=value — drop the key name noise.
  const firstKv = d.match(/^([a-zA-Z_][\w]*)=(.*)$/)
  if (firstKv) return `${tool}: ${firstKv[2]}`

  return `${tool}: ${d}`
}

export interface AgentPaneProps {
  sessionId: string
  kind: AgentKind
  mode?: PolicyMode
  /** When false, the pane is display-only (stashed / non-active surface). */
  active?: boolean
  /**
   * When false, unmounting leaves the agent process running (mode switches).
   * Parent must call agent.close when the operator fully stops the agent.
   */
  closeOnUnmount?: boolean
  /** Mirror bridge/task into the main sessions store (skip in floating window). */
  mirrorToStore?: boolean
  /** Floating window: explicit local/remote because that renderer has no store. */
  sessionKindOverride?: 'local' | 'remote'
  /** Floating window: external restart signal (header button). */
  restartSignal?: number
  /** Extra controls rendered in the status bar (mode buttons). */
  toolbar?: ReactNode
}

/**
 * Unified agent pane: renders the T3 Code-style structured Chat pane (with
 * `@file` mentions across all 10 agents, local and remote SSH) by default, with
 * a one-click toggle to the interactive PTY Terminal TUI (`CLI`).
 */
export default function AgentPane(props: AgentPaneProps) {
  const preferred = useSettings((s) => s.agentPreferences.surfaceMode)
  // Re-render when a chat command is added or removed in Settings.
  useCustomAgents((s) => s.profiles)
  const surfaceMode = agentSurface(props.kind, preferred)
  const setAgentPreferences = useSettings((s) => s.setAgentPreferences)

  const handleSwitchSurface = (next: AgentSurfaceMode) => {
    setAgentPreferences({ surfaceMode: next })
  }

  if (surfaceMode === 'chat') {
    return (
      <Suspense fallback={null}>
        <AgentChatPane
          sessionId={props.sessionId}
          kind={props.kind}
          active={props.active}
          mirrorToStore={props.mirrorToStore}
          sessionKindOverride={props.sessionKindOverride}
          onSwitchSurface={handleSwitchSurface}
          toolbar={props.toolbar}
        />
      </Suspense>
    )
  }

  return <AgentTerminalPane {...props} onSwitchSurface={handleSwitchSurface} />
}

/**
 * Runs the embedded DevTerm Agent or a fallback coding-agent CLI in a node-pty,
 * wired to the in-process MCP bridge for this session. The pane is a plain
 * terminal; the status pill is driven by the bridge's actual HTTP/SSE state.
 *
 * Lifecycle: open is **idempotent** unless `forceRestart` (Restart button).
 * Unmount does **not** stop the agent when `closeOnUnmount` is false — that
 * lets UI modes (docked / floating / hidden) share one process.
 */
function AgentTerminalPane({
  sessionId,
  kind,
  mode = AGENT_BRIDGE_POLICY,
  active = true,
  closeOnUnmount = false,
  mirrorToStore = true,
  sessionKindOverride,
  restartSignal,
  toolbar,
  onSwitchSurface
}: AgentPaneProps & { onSwitchSurface: (mode: AgentSurfaceMode) => void }) {
  const isCustom = isCustomAgentKind(kind)
  const hasChat = agentSurface(kind) === 'chat'
  const label = isCustom ? agentKindLabel(kind) : agentKindLabel(kind).replace(/ Agent$/, '')
  const hostRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const tailRef = useRef<ReturnType<typeof keepTerminalFollowTail> | null>(null)
  const pushFitRef = useRef<(() => void) | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  const themeId = useSettings((s) => s.themeId)
  const terminalBg = useSettings((s) => s.terminalBg)
  const [bridge, setBridge] = useState<BridgeState>('connecting')
  const [bridgeMessage, setBridgeMessage] = useState<string | undefined>()
  const [mcpUrl, setMcpUrl] = useState<string | undefined>()
  const [lastHeartbeatAt, setLastHeartbeatAt] = useState<number | undefined>()
  const [historyId, setHistoryId] = useState<string | undefined>()
  const [memoryHint, setMemoryHint] = useState<string | undefined>()
  const [ptyAlive, setPtyAlive] = useState(false)
  const [executionMode, setExecutionMode] = useState<AgentExecutionMode>('local-bridge')
  const [localRestartNonce, setLocalRestartNonce] = useState(0)
  // The main window's AgentPane restarts via the session store (so the pane
  // cluster and agent overview can trigger it); the floating window keeps a
  // local nonce because its renderer has no session record.
  const storeRestartNonce = useSessions(
    (s) => s.sessions.find((x) => x.id === sessionId)?.agentRestartNonce ?? 0
  )
  const restartNonce = mirrorToStore ? storeRestartNonce : localRestartNonce + (restartSignal ?? 0)
  const hostClosed = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.closed ?? false)
  const storeSessionKind = useSessions(
    (s) => s.sessions.find((x) => x.id === sessionId)?.kind ?? 'remote'
  )
  const isLocal = (sessionKindOverride ?? storeSessionKind) === 'local'
  // The operator's live shell cwd (tracked from OSC 7 in TerminalView). Pushed
  // to main so the agent's commands follow the operator's `cd`. Kept out of the
  // agent-launch effect's deps so a `cd` never restarts the agent.
  const cwd = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.cwd)
  const setAgentBridgeState = useSessions((s) => s.setAgentBridgeState)
  const setAgentTask = useSessions((s) => s.setAgentTask)
  const setAgentUi = useSessions((s) => s.setAgentUi)
  const setAgentExited = useSessions((s) => s.setAgentExited)
  const { entries } = useBridgeActivity(sessionId)

  // Surface the latest agent activity in the session tab.
  useEffect(() => {
    if (!mirrorToStore) return
    const latest = entries[entries.length - 1]
    if (!latest) return
    if (latest.kind === 'tool_call') {
      const task = formatAgentTabTask(latest.tool, latest.detail)
      setAgentTask(sessionId, task, kind)
    } else if (latest.kind === 'approval_request') {
      setAgentTask(sessionId, 'awaiting approval', kind)
    } else if (latest.kind === 'approval_outcome') {
      setAgentTask(sessionId, latest.ok ? 'approval granted' : 'approval denied', kind)
    }
  }, [entries, sessionId, kind, setAgentTask, mirrorToStore])

  useEffect(() => {
    return window.devterm.agent.onBridgeStatus(sessionId, (status) => {
      setBridge(status.state)
      setBridgeMessage(status.message)
      if (status.mcpUrl) setMcpUrl(status.mcpUrl)
      setLastHeartbeatAt(status.lastHeartbeatAt)
      if (mirrorToStore) {
        setAgentBridgeState(sessionId, status.state)
        if (status.state === 'stopped' || status.state === 'error') {
          setAgentTask(sessionId, undefined, kind)
        }
      }
    })
  }, [sessionId, kind, setAgentBridgeState, setAgentTask, mirrorToStore])

  // Mirror the live cwd to main on every change (and on mount).
  useEffect(() => {
    if (cwd) window.devterm.agent.setCwd(sessionId, cwd)
  }, [sessionId, cwd])

  // Theme changes must not recreate the terminal or agent process. This also
  // updates an already-open floating AgentWindow after its settings store
  // receives the cross-window localStorage event.
  useEffect(() => {
    const term = terminalRef.current
    if (!term) return
    term.options.theme = xtermTheme(getTheme(themeId), terminalBg)
  }, [terminalBg, themeId])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    setBridge('connecting')
    setBridgeMessage(undefined)
    setMcpUrl(undefined)
    setLastHeartbeatAt(undefined)
    setPtyAlive(false)
    setExecutionMode('local-bridge')

    const term = new Terminal({
      fontFamily: 'Cascadia Code, Consolas, "Courier New", monospace',
      fontSize: 13,
      cursorBlink: true,
      cursorInactiveStyle: 'outline',
      allowProposedApi: true,
      theme: (() => {
        const { themeId: initialThemeId, terminalBg: initialBg } = useSettings.getState()
        return xtermTheme(getTheme(initialThemeId), initialBg)
      })()
    })
    terminalRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    const disposeRenderer = attachRenderer(term)
    const disposeClipboard = attachClipboard(term, host, {
      sessionId,
      agentPty: true
    })
    let ptyId = ''
    const tail = keepTerminalFollowTail(term, host)
    tailRef.current = tail
    const resizeGate = createPtyResizeGate((cols, rows) => {
      if (!ptyId) return
      window.devterm.pty.resize(ptyId, cols, rows)
    })
    const pushFit = () => {
      if (!activeRef.current) return
      tail.beforeResize()
      if (!fitNow(fit, host)) return
      tail.afterResize()
      resizeGate.push(term.cols, term.rows)
    }
    pushFitRef.current = pushFit
    tail.beforeResize()
    fitNow(fit, host)
    tail.afterResize()
    const forceRestart = restartNonce > 0
    const localCwd = useSessions.getState().sessions.find((x) => x.id === sessionId)?.cwd
    term.write(
      forceRestart
        ? `\x1b[90mRestarting ${label} agent...\x1b[0m\r\n`
        : isLocal
          ? `\x1b[90mStarting ${label} agent in ${localCwd || 'this folder'}...\x1b[0m\r\n`
          : runsOnlyOnHost(kind)
            ? `\x1b[90mStarting ${label} on this host...\x1b[0m\r\n`
            : `\x1b[90mStarting ${label} agent bridged to this host...\x1b[0m\r\n`
    )

    let disposed = false
    const cleanups: Array<() => void> = [
      disposeRenderer,
      disposeClipboard,
      () => tail.dispose(),
      () => resizeGate.dispose(),
      () => {
        if (tailRef.current === tail) tailRef.current = null
      }
    ]

    ;(async () => {
      await waitForHostBox(host)
      if (disposed) return
      tail.beforeResize()
      fitNow(fit, host)
      tail.afterResize()
      // Delegated sessions carry a one-time prompt/model/effort on the
      // renderer session. Consume it before opening so reconnects and UI mode
      // remounts never submit the handoff twice.
      const launch = useSessions.getState().consumeAgentLaunch(sessionId)
      const acknowledge = (ok: boolean, error?: string) => {
        if (!launch?.requestId) return
        window.devterm.agent.ackDelegate({
          requestId: launch.requestId,
          sessionId,
          ok,
          error
        })
      }
      try {
        const live = useSessions.getState().sessions.find((x) => x.id === sessionId)
        const prefs = useSettings.getState().agentPreferences
        const requestedExecutionMode = isLocal
          ? 'local-bridge'
          : runsOnlyOnHost(kind)
            ? 'remote-native'
            : (launch?.executionMode ??
              live?.agentExecutionMode ??
              prefs.remoteExecutionMode ??
              'local-bridge')
        const opened = await window.devterm.agent.open({
          sessionId,
          kind,
          mode,
          preferences: prefs,
          cwd: live?.cwd,
          cols: term.cols,
          rows: term.rows,
          forceRestart,
          initialPrompt: launch?.prompt || undefined,
          model: launch?.model,
          effort: launch?.effort,
          title: live?.title,
          sessionKind: isLocal ? 'local' : 'remote',
          browserTools: prefs.browserTools !== false,
          resumeHistoryId: launch?.resumeHistoryId,
          freshSession: launch?.freshSession,
          executionMode: requestedExecutionMode,
          resumeNativeSessionId: launch?.resumeNativeSessionId
        })
        ptyId = opened.ptyId
        const url = opened.mcpUrl
        const reused = opened.reused
        const promptDelivered = opened.promptDelivered
        const activeExecMode: AgentExecutionMode = opened.executionMode ?? requestedExecutionMode
        resizeGate.seed(term.cols, term.rows)
        if (disposed) {
          acknowledge(false, 'The delegated agent pane was closed before it could start.')
          // Only kill if we were asked to own the lifecycle.
          if (closeOnUnmount) window.devterm.agent.close(sessionId)
          return
        }
        acknowledge(true)
        if (mirrorToStore) {
          setAgentUi(sessionId, {
            kind,
            policyMode: mode,
            ptyId,
            // An agent without a choice must not change the one made for others.
            executionMode: runsOnlyOnHost(kind) ? undefined : activeExecMode
          })
          setAgentExited(sessionId, false)
          useSessions.getState().setAgentStartError(sessionId, undefined)
          useSessions.getState().setAgentHistoryId(sessionId, opened.historyId)
        }
        setMcpUrl(url)
        setHistoryId(opened.historyId)
        setMemoryHint(opened.memoryHint)
        setExecutionMode(activeExecMode)
        if (reused) {
          setPtyAlive(true)
          void window.devterm.agent
            .status(sessionId)
            .then((st) => {
              if (disposed || !st) return
              setBridge(st.bridge.state)
              setBridgeMessage(st.bridge.message)
              if (st.bridge.mcpUrl) setMcpUrl(st.bridge.mcpUrl)
              setLastHeartbeatAt(st.bridge.lastHeartbeatAt)
              if (st.executionMode) setExecutionMode(st.executionMode)
            })
            .catch(() => undefined)
        } else {
          setBridge((cur) =>
            cur === 'connecting'
              ? activeExecMode === 'remote-native'
                ? 'connected'
                : 'listening'
              : cur
          )
        }
        if (reused) {
          term.write(
            activeExecMode === 'remote-native'
              ? `\x1b[90mReattached to remote ${label} CLI on host.\x1b[0m\r\n`
              : `\x1b[90mReattached to running ${label} agent${isCustom && !url ? '' : ` (MCP: ${url || '…'})`}.\x1b[0m\r\n`
          )
        } else {
          const toolNote =
            isCustom && activeExecMode === 'local-bridge'
              ? !url
                ? 'uses its own tools; DevTerm browser tools are not connected'
                : isLocal
                  ? 'its own tools; browser via MCP'
                  : 'use the devterm MCP tools for host work; its own tools run on this computer'
              : activeExecMode === 'remote-native'
              ? 'running directly on remote host over SSH'
              : isLocal
                ? kind === 'devterm' || kind === 'pi'
                  ? 'native local tools; in-app browser via MCP'
                  : 'native local tools; browser via MCP'
                : kind === 'devterm'
                  ? 'embedded multi-provider runtime, MCP-only host tools'
                  : kind === 'claude'
                    ? 'local file tools scratch-only'
                    : kind === 'opencode'
                      ? 'built-in tools off, MCP devterm server'
                      : kind === 'kimi'
                        ? 'use mcp__devterm__* tools for host work'
                        : kind === 'grok'
                          ? 'built-in tools off, MCP devterm server'
                          : kind === 'codex'
                            ? 'built-in tools off, MCP devterm server'
                            : kind === 'antigravity'
                              ? 'use mcp__devterm__* tools for host work'
                              : kind === 'muse'
                                ? 'Muse --yolo; built-in shell and writes off, MCP devterm server'
                                : kind === 'cursor'
                                  ? 'Cursor --yolo --approve-mcps; MCP devterm server'
                                  : 'built-in tools off'
          term.write(
            activeExecMode === 'remote-native'
              ? `\x1b[90mRemote host CLI: ${isCustom ? label : kind} (${toolNote})\x1b[0m\r\n`
              : isLocal
                ? `\x1b[90m${toolNote}${url ? ` | browser MCP: ${url}` : ''}\x1b[0m\r\n`
                : `\x1b[90mMCP bridge: ${url} | agent: ${isCustom ? label : kind} (${toolNote})\x1b[0m\r\n`
          )
          if (opened.memoryHint) {
            term.write(`\x1b[90m${opened.memoryHint}\x1b[0m\r\n`)
          }
        }
        const attention = createIdleChime({
          sessionId,
          makeNotice: () => {
            const s = useSessions.getState().sessions.find((x) => x.id === sessionId)
            const hostName = s?.context?.hostname || s?.title || 'host'
            return { title: `${label} · ${hostName}`, body: AGENT_ATTENTION_BODY }
          },
          // Alert on the surface that owns the live process:
          //  • floating window → local chime + main-process badge/OS signal
          //  • main window when docked/hidden → chime + badge directly
          //  • stashed main pane while the float runs → badge only (no double chime)
          notify: (notice: AttentionNotice) => {
            if (!mirrorToStore) {
              signalAttention(sessionId, notice, { chimeOnly: true })
              window.devterm.window.agentAttention?.(sessionId, notice)
              return
            }
            const mode = useSessions
              .getState()
              .sessions.find((x) => x.id === sessionId)?.agentUiMode
            signalAttention(sessionId, notice, { badgeOnly: mode === 'floating' })
          }
        })
        cleanups.push(attention.dispose)
        let seenPrintable = Boolean(reused)
        cleanups.push(
          window.devterm.pty.onData(ptyId, (d) => {
            if (!seenPrintable && hasPrintableOutput(d)) {
              seenPrintable = true
              setPtyAlive(true)
            }
            // Always feed idle detection, even on the stashed/hidden surface:
            // an agent that finishes while hidden still needs its tab badge.
            attention.feed(d)
            term.write(d)
          })
        )
        cleanups.push(
          window.devterm.pty.onExit(ptyId, ({ exitCode }) => {
            setPtyAlive(false)
            setBridge('exited')
            setBridgeMessage(`${label} exited with code ${exitCode}`)
            if (mirrorToStore) {
              setAgentExited(sessionId, true)
              // A crash while the operator is elsewhere should surface like a
              // finished turn; an intentional Stop unmounts first, so this
              // only fires for genuine exits.
              const stillOwned = !!useSessions.getState().sessions.find((x) => x.id === sessionId)
                ?.agentUiMode
              if (stillOwned) {
                signalAttention(
                  sessionId,
                  {
                    title: `${label} exited`,
                    body: `Exited with code ${exitCode}. Restart it from the agent controls.`
                  },
                  { badgeOnly: true }
                )
              }
            }
            term.write(
              '\x1b[?1049l' +
                '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l' +
                '\x1b[?2004l' +
                '\x1b[?1004l' +
                '\x1b[0m' +
                '\x1b[?25h'
            )
            term.write(`\r\n\x1b[90m[${isCustom ? label : kind} exited with code ${exitCode}]\x1b[0m\r\n`)
          })
        )
        if (launch?.prompt && promptDelivered !== true && !reused) {
          // Launchers that cannot pass the first message on the command line
          // (Kimi's `-p` is headless-only; oversized CLI-arg prompts) need the
          // task typed into the TUI once it is ready. Every other launcher
          // reports promptDelivered and skips this entirely.
          void injectAgentPrompt(sessionId, ptyId, launch.prompt, { fresh: true }).catch(
            (error) => {
              term.write(
                `\r\n\x1b[31m[failed to deliver delegated prompt: ${String(
                  (error as Error).message || error
                )}]\x1b[0m\r\n`
              )
            }
          )
        }
        const promptCapture = createPromptInputCapture((captured) => {
          window.devterm.agentHistory.recordPrompt(sessionId, captured)
        })
        const inputDisposable = term.onData((d) => {
          // Only the active surface drives the PTY (avoids double input when
          // a stashed main pane coexists with a floating window).
          if (!activeRef.current) return
          attention.setArmed(true)
          attention.onInput()
          promptCapture.feed(d)
          window.devterm.pty.input(ptyId, d)
        })
        cleanups.push(() => {
          promptCapture.reset()
          inputDisposable.dispose()
        })
        const ro = new ResizeObserver(() => pushFit())
        ro.observe(host)
        const onWin = () => pushFit()
        window.addEventListener('resize', onWin)
        cleanups.push(() => {
          ro.disconnect()
          window.removeEventListener('resize', onWin)
        })
        fitSoon(fit, host, pushFit)
      } catch (e) {
        const msg = String((e as Error).message || e)
        acknowledge(false, msg)
        setBridge('error')
        setBridgeMessage(msg)
        if (mirrorToStore) {
          useSessions.getState().setAgentStartError(sessionId, msg)
          setAgentTask(sessionId, 'failed to start', kind)
          toast(`Agent failed to start: ${msg}`, 'err')
        }
        term.write(`\r\n\x1b[31m[failed to start ${isCustom ? label : kind}: ${msg}]\x1b[0m\r\n`)
        const cliName = kind === 'antigravity' ? 'agy' : kind === 'cursor' ? 'cursor-agent' : kind
        // Errors of a custom agent already name its command and where to change it.
        if (!isCustom) {
          term.write(
            kind === 'devterm'
              ? `\x1b[90mAuthenticate with /login or a provider API-key environment variable, then retry. DevTerm does not store model credentials.\x1b[0m\r\n`
              : `\x1b[90mIs the \`${cliName}\` CLI installed and on PATH? Authenticated with an API key or /login? Is the SSH session connected?\x1b[0m\r\n`
          )
        }
        if (launch?.requestId) useSessions.getState().close(sessionId)
      }
    })()

    return () => {
      disposed = true
      cleanups.forEach((fn) => fn())
      if (closeOnUnmount) {
        window.devterm.agent.close(sessionId)
        if (mirrorToStore) {
          setAgentBridgeState(sessionId, 'stopped')
          setAgentTask(sessionId, undefined, kind)
        }
      }
      if (terminalRef.current === term) terminalRef.current = null
      term.dispose()
    }
    // restartNonce intentionally triggers a full relaunch with forceRestart.
    // closeOnUnmount / mirrorToStore are fixed for a given mount site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, label, mode, restartNonce, sessionId])

  // When becoming active after stash/float, re-fit so the PTY matches the viewport
  // and put the transcript back on the tail if the operator had not scrolled away.
  useEffect(() => {
    if (!active) return
    const t = window.setTimeout(() => {
      pushFitRef.current?.()
      tailRef.current?.afterResize()
    }, 60)
    return () => window.clearTimeout(t)
  }, [active])

  const mcpRejected =
    bridge === 'listening' && typeof bridgeMessage === 'string' && /^Rejected MCP/i.test(bridgeMessage)
  const pill = hostClosed
    ? { tone: 'down', text: 'Host disconnected' }
    : executionMode === 'remote-native' && bridge !== 'exited' && bridge !== 'error' && bridge !== 'stopped'
      ? bridge === 'connecting'
        ? { tone: 'busy', text: 'Connecting...' }
        : { tone: 'ok', text: 'Remote CLI' }
      : bridge === 'connecting'
        ? { tone: 'busy', text: 'Connecting...' }
        : bridge === 'starting'
          ? { tone: 'busy', text: 'Starting bridge' }
          : bridge === 'listening'
            ? mcpRejected
              ? { tone: 'down', text: 'MCP rejected' }
              : ptyAlive
                ? isLocal
                  ? { tone: 'ok', text: 'Local agent' }
                  : { tone: 'idle', text: 'MCP standby' }
                : { tone: 'busy', text: 'Starting agent…' }
            : bridge === 'connected'
              ? { tone: 'ok', text: isLocal ? 'Local agent' : 'Bridge connected' }
              : bridge === 'disconnected'
                ? { tone: 'down', text: 'Bridge disconnected' }
                : bridge === 'stopped'
                  ? { tone: 'idle', text: 'Bridge stopped' }
                  : bridge === 'exited'
                    ? { tone: 'idle', text: 'Agent exited' }
                    : { tone: 'down', text: 'Failed to start' }
  const sshReconnectInProgress =
    bridge === 'disconnected' && /^SSH (?:disconnected; )?reconnecting/.test(bridgeMessage ?? '')
  const healthyStandby = bridge === 'listening' && ptyAlive && !mcpRejected && isLocal
  const canRestart =
    !hostClosed &&
    bridge !== 'connecting' &&
    bridge !== 'starting' &&
    bridge !== 'connected' &&
    !healthyStandby &&
    !sshReconnectInProgress
  const statusTitle = [
    bridgeMessage && bridge === 'listening' && ptyAlive && !mcpRejected
      ? isLocal
        ? 'Local agent running (in-app browser MCP bridge is ready on demand)'
        : 'Agent running; MCP bridge is listening (some CLIs connect on first tool call or after accepting a workspace trust/login prompt)'
      : bridgeMessage,
    memoryHint,
    mcpUrl,
    lastHeartbeatAt
      ? `Last heartbeat: ${new Date(lastHeartbeatAt).toLocaleTimeString()}`
      : undefined
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div className={`agent-pane${active ? '' : ' is-inactive'}`}>
      <div
        className={`agent-status agent-status--${pill.tone}`}
        role="status"
        title={
          statusTitle ||
          (isLocal
            ? isCustom
              ? 'Custom agent running on this computer'
              : 'Native local agent (browser tools use MCP)'
            : 'Live state of the agent bridge to this host')
        }
      >
        <span className="agent-dot" />
        <span className="agent-status-text">{pill.text}</span>
        {canRestart && (
          <button
            className="agent-restart"
            title="Restart the agent and reconnect the MCP bridge"
            onClick={() => {
              if (mirrorToStore) useSessions.getState().bumpAgentRestart(sessionId)
              else setLocalRestartNonce((n) => n + 1)
            }}
          >
            Restart
          </button>
        )}
        <div className="agent-status-toolbar">
          <div className="agent-chat-mode-seg" role="group" aria-label="Agent surface">
            <button
              type="button"
              className="agent-chat-seg-btn"
              disabled={!hasChat}
              title={
                hasChat
                  ? 'Switch to structured Chat pane with @file mentions'
                  : 'This agent has no chat command. You can add one in Settings → DevTerm Agent.'
              }
              onClick={() => onSwitchSurface('chat')}
            >
              Chat
            </button>
            <button
              type="button"
              className="agent-chat-seg-btn active"
              title="Interactive CLI terminal TUI"
            >
              CLI
            </button>
          </div>
          {mirrorToStore && (
            <>
              <button
                type="button"
                className="agent-restart"
                title="Open Agent History to inspect transcripts, verify memory, or resume another session"
                onClick={() => openAgentHistory(historyId)}
              >
                History
              </button>
              <button
                type="button"
                className="agent-restart"
                title="Start a brand-new conversation (previous session stays saved in Agent History)"
                onClick={() => void startFreshAgentSession(sessionId, kind)}
              >
                New
              </button>
            </>
          )}
          {toolbar}
        </div>
      </div>
      <div className="terminal-host agent-host" ref={hostRef} />
    </div>
  )
}
