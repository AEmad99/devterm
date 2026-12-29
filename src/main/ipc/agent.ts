import { ipcMain, BrowserWindow, app, dialog, net, type OpenDialogOptions } from 'electron'
import { createHash, randomUUID } from 'crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, isAbsolute, join } from 'path'
import {
  isCustomAgentKind,
  IPC,
  type AgentDelegateAck,
  type AgentDelegateRequest,
  type AgentDelegateResult,
  type AgentEffort,
  type AgentExecutionMode,
  type AgentHistoryDetail,
  type AgentHistoryFilter,
  type AgentHistoryRemoteScanResult,
  type AgentListEntry,
  type AgentBridgeStatus,
  type AgentOpenOpts,
  type AgentOpenResult,
  type AgentSessionStatus,
  type AgentTrustedSkill,
  type AgentUiMode,
  type AgentWindowOpenOpts,
  type ConfirmRequest,
  type HostContext,
  type SSHStatus
} from '@shared/types'
import { McpBridge } from '../mcp/server'
import type { ConfirmOutcome } from '../mcp/tools'
import type { HistoryToolsDeps } from '../mcp/tools-history'
import type { AgentHandoffInput } from '../mcp/tools-agent'
import { buildAgentHandoffPrompt } from '../mcp/tools-agent'
import { Policy } from '../mcp/policy'
import * as approvalRules from '../agent/approval-rules'
import * as bridgeActivity from '../agent/bridge-activity'
import { AgentHistoryStore } from '../agent/session-history'
import {
  buildAgentsMd,
  deriveAgentSessionId,
  deriveLocalAgentSessionId,
  getBuiltinAgentCapabilities,
  prepareAgentLaunch,
  prepareBuiltinAgentLaunch,
  resolveLocalSpawnCwd,
  sweepStaleAgentTempDirs,
  type AgentLaunchExtras
} from '../agent/launch'
import { resolveAgentWorkspaceDir, sweepStaleRuntimeFiles } from '../agent/workspace-dirs'
import { fetchRemoteTranscriptContent, scanRemoteAgentSessions } from '../agent/remote-sessions'
import { buildRemoteNativeAgentCommand } from '../agent/remote-native'
import { buildCustomAgentMd, buildLocalNativeMd, localBrowserToolPrefix } from '../agent/context'
import { agentBinLabel, assertAgentBinAvailable, normalizeHandoffModel } from '../agent/agent-bin'
import { AgentUpdater, isUpdatableAgent } from '../agent/updates'
import { resolveLocalStart, resolveRemoteStart, runsOnlyOnHost } from '../agent/agent-start'
import { agentProfiles } from '../agent/agent-profiles'
import { prepareCustomLaunch } from '../agent/custom-launch'
import { buildClaudeMd, prepareClaudeLaunch } from '../agent/claude-launch'
import { buildKimiMd, prepareKimiLaunch } from '../agent/kimi-launch'
import { buildOpencodeMd, prepareOpencodeLaunch } from '../agent/opencode-launch'
import { buildGrokMd, prepareGrokLaunch } from '../agent/grok-launch'
import { buildCodexMd, prepareCodexLaunch } from '../agent/codex-launch'
import { buildAntigravityMd, prepareAntigravityLaunch } from '../agent/antigravity-launch'
import { buildMuseMd, prepareMuseLaunch } from '../agent/muse-launch'
import { buildCursorMd, prepareCursorLaunch } from '../agent/cursor-launch'
import {
  LocalHostBackend,
  SshHostBackend,
  localContext as buildLocalContext
} from '../agent/host-backend'
import { browserControl } from '../browser/control-instance'
import type { SSHManager } from '../ssh/manager'
import type { PtyManager } from '../pty/manager'
import { broadcast } from './broadcast'
import { loadWindowAppearance } from './window'
import { loadAppIcon, resolveAppIconPath } from '../app-icon'
import { AgentChatManager } from '../agent/chat/manager'
import { clearWorkspaceFileCache, searchSessionWorkspaceFiles } from '../agent/workspace-files'
import type {
  AgentChatResumeOpts,
  AgentChatSendOpts,
  AgentChatState,
  WorkspaceFileSearchResult
} from '@shared/types'

interface AgentSession {
  bridge?: McpBridge
  executionMode: AgentExecutionMode
  ptyId: string
  cleanup: () => void
  /** True between SSH `closed` and `reconnected`. Tools return a clear retry-msg. */
  sshDown: boolean
  /** Host context at bridge start; falls back when SSH is briefly between states. */
  lastContext: HostContext
  /** Disposers for the SSH status + PTY exit subscriptions. */
  sshDispose?: () => void
  ptyDispose?: () => void
  /** Disposer for history activity/output recording. */
  historyDispose?: () => void
  /** Persistent history session record id bound to this live run. */
  historyId?: string
  /** True if this launch resumed prior memory or a native transcript. */
  resumedFromHistory?: boolean
  /** Short memory status note returned on attach/reuse. */
  memoryHint?: string
  /** Set when the agent PTY exits; drives auto-restart on SSH reconnect. */
  agentExited: boolean
  /** Last launch opts (for the auto-restart-after-reconnect path). */
  lastOpts?: AgentOpenOpts
  /** Whether the launcher passed the first message on the CLI (no PTY inject). */
  promptDelivered?: boolean
  /** Last bridge status emitted; reused for `sshDown` mirror so the UI sees it. */
  lastBridgeStatus?: AgentBridgeStatus
}

const floatWindowStatePath = (): string => join(app.getPath('userData'), 'agent-window-state.json')

/** Last floating-agent window geometry (shared by all floats). */
function loadFloatWindowState(): {
  width: number
  height: number
  x?: number
  y?: number
} {
  const fallback = { width: 720, height: 640 }
  try {
    const raw = JSON.parse(readFileSync(floatWindowStatePath(), 'utf8')) as Record<string, unknown>
    return {
      width: typeof raw.width === 'number' && raw.width >= 420 ? raw.width : fallback.width,
      height: typeof raw.height === 'number' && raw.height >= 320 ? raw.height : fallback.height,
      x: typeof raw.x === 'number' ? raw.x : undefined,
      y: typeof raw.y === 'number' ? raw.y : undefined
    }
  } catch {
    return fallback
  }
}

function saveFloatWindowState(win: BrowserWindow): void {
  try {
    const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds()
    writeFileSync(
      floatWindowStatePath(),
      JSON.stringify({ width: b.width, height: b.height, x: b.x, y: b.y })
    )
  } catch {
    /* best-effort */
  }
}

/** Where the agent runs. */
function executionModeFor(opts: AgentOpenOpts): AgentExecutionMode {
  if (opts.sessionKind === 'local') return 'local-bridge'
  if (runsOnlyOnHost(opts.kind)) return 'remote-native'
  return opts.executionMode ?? opts.preferences?.remoteExecutionMode ?? 'local-bridge'
}

const MAX_DELEGATED_AGENTS_PER_SOURCE = 4
// Renderer ack budget for a delegated launch: the ack now fires only after the
// new pane's `agent.open` resolves (not on tab placement), so allow time for a
// cold CLI spawn + bridge listen on Windows. Failures still report immediately.
const HANDOFF_WAIT_MS = 30000
const AGENT_READY_WAIT_MS = 20000

const AGENT_EFFORTS: readonly AgentEffort[] = ['low', 'medium', 'high', 'max']
const AGENT_KINDS: readonly AgentOpenOpts['kind'][] = [
  'devterm',
  'pi',
  'claude',
  'opencode',
  'kimi',
  'grok',
  'codex',
  'antigravity',
  'muse',
  'cursor'
]

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface AgentController {
  /**
   * Tear down every active agent session (kill PTYs, stop bridges, remove
   * temp dirs). Returns a promise that resolves once all bridges have
   * actually closed; callers may fire-and-forget if they don't need to
   * wait for the async bridge shutdown to finish.
   */
  closeAll: () => Promise<void>
  /** Number of agent processes still alive (for the quit confirmation). */
  runningCount: () => number
}

export function registerAgentIpc(
  ssh: SSHManager,
  pty: PtyManager,
  getWindow: () => BrowserWindow | null
): AgentController {
  // Crash-path backstop: sweep legacy tmpdir() agent directories and any stale
  // per-run MCP credential files under userData/agent-runtime/.
  const dataRoot = app.getPath('userData')
  sweepStaleAgentTempDirs()
  sweepStaleRuntimeFiles(dataRoot)

  const sessions = new Map<string, AgentSession>()
  let historyNotifyTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleHistoryNotify = () => {
    if (historyNotifyTimer) return
    historyNotifyTimer = setTimeout(() => {
      historyNotifyTimer = undefined
      broadcast(IPC.agentHistoryChanged)
    }, 150)
  }
  const historyStore = new AgentHistoryStore({
    baseDir: dataRoot,
    nativeSessionDir: join(dataRoot, 'agent-sessions'),
    scanGlobalCliHomes: true,
    onChanged: scheduleHistoryNotify
  })

  const remoteScanAt = new Map<string, number>()
  const scanningRemotes = new Set<string>()
  const REMOTE_SCAN_TTL_MS = 5 * 60 * 1000

  const scanRemoteSession = async (sshSessionId: string): Promise<AgentHistoryRemoteScanResult> => {
    if (!sshSessionId) {
      return { discovered: 0, sessions: [], error: 'Missing SSH session id.' }
    }
    const ctx = ssh.getContext(sshSessionId)
    if (!ctx) {
      return { discovered: 0, sessions: [], error: 'SSH session is not connected.' }
    }
    const profile = ssh.getProfile(sshSessionId)
    const hostKey = deriveAgentSessionId(sshSessionId, profile)
    const hostLabel = profile
      ? `${profile.username}@${profile.host}${profile.port && profile.port !== 22 ? `:${profile.port}` : ''}`
      : ctx.hostname || 'remote'
    const scanned = await scanRemoteAgentSessions(ssh, sshSessionId, {
      hostKey,
      hostLabel,
      connectionId: profile?.id
    })
    remoteScanAt.set(sshSessionId, Date.now())
    const upserted = historyStore.upsertRemoteDiscoveredSessions(scanned.sessions)
    return {
      discovered: upserted.length,
      sessions: upserted,
      ...(scanned.error ? { error: scanned.error } : {})
    }
  }

  const triggerBackgroundRemoteScans = (): void => {
    const liveIds = new Set(ssh.listSessionIds())
    for (const id of remoteScanAt.keys()) {
      if (!liveIds.has(id)) remoteScanAt.delete(id)
    }
    const now = Date.now()
    for (const id of liveIds) {
      if (scanningRemotes.has(id)) continue
      const last = remoteScanAt.get(id) ?? 0
      if (now - last < REMOTE_SCAN_TTL_MS) continue
      if (!ssh.getContext(id)) continue
      scanningRemotes.add(id)
      void scanRemoteSession(id)
        .catch(() => undefined)
        .finally(() => {
          scanningRemotes.delete(id)
        })
    }
  }

  ipcMain.handle(IPC.agentHistoryList, (_e, filter?: AgentHistoryFilter) => {
    triggerBackgroundRemoteScans()
    return historyStore.list(filter)
  })
  ipcMain.handle(IPC.agentHistoryGet, (_e, id: string) =>
    typeof id === 'string' && id ? historyStore.get(id) : null
  )
  ipcMain.handle(IPC.agentHistoryRename, (_e, id: string, title: string) =>
    typeof id === 'string' && typeof title === 'string' ? historyStore.rename(id, title) : null
  )
  ipcMain.handle(IPC.agentHistoryDelete, (_e, id: string, opts?: { deleteNative?: boolean }) =>
    typeof id === 'string' && id ? historyStore.delete(id, opts) : false
  )
  ipcMain.handle(
    IPC.agentHistoryScanRemote,
    async (_e, sshSessionId: string): Promise<AgentHistoryRemoteScanResult> => {
      if (typeof sshSessionId !== 'string' || !sshSessionId) {
        return { discovered: 0, sessions: [], error: 'Missing SSH session id.' }
      }
      return scanRemoteSession(sshSessionId)
    }
  )
  ipcMain.handle(
    IPC.agentHistoryFetchRemote,
    async (_e, historyId: string, sshSessionId: string): Promise<AgentHistoryDetail | null> => {
      if (typeof historyId !== 'string' || !historyId) return null
      const existing = historyStore.get(historyId)
      if (!existing) return null
      if (!existing.session.remoteTranscriptPath) return existing
      if (typeof sshSessionId !== 'string' || !sshSessionId) return existing
      const raw = await fetchRemoteTranscriptContent(
        ssh,
        sshSessionId,
        existing.session.remoteTranscriptPath
      )
      return historyStore.hydrateRemoteTranscript(historyId, raw)
    }
  )
  ipcMain.on(IPC.agentHistoryRecordPrompt, (_e, sessionId: string, prompt: string) => {
    if (typeof sessionId !== 'string' || typeof prompt !== 'string') return
    const sess = sessions.get(sessionId)
    if (!sess?.historyId) return
    historyStore.appendEntry(sess.historyId, {
      kind: 'user_prompt',
      role: 'user',
      text: prompt
    })
  })

  interface PendingConfirm {
    sessionId: string
    resolve: (outcome: ConfirmOutcome) => void
    timer: ReturnType<typeof setTimeout>
  }
  const pendingConfirms = new Map<string, PendingConfirm>()
  // Per-session launch chain: serializes agent:open against the reconnect
  // auto-restart so a concurrent pair never runs two launchAgent calls (the
  // loser would leak a bridge port, heartbeat interval, and temp dir).
  const launchChains = new Map<string, Promise<unknown>>()
  const enqueueLaunch = <T>(sessionId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = launchChains.get(sessionId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    launchChains.set(
      sessionId,
      next.then(
        () => undefined,
        () => undefined
      )
    )
    return next
  }
  // The remote shell's live cwd per session, fed by OSC 7 from the renderer
  // (`agent:set-cwd`). The bridge reads it through a getter so the agent's
  // commands follow the operator's `cd` without restarting the agent.
  const cwds = new Map<string, string>()
  /** Last UI placement reported by the main renderer (docked / floating / hidden). */
  const uiModes = new Map<string, AgentUiMode>()
  /** Floating agent BrowserWindows keyed by remote session id. */
  const agentWindows = new Map<string, BrowserWindow>()
  /** Renderer acknowledgements for in-flight local handoff requests. */
  const handoffWaiters = new Map<
    string,
    {
      sessionId: string
      resolve: (result: AgentDelegateResult) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      warnings: string[]
    }
  >()
  /** Delegated local agent ids grouped by their source agent. */
  const delegatedBySource = new Map<string, Set<string>>()

  const sendMain = (channel: string, ...args: unknown[]) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }

  const forgetDelegated = (sessionId: string): void => {
    for (const [sourceId, ids] of delegatedBySource) {
      ids.delete(sessionId)
      if (ids.size === 0) delegatedBySource.delete(sourceId)
    }
  }

  const rejectHandoffWaiter = (requestId: string, error: Error): void => {
    const waiter = handoffWaiters.get(requestId)
    if (!waiter) return
    handoffWaiters.delete(requestId)
    clearTimeout(waiter.timer)
    waiter.reject(error)
  }

  // The acknowledgement is emitted by the main renderer after the prescribed
  // session has mounted its AgentPane and the agent.open call has started.
  ipcMain.on(IPC.agentDelegateAck, (event, ack: AgentDelegateAck) => {
    const main = getWindow()
    if (main && event.sender !== main.webContents) return
    if (
      !ack ||
      typeof ack.requestId !== 'string' ||
      typeof ack.sessionId !== 'string' ||
      typeof ack.ok !== 'boolean'
    )
      return
    const waiter = handoffWaiters.get(ack.requestId)
    if (!waiter || waiter.sessionId !== ack.sessionId) return
    handoffWaiters.delete(ack.requestId)
    clearTimeout(waiter.timer)
    if (ack.ok) {
      const target = sessions.get(ack.sessionId)
      const opts = target?.lastOpts
      waiter.resolve({
        sessionId: ack.sessionId,
        kind: opts?.kind ?? 'devterm',
        cwd: cwds.get(ack.sessionId) ?? opts?.cwd ?? '',
        title: opts?.title ?? `${agentBinLabel(opts?.kind ?? 'devterm')} agent`,
        promptDelivered: target?.promptDelivered,
        ...(waiter.warnings.length > 0 ? { warnings: waiter.warnings } : {})
      })
    } else {
      waiter.reject(new Error(ack.error || 'the delegated agent failed to start'))
    }
  })

  const closeAgentWindow = (sessionId: string, notifyMain = false): void => {
    const win = agentWindows.get(sessionId)
    if (!win) return
    agentWindows.delete(sessionId)
    if (!win.isDestroyed()) {
      // Avoid re-entrant closed handler notifying while we are tearing down.
      win.removeAllListeners('closed')
      win.close()
    }
    if (notifyMain) sendMain(IPC.agentWindowClosed, sessionId)
  }

  // Ask the renderer to approve a guarded action (confirm mode / destructive op).
  // Resolves 'timeout' if the operator never answers — distinct from an explicit
  // 'denied' so the tool can tell the agent the connection is still healthy.
  // Routed to the focused DevTerm window when there is one (so the same request
  // no longer pops in both the main and floating windows); otherwise broadcast.
  const confirm = (sessionId: string, tool: string, detail: string): Promise<ConfirmOutcome> =>
    new Promise((resolve) => {
      const reqId = randomUUID()
      const timer = setTimeout(() => {
        if (pendingConfirms.delete(reqId)) {
          broadcast(IPC.agentConfirmResolved, { reqId, sessionId })
          resolve('timeout')
        }
      }, 120000)
      pendingConfirms.set(reqId, { sessionId, resolve, timer })
      const label = sessions.get(sessionId)?.lastOpts?.title
      const req: ConfirmRequest = {
        reqId,
        sessionId,
        tool,
        detail,
        ...(label ? { sessionLabel: label } : {})
      }
      const focused = BrowserWindow.getFocusedWindow()
      const isOurs =
        !!focused && (focused === getWindow() || [...agentWindows.values()].includes(focused))
      if (focused && isOurs && !focused.isDestroyed()) {
        focused.webContents.send(IPC.agentConfirm, req)
      } else {
        broadcast(IPC.agentConfirm, req)
      }
    })

  ipcMain.on(IPC.agentConfirmReply, (_e, reqId: string, approved: boolean) => {
    const r = pendingConfirms.get(reqId)
    if (r) {
      pendingConfirms.delete(reqId)
      clearTimeout(r.timer)
      r.resolve(approved ? 'approved' : 'denied')
      broadcast(IPC.agentConfirmResolved, { reqId, sessionId: r.sessionId })
    }
  })

  const closeOne = async (sessionId: string): Promise<void> => {
    const s = sessions.get(sessionId)
    if (!s) return
    for (const [requestId, waiter] of handoffWaiters) {
      if (waiter.sessionId === sessionId) {
        rejectHandoffWaiter(
          requestId,
          new Error('The delegated agent was closed before it started.')
        )
      }
    }
    closeAgentWindow(sessionId, false)
    uiModes.delete(sessionId)
    // Fail any in-flight approval prompts for this session immediately —
    // otherwise the tool call pends until the 120s timeout after the pane is
    // already gone.
    for (const [reqId, pending] of pendingConfirms) {
      if (pending.sessionId !== sessionId) continue
      pendingConfirms.delete(reqId)
      clearTimeout(pending.timer)
      pending.resolve('denied')
      broadcast(IPC.agentConfirmResolved, { reqId, sessionId })
    }
    s.sshDispose?.()
    s.ptyDispose?.()
    s.historyDispose?.()
    s.sshDispose = undefined
    s.ptyDispose = undefined
    s.historyDispose = undefined
    if (s.historyId) historyStore.markInactive(s.historyId)
    try {
      pty.kill(s.ptyId)
    } catch {
      /* already gone */
    }
    // Await the bridge stop before removing the temp dir: the bridge's async
    // shutdown may still touch files in the temp dir, and `cleanup()` deletes
    // it with rmSync. Killing the agent + awaiting the bridge tear-down is
    // also what keeps orphaned ports / heartbeat intervals from accumulating
    // across retries.
    try {
      if (s.bridge) await s.bridge.stop()
    } catch {
      /* bridge may already be stopped */
    }
    try {
      s.cleanup()
    } catch {
      /* temp dir already gone */
    }
    sessions.delete(sessionId)
    cwds.delete(sessionId)
    delegatedBySource.delete(sessionId)
    forgetDelegated(sessionId)
    // Drop browser-control grants/default targets owned by this agent.
    browserControl().releaseAgent(sessionId)
  }

  const getLocalAgent = (sessionId: string): AgentSession | undefined => {
    const session = sessions.get(sessionId)
    return session?.lastOpts?.sessionKind === 'local' && !session.agentExited ? session : undefined
  }

  const listLocalAgents = (sourceSessionId: string): AgentListEntry[] => {
    const rows: AgentListEntry[] = []
    for (const [sessionId, session] of sessions) {
      const opts = session.lastOpts
      if (!opts || opts.sessionKind !== 'local' || session.agentExited) continue
      const latest = bridgeActivity
        .list(sessionId)
        .slice()
        .reverse()
        .find((entry) => entry.kind === 'tool_call' || entry.kind === 'approval_request')
      rows.push({
        sessionId,
        kind: opts.kind,
        title: opts.title ?? `${agentBinLabel(opts.kind)} agent`,
        cwd: cwds.get(sessionId) ?? opts.cwd,
        bridge: session.bridge?.getStatus().state ?? 'connected',
        lastTask: latest ? `${latest.tool}${latest.detail ? `: ${latest.detail}` : ''}` : undefined,
        isSelf: sessionId === sourceSessionId
      })
    }
    return rows.sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  }

  const validateHandoffCwd = (requested: string | undefined, sourceId: string): string => {
    const candidate =
      requested?.trim() || cwds.get(sourceId) || sessions.get(sourceId)?.lastOpts?.cwd
    if (!candidate) {
      throw new Error('The source agent working directory is not known yet.')
    }
    if (!isAbsolute(candidate)) {
      throw new Error('The handoff cwd must be an absolute path.')
    }
    try {
      if (!statSync(candidate).isDirectory()) throw new Error('not a directory')
    } catch {
      throw new Error(`The handoff cwd does not exist or is not a directory: ${candidate}`)
    }
    return candidate
  }

  const handoffTitle = (kind: AgentOpenOpts['kind'], title: string | undefined, prompt: string) => {
    const label = agentBinLabel(kind)
    const clean = title
      ?.replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
    if (clean) return `${label} · ${clean}`
    const preview = prompt
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 56)
    return `${label} · ${preview || 'handoff'}`
  }

  const delegateFrom = async (
    sourceSessionId: string,
    input: AgentHandoffInput
  ): Promise<AgentDelegateResult> => {
    const t0 = Date.now()
    try {
      return await delegateFromInner(sourceSessionId, input)
    } catch (error) {
      // The MCP wrapper logs the call itself as ok (the handler returns an
      // error payload instead of throwing), so leave an explicit failed row —
      // otherwise a rejected delegate is invisible in the activity panel.
      bridgeActivity.record({
        sessionId: sourceSessionId,
        kind: 'tool_call',
        tool: 'agent_delegate',
        detail: (error instanceof Error ? error.message : String(error)).slice(0, 200),
        durationMs: Date.now() - t0,
        ok: false
      })
      throw error
    }
  }

  const delegateFromInner = async (
    sourceSessionId: string,
    input: AgentHandoffInput
  ): Promise<AgentDelegateResult> => {
    const source = getLocalAgent(sourceSessionId)
    if (!source?.lastOpts) throw new Error('Agent handoff is available only from local agents.')
    const delegated = delegatedBySource.get(sourceSessionId) ?? new Set<string>()
    for (const delegatedId of delegated) {
      const target = sessions.get(delegatedId)
      if (!target || target.agentExited) delegated.delete(delegatedId)
    }
    if (delegated.size >= MAX_DELEGATED_AGENTS_PER_SOURCE) {
      throw new Error(
        `Delegate cap reached: one local agent may have at most ${MAX_DELEGATED_AGENTS_PER_SOURCE} live delegated agents.`
      )
    }
    if (typeof input.prompt !== 'string' || input.prompt.trim().length === 0) {
      throw new Error('The handoff prompt must not be empty.')
    }
    if (input.prompt.length > 30000) {
      throw new Error('The handoff prompt is too large (maximum 30,000 characters).')
    }
    if (!AGENT_EFFORTS.includes(input.effort as AgentEffort)) {
      if (input.effort !== undefined)
        throw new Error(`Unknown reasoning effort: ${String(input.effort)}`)
    }
    const model = input.model?.trim()
    if (model && (model.length > 240 || /[\0\r\n]/u.test(model))) {
      throw new Error('The handoff model must be a short single-line value.')
    }
    const cwd = validateHandoffCwd(input.cwd, sourceSessionId)
    if (!AGENT_KINDS.includes(input.kind)) {
      throw new Error(`Unknown local agent kind: ${String(input.kind)}`)
    }
    // Fail fast when the target CLI is not installed: without this the caller
    // gets a success ack, a tab flashes open, and the spawn dies a second
    // later with the binary missing.
    await assertAgentBinAvailable(input.kind)
    // Orca rule: never pass a model flag the launcher cannot honor. A bogus
    // `--model` kills the new TUI on startup; drop it with a warning so the
    // worker starts on the operator default instead.
    const normalized = normalizeHandoffModel(input.kind, model || undefined)
    const warnings = normalized.warnings
    const layout = input.layout ?? 'tab'
    if (layout !== 'tab' && layout !== 'split') {
      throw new Error(`Unknown handoff layout: ${String(input.layout)}`)
    }
    const kind = input.kind
    const title = handoffTitle(kind, input.title, input.prompt)
    const sessionId = `local-agent-${Date.now()}-${randomUUID().slice(0, 8)}`
    const requestId = randomUUID()
    const prompt = buildAgentHandoffPrompt({
      sourceKind: source.lastOpts.kind,
      sourceSessionId,
      sessionId,
      cwd,
      kind,
      model: normalized.model,
      effort: input.effort,
      modelNote: warnings[0],
      prompt: input.prompt
    })
    const request: AgentDelegateRequest = {
      requestId,
      sourceSessionId,
      sourceKind: source.lastOpts.kind,
      sessionId,
      kind,
      cwd,
      prompt,
      model: normalized.model,
      effort: input.effort,
      title,
      layout
    }
    const win = getWindow()
    if (!win || win.isDestroyed()) throw new Error('The DevTerm main window is unavailable.')

    delegated.add(sessionId)
    delegatedBySource.set(sourceSessionId, delegated)
    let accepted = false
    const pending = new Promise<AgentDelegateResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        handoffWaiters.delete(requestId)
        reject(new Error('The delegated agent pane did not start in time.'))
      }, HANDOFF_WAIT_MS)
      handoffWaiters.set(requestId, { sessionId, resolve, reject, timer, warnings })
    })
    try {
      win.webContents.send(IPC.agentDelegateRequest, request)
      const result = await pending
      accepted = true
      return result
    } finally {
      const waiter = handoffWaiters.get(requestId)
      if (waiter) {
        handoffWaiters.delete(requestId)
        clearTimeout(waiter.timer)
      }
      if (!accepted) forgetDelegated(sessionId)
    }
  }

  const waitForAgentReady = async (agent: AgentSession): Promise<void> => {
    const start = Date.now()
    while (Date.now() - start < AGENT_READY_WAIT_MS) {
      const state = agent.bridge?.getStatus().state ?? 'connected'
      // A listening bridge only means the HTTP server exists. Wait for the
      // CLI's MCP handshake so a follow-up cannot land in its startup banner.
      if (state === 'connected') return
      if (state === 'error' || state === 'stopped') break
      await sleep(250)
    }
    throw new Error('The target local agent is not ready to receive a message.')
  }

  const waitForPtyQuiet = async (ptyId: string): Promise<void> => {
    await new Promise<void>((resolve) => {
      let last = Date.now()
      let quietTimer: ReturnType<typeof setTimeout> | undefined
      let dispose: () => void = () => undefined
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        if (quietTimer) clearTimeout(quietTimer)
        clearTimeout(limit)
        dispose()
        resolve()
      }
      const schedule = () => {
        if (quietTimer) clearTimeout(quietTimer)
        quietTimer = setTimeout(() => {
          if (Date.now() - last >= 280) finish()
          else schedule()
        }, 280)
      }
      dispose = pty.addDataListener(ptyId, () => {
        last = Date.now()
        schedule()
      })
      const limit = setTimeout(finish, 20000)
      schedule()
    })
  }

  const messageLocalAgent = async (
    sourceSessionId: string,
    targetSessionId: string,
    message: string
  ): Promise<void> => {
    const source = getLocalAgent(sourceSessionId)
    if (!source) throw new Error('Agent messaging is available only from local agents.')
    if (sourceSessionId === targetSessionId) throw new Error('An agent cannot message itself.')
    const target = getLocalAgent(targetSessionId)
    if (!target || target.agentExited) throw new Error('The target local agent is not running.')
    const trimmed = message.replace(/\s+$/u, '')
    if (!trimmed) throw new Error('The message must not be empty.')
    if (trimmed.length > 30000)
      throw new Error('The message is too large (maximum 30,000 characters).')
    await waitForAgentReady(target)
    await waitForPtyQuiet(target.ptyId)
    await sleep(80)
    pty.input(target.ptyId, trimmed)
    await sleep(80)
    pty.input(target.ptyId, '\r')
    if (target.historyId) {
      historyStore.appendEntry(target.historyId, {
        kind: 'user_prompt',
        role: 'user',
        text: trimmed
      })
    }
  }

  const findSshSessionForHistory = (
    hostLabel: string,
    connectionId?: string,
    lastLive?: string
  ) => {
    const liveIds = ssh.listSessionIds?.() ?? []
    if (lastLive && liveIds.includes(lastLive) && ssh.getContext(lastLive)) return lastLive
    for (const id of liveIds) {
      const profile = ssh.getProfile(id)
      const ctx = ssh.getContext(id)
      if (!ctx) continue
      if (connectionId && profile?.id === connectionId) return id
      const label = profile
        ? `${profile.username}@${profile.host}${profile.port && profile.port !== 22 ? `:${profile.port}` : ''}`
        : ctx.hostname
      if (
        label === hostLabel ||
        ctx.hostname === hostLabel ||
        hostLabel.endsWith(`@${ctx.hostname}`)
      ) {
        return id
      }
    }
    return undefined
  }

  const historyTools: HistoryToolsDeps = {
    list: (filter) => {
      triggerBackgroundRemoteScans()
      return historyStore.list(filter)
    },
    search: (opts) => {
      triggerBackgroundRemoteScans()
      return historyStore.searchHistory(opts)
    },
    get: async (id) => {
      const detail = historyStore.get(id)
      if (!detail) return null
      if (
        detail.session.origin === 'remote-host' &&
        detail.session.remoteTranscriptPath &&
        detail.entries.length === 0
      ) {
        const sshId = findSshSessionForHistory(
          detail.session.hostLabel,
          detail.session.connectionId,
          detail.session.lastLiveSessionId
        )
        if (sshId) {
          try {
            const raw = await fetchRemoteTranscriptContent(
              ssh,
              sshId,
              detail.session.remoteTranscriptPath
            )
            const hydrated = historyStore.hydrateRemoteTranscript(id, raw)
            if (hydrated) return hydrated
          } catch {
            /* return summary metadata if remote transcript cannot be read */
          }
        }
      }
      return detail
    }
  }

  const chatManager = new AgentChatManager({
    ssh,
    dataRoot,
    historyStore,
    historyTools,
    emitEvent: (sessionId, event) => {
      broadcast(`${IPC.agentChatEvent}:${sessionId}`, event)
    },
    confirmTool: (sessionId, tool, detail) => confirm(sessionId, tool, detail),
    recordPrompt: (sessionId, prompt) => {
      const sess = sessions.get(sessionId)
      if (sess?.historyId) {
        historyStore.appendEntry(sess.historyId, {
          role: 'user',
          kind: 'user_prompt',
          text: prompt
        })
      }
    },
    recordAssistant: (sessionId, text) => {
      const sess = sessions.get(sessionId)
      if (sess?.historyId) {
        historyStore.appendEntry(sess.historyId, {
          role: 'assistant',
          kind: 'assistant_message',
          text: text.slice(0, 8000)
        })
      }
    },
    recordTitle: (sessionId, title) => {
      const sess = sessions.get(sessionId)
      if (sess?.historyId) historyStore.setGeneratedTitle(sess.historyId, title)
    }
  })

  ipcMain.handle(IPC.agentChatSend, async (_e, opts: AgentChatSendOpts): Promise<AgentChatState> =>
    chatManager.send(opts)
  )

  ipcMain.handle(
    IPC.agentChatResume,
    async (_e, opts: AgentChatResumeOpts): Promise<AgentChatState> => chatManager.resume(opts)
  )

  ipcMain.handle(IPC.agentChatAbort, async (_e, sessionId: string): Promise<void> => {
    if (typeof sessionId !== 'string') return
    await chatManager.abort(sessionId)
  })

  ipcMain.handle(IPC.agentChatState, (_e, sessionId: string): AgentChatState | null =>
    typeof sessionId === 'string' ? chatManager.getState(sessionId) : null
  )

  ipcMain.on(IPC.agentChatClear, (_e, sessionId: string) => {
    if (typeof sessionId !== 'string') return
    chatManager.clear(sessionId)
  })

  ipcMain.on(IPC.agentChatClose, (_e, sessionId: string) => {
    if (typeof sessionId !== 'string') return
    chatManager.close(sessionId)
    clearWorkspaceFileCache(sessionId)
  })

  ipcMain.on(
    IPC.agentChatPermissionReply,
    (_e, sessionId: string, requestId: string, optionId: string | null) => {
      if (typeof sessionId !== 'string' || typeof requestId !== 'string') return
      chatManager.respondPermission(sessionId, requestId, optionId)
    }
  )

  ipcMain.handle(
    IPC.agentChatSearchFiles,
    async (
      _e,
      opts: {
        sessionId: string
        sessionKind: 'local' | 'remote'
        cwd?: string
        query?: string
        limit?: number
        forceRefresh?: boolean
      }
    ): Promise<WorkspaceFileSearchResult> => {
      return searchSessionWorkspaceFiles({
        sessionId: opts.sessionId,
        sessionKind: opts.sessionKind,
        cwd: opts.cwd ?? cwds.get(opts.sessionId),
        query: opts.query,
        limit: opts.limit,
        forceRefresh: opts.forceRefresh,
        ssh: opts.sessionKind === 'remote' ? ssh : undefined
      })
    }
  )

  ipcMain.handle(
    IPC.agentChatGetCatalog,
    async (
      _e,
      opts: {
        sessionId: string
        kind: AgentOpenOpts['kind']
        sessionKind?: 'local' | 'remote'
        executionMode?: AgentExecutionMode
        cwd?: string
        forceRefresh?: boolean
        commandsOnly?: boolean
      }
    ) =>
      chatManager.getCatalog({
        sessionId: opts.sessionId,
        kind: opts.kind,
        sessionKind: opts.sessionKind,
        executionMode: opts.executionMode,
        cwd: opts.cwd ?? cwds.get(opts.sessionId),
        forceRefresh: opts.forceRefresh,
        commandsOnly: opts.commandsOnly
      })
  )

  ipcMain.handle(
    IPC.agentChatSetModel,
    async (
      _e,
      sessionId: string,
      model: string,
      kind?: AgentOpenOpts['kind']
    ): Promise<AgentChatState | null> => {
      if (typeof sessionId !== 'string' || typeof model !== 'string') return null
      return chatManager.setModel(sessionId, model, kind)
    }
  )

  ipcMain.handle(
    IPC.agentChatSetEffort,
    async (
      _e,
      sessionId: string,
      effort: string,
      kind?: AgentOpenOpts['kind']
    ): Promise<AgentChatState | null> => {
      if (typeof sessionId !== 'string' || typeof effort !== 'string') return null
      return chatManager.setEffort(sessionId, effort, kind)
    }
  )

  ipcMain.handle(
    IPC.agentChatCompact,
    async (_e, sessionId: string): Promise<{ ok: boolean; error?: string }> => {
      if (typeof sessionId !== 'string') return { ok: false, error: 'Missing session id.' }
      return chatManager.compact(sessionId)
    }
  )

  ipcMain.handle(IPC.agentChatSaveImage, (_e, data: Uint8Array): Promise<string> => {
    if (!(data instanceof Uint8Array)) throw new Error('Invalid image data.')
    return chatManager.saveImage(data)
  })

  ipcMain.handle(IPC.agentChatReadImage, (_e, id: string): Promise<string | null> | null =>
    typeof id === 'string' ? chatManager.readImage(id) : null
  )

  ipcMain.handle(IPC.agentChatSaveFile, (_e, name: string, data: Uint8Array): Promise<string> => {
    if (typeof name !== 'string' || !(data instanceof Uint8Array)) {
      throw new Error('Invalid file data.')
    }
    return chatManager.saveFile(name, data)
  })

  // Live cwd updates from the renderer's OSC 7 tracking. Fire-and-forget: a
  // stray update before the agent is open is harmless (the next open seeds from
  // opts.cwd and the renderer re-pushes), so we just record the latest value.
  ipcMain.on(IPC.agentSetCwd, (_e, sessionId: string, cwd: string) => {
    if (typeof cwd === 'string' && cwd) {
      cwds.set(sessionId, cwd)
      chatManager.setCwd(sessionId, cwd)
    }
  })

  const sendBridgeStatus = (sessionId: string, status: AgentBridgeStatus) =>
    broadcast(`${IPC.agentBridgeStatus}:${sessionId}`, status)

  ipcMain.handle(IPC.agentOpen, async (_e, opts: AgentOpenOpts): Promise<AgentOpenResult> => {
    // Serialize against reconnect auto-restart for the same session id.
    return enqueueLaunch(opts.sessionId, async () => {
      const existing = sessions.get(opts.sessionId)
      // Reattach path: UI mode changes (dock / float / hide) must not kill a
      // healthy agent. But only reuse the running process when it actually
      // matches the request — a different agent kind/provider, a switch between
      // local/remote or execution mode, or a dead bridge must fall through to a
      // fresh launch.
      if (existing && !opts.forceRestart && !existing.agentExited) {
        const bridge = existing.bridge?.getStatus() ??
          existing.lastBridgeStatus ?? {
            state: 'connected' as const,
            activeStreams: 1
          }
        const runningKind = existing.lastOpts?.kind
        const runningSurface = existing.lastOpts?.sessionKind ?? 'remote'
        const requestedSurface = opts.sessionKind ?? 'remote'
        const requestedMode = executionModeFor(opts)
        const bridgeDead = bridge.state === 'stopped' || bridge.state === 'error'
        const sameProcess =
          !bridgeDead &&
          (runningKind === undefined || runningKind === opts.kind) &&
          runningSurface === requestedSurface &&
          existing.executionMode === requestedMode
        if (sameProcess) {
          return {
            ptyId: existing.ptyId,
            mcpUrl: bridge.mcpUrl ?? '',
            reused: true,
            executionMode: existing.executionMode,
            historyId: existing.historyId,
            resumedFromHistory: existing.resumedFromHistory,
            memoryHint: existing.memoryHint
          }
        }
      }
      // Close any previous session for the same id (Restart button, kind switch,
      // or dead-bridge recovery). Await so the old bridge / runtime files are
      // fully gone before we allocate new ones.
      if (sessions.has(opts.sessionId)) await closeOne(opts.sessionId)
      return launchAgent(opts)
    })
  })

  ipcMain.handle(IPC.agentCapabilities, (_e, forceRefresh: boolean) =>
    getBuiltinAgentCapabilities(forceRefresh === true)
  )

  const updater = new AgentUpdater({
    // Electron's fetch follows the system proxy settings; Node's does not.
    fetchText: async (url) => {
      const res = await net.fetch(url, { signal: AbortSignal.timeout(15_000) })
      if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`)
      return res.text()
    },
    runningCount: (kind) => {
      let n = chatManager.localRunningCount(kind)
      for (const sess of sessions.values()) {
        const local = sess.executionMode === 'local-bridge'
        if (!sess.agentExited && local && sess.lastOpts?.kind === kind) n++
      }
      return n
    }
  })

  ipcMain.handle(IPC.agentUpdateCheck, (_e, kind: unknown, force: unknown) => {
    if (!isUpdatableAgent(kind) && !isCustomAgentKind(kind)) throw new Error('Unknown agent.')
    return updater.check(kind, force === true)
  })

  ipcMain.handle(IPC.agentUpdateRun, (_e, kind: unknown) => {
    if (!isUpdatableAgent(kind) && !isCustomAgentKind(kind)) throw new Error('Unknown agent.')
    return updater.update(kind)
  })

  ipcMain.handle(IPC.agentChooseSkill, async (): Promise<AgentTrustedSkill | null> => {
    const options: OpenDialogOptions = {
      title: 'Choose an instruction-only agent skill',
      properties: ['openFile'],
      filters: [
        { name: 'Skill markdown', extensions: ['md'] },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const win = getWindow()
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const path = result.filePaths[0]
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 512 * 1024) {
      throw new Error('Skills must be regular files no larger than 512 KiB.')
    }
    const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
    return { name: basename(path), path, sha256, enabled: true }
  })

  /**
   * Spin up the MCP bridge + agent PTY for the given session. Factored out of
   * the `agent:open` IPC handler so the auto-restart-after-SSH-reconnect path
   * can call it with the saved launch opts. All resource allocation that can
   * fail (bridge.start, pty spawn) sits inside a try/catch that tears down
   * everything already allocated — partial failure used to orphan an HTTP
   * server + heartbeat interval + temp dir per retry.
   */
  const launchAgent = async (
    opts: AgentOpenOpts,
    reusePtyId?: string
  ): Promise<AgentOpenResult> => {
    // Local agents run on this workstation; remote agents run either locally
    // over the MCP bridge (`local-bridge`) or directly on the remote host over
    // a dedicated SSH PTY channel (`remote-native`).
    const isLocal = opts.sessionKind === 'local'
    const context = isLocal ? buildLocalContext() : ssh.getContext(opts.sessionId)
    if (!context) throw new Error('Connect the SSH session before opening the agent.')

    if (opts.cwd) cwds.set(opts.sessionId, opts.cwd)

    const executionMode = executionModeFor(opts)
    const isCustom = isCustomAgentKind(opts.kind)
    const toolArgs = agentProfiles().get(opts.kind)?.toolArgs

    // If the operator is resuming a session discovered on the remote host and
    // we haven't cached its transcript locally yet, hydrate it over SSH before
    // building the continuity brief.
    if (!isLocal && opts.resumeHistoryId) {
      const existing = historyStore.get(opts.resumeHistoryId)
      if (
        existing &&
        existing.session.origin === 'remote-host' &&
        existing.session.remoteTranscriptPath &&
        existing.entries.length === 0
      ) {
        try {
          const raw = await fetchRemoteTranscriptContent(
            ssh,
            opts.sessionId,
            existing.session.remoteTranscriptPath
          )
          historyStore.hydrateRemoteTranscript(opts.resumeHistoryId, raw)
        } catch (err) {
          console.warn('[agent-history] failed to hydrate remote transcript on resume:', err)
        }
      }
    }

    const policy = new Policy(opts.mode ?? 'full', (sessionId, command) =>
      approvalRules.match(sessionId, command).then((r) => (r ? { outcome: r.outcome } : undefined))
    )
    const airGapped = opts.airGapped ?? false
    const browserOn = opts.browserTools !== false
    const handoffOn = opts.preferences?.agentHandoff !== false
    const spawnCwd = isLocal
      ? resolveLocalSpawnCwd(cwds.get(opts.sessionId) ?? opts.cwd)
      : undefined
    const profile = isLocal ? undefined : ssh.getProfile(opts.sessionId)
    const defaultMemoryKey = isLocal
      ? deriveLocalAgentSessionId(spawnCwd)
      : deriveAgentSessionId(opts.sessionId, profile)
    const hostLabel = isLocal
      ? 'local'
      : profile
        ? `${profile.username}@${profile.host}${profile.port && profile.port !== 22 ? `:${profile.port}` : ''}`
        : context.hostname || opts.title || 'remote'
    const resumePref = opts.preferences?.resumeSessions !== false
    const effectiveResume = Boolean(opts.resumeHistoryId || (resumePref && !opts.freshSession))
    const historyPrep = historyStore.prepareLaunch({
      liveSessionId: opts.sessionId,
      kind: opts.kind,
      sessionKind: isLocal ? 'local' : 'remote',
      defaultMemoryKey,
      hostLabel,
      connectionId: profile?.id,
      cwd: isLocal ? spawnCwd : (cwds.get(opts.sessionId) ?? opts.cwd),
      model: opts.model ?? (isCustom ? undefined : opts.preferences?.model),
      initialPrompt: opts.initialPrompt,
      resumeSessions: effectiveResume,
      resumeHistoryId: opts.resumeHistoryId,
      freshSession: opts.freshSession
    })

    // Only forward a native CLI session ID (e.g. Claude/Codex/Cursor UUID) when
    // explicitly provided or when resuming a native transcript of the same CLI.
    const nativeResumeForCli = opts.freshSession
      ? undefined
      : opts.resumeNativeSessionId?.trim() ||
        (historyPrep.resumedFromHistory &&
        historyPrep.session.origin !== 'devterm' &&
        historyPrep.session.kind === opts.kind &&
        historyPrep.session.nativeSessionId
          ? historyPrep.session.nativeSessionId
          : undefined)

    const effectivePreferences =
      opts.preferences && opts.resumeHistoryId
        ? { ...opts.preferences, resumeSessions: true }
        : opts.preferences

    const crossHostBrief = historyStore.buildCrossHostContextBrief({
      excludeHistoryId: historyPrep.session.id,
      currentHostKey: defaultMemoryKey,
      currentHostLabel: hostLabel,
      hasMcpHistoryTools: executionMode !== 'remote-native',
      toolPrefix: localBrowserToolPrefix(opts.kind)
    })

    let bridge: McpBridge | undefined
    let spec: Awaited<ReturnType<typeof prepareAgentLaunch>> | undefined
    let historyDispose: (() => void) | undefined
    let cleanupFn: () => void = () => undefined
    let ptyId: string
    let mcpUrl = ''
    let promptDelivered: boolean | undefined
    let initialBridgeStatus: AgentBridgeStatus | undefined

    try {
      if (executionMode === 'remote-native') {
        const remoteNativeAppend = [
          !nativeResumeForCli ? historyPrep.continuityBrief : '',
          crossHostBrief
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 3500)
        const cmdSpec = buildRemoteNativeAgentCommand({
          kind: opts.kind,
          os: context.os,
          cwd: cwds.get(opts.sessionId) ?? opts.cwd,
          model: opts.model ?? opts.preferences?.model,
          effort: opts.effort,
          resumeSessions: effectiveResume,
          freshSession: opts.freshSession,
          resumeNativeSessionId: nativeResumeForCli,
          initialPrompt: opts.initialPrompt,
          appendSystemPrompt: remoteNativeAppend || undefined,
          start: resolveRemoteStart(opts.kind)
        })
        promptDelivered = cmdSpec.promptDelivered

        const earlyChunks: string[] = []
        let earlyExit: number | undefined
        const sink: {
          attached?: {
            id: string
            emitData: (data: string) => void
            emitExit: (exitCode: number | undefined, signal?: number) => void
          }
        } = {}

        const aux = await ssh.openAuxShell(opts.sessionId, {
          cols: opts.cols,
          rows: opts.rows,
          command: cmdSpec.command,
          onData: (chunk) => {
            if (sink.attached) sink.attached.emitData(chunk)
            else earlyChunks.push(chunk)
          },
          onExit: (code) => {
            if (sink.attached) sink.attached.emitExit(code)
            else earlyExit = code
          }
        })

        const attached = pty.attachExternal(
          {
            write: aux.write,
            resize: aux.resize,
            kill: aux.close
          },
          reusePtyId
        )
        sink.attached = attached
        ptyId = attached.id
        cleanupFn = () => {
          try {
            aux.close()
          } catch {
            /* ignore */
          }
        }
        for (const chunk of earlyChunks) attached.emitData(chunk)
        if (earlyExit !== undefined) attached.emitExit(earlyExit)

        initialBridgeStatus = {
          state: 'connected',
          mcpUrl: undefined,
          message: 'Running CLI directly on remote host',
          lastActivityAt: Date.now(),
          lastHeartbeatAt: undefined,
          activeStreams: 1
        }
        sendBridgeStatus(opts.sessionId, initialBridgeStatus)
      } else if (isCustom && !toolArgs) {
        // No bridge: the operator didn't say how this CLI takes MCP servers.
        const start = await resolveLocalStart(opts.kind, { bin: '', env: {} })
        promptDelivered = false
        ptyId = pty.create(
          {
            shell: start.bin,
            args: start.prefix,
            cwd: spawnCwd,
            env: start.env,
            cols: opts.cols,
            rows: opts.rows
          },
          reusePtyId
        ).id
        initialBridgeStatus = {
          state: 'connected',
          message: 'Running on this computer without DevTerm tools',
          lastActivityAt: Date.now(),
          activeStreams: 0
        }
        sendBridgeStatus(opts.sessionId, initialBridgeStatus)
      } else {
        const workspaceDir = isLocal
          ? undefined
          : resolveAgentWorkspaceDir(dataRoot, defaultMemoryKey, {
              hostLabel,
              connectionId: profile?.id
            })
        const localSystemPrompt = isLocal
          ? [
              buildLocalNativeMd(context, {
                cwd: spawnCwd,
                browserTools: browserOn,
                agentHandoff: handoffOn,
                toolPrefix: localBrowserToolPrefix(opts.kind)
              }),
              historyPrep.continuityBrief,
              crossHostBrief
            ]
              .filter(Boolean)
              .join('\n\n')
          : undefined
        const extras: AgentLaunchExtras = {
          model: opts.model,
          preferences: effectivePreferences,
          effort: opts.effort,
          initialPrompt: opts.initialPrompt,
          resumeSessions: effectiveResume,
          freshSession: opts.freshSession,
          resumeNativeSessionId: nativeResumeForCli,
          dataRoot,
          workspaceDir,
          ...(isLocal
            ? {
                nativeLocal: true,
                spawnCwd,
                appendSystemPrompt: localSystemPrompt
              }
            : {})
        }
        const remoteBriefing = (builder: typeof buildAgentsMd) => {
          const base = builder(context, airGapped, cwds.get(opts.sessionId))
          return [base, historyPrep.continuityBrief, crossHostBrief].filter(Boolean).join('\n\n')
        }
        bridge = new McpBridge(
          {
            sessionId: opts.sessionId,
            host: isLocal
              ? new LocalHostBackend()
              : new SshHostBackend(
                  ssh,
                  opts.sessionId,
                  () => sessions.get(opts.sessionId)?.sshDown ?? false
                ),
            getContext: () =>
              isLocal
                ? (sessions.get(opts.sessionId)?.lastContext ?? context)
                : (ssh.getContext(opts.sessionId) ?? context),
            hostDown: () => (isLocal ? false : (sessions.get(opts.sessionId)?.sshDown ?? false)),
            airGapped,
            policy,
            getCwd: () => cwds.get(opts.sessionId),
            confirm: (tool, detail) => confirm(opts.sessionId, tool, detail),
            browser: { service: browserControl(), enabled: browserOn },
            history: historyTools,
            agentHandoff: isLocal
              ? {
                  enabled: handoffOn,
                  list: () => listLocalAgents(opts.sessionId),
                  delegate: (input) => delegateFrom(opts.sessionId, input),
                  message: (targetSessionId, message) =>
                    messageLocalAgent(opts.sessionId, targetSessionId, message)
                }
              : undefined,
            // Local agents use built-in fs/shell tools. MCP is browser-only.
            hostTools: !isLocal
          },
          (status) => {
            // Cache the latest status so the SSH status listener can mirror a
            // paused/connected state without re-deriving it.
            const sess = sessions.get(opts.sessionId)
            if (sess) sess.lastBridgeStatus = status
            sendBridgeStatus(opts.sessionId, status)
          }
        )

        const info = await bridge.start()
        mcpUrl = info.url
        const persistentSessionId = historyPrep.nativeSessionId
        const piOpts = {
          preferences: effectivePreferences,
          sessionDir: join(dataRoot, 'agent-sessions'),
          sessionId: persistentSessionId,
          sessionFile:
            historyPrep.resumedFromHistory &&
            (opts.kind === 'devterm' || opts.kind === 'pi') &&
            historyPrep.session.nativeTranscriptPath
              ? historyPrep.session.nativeTranscriptPath
              : undefined,
          ...extras,
          approveProject: isLocal
        }
        spec = isCustom
          ? prepareCustomLaunch(
              toolArgs,
              buildCustomAgentMd(context, airGapped, cwds.get(opts.sessionId)),
              info,
              { ...extras, dataRoot }
            )
          : opts.kind === 'devterm'
            ? await (async () => {
                mkdirSync(piOpts.sessionDir, { recursive: true })
                return prepareBuiltinAgentLaunch(remoteBriefing(buildAgentsMd), info, piOpts)
              })()
            : opts.kind === 'claude'
              ? await prepareClaudeLaunch(remoteBriefing(buildClaudeMd), info, extras)
              : opts.kind === 'kimi'
                ? await prepareKimiLaunch(remoteBriefing(buildKimiMd), info, extras)
                : opts.kind === 'opencode'
                  ? await prepareOpencodeLaunch(remoteBriefing(buildOpencodeMd), info, extras)
                  : opts.kind === 'grok'
                    ? prepareGrokLaunch(remoteBriefing(buildGrokMd), info, extras)
                    : opts.kind === 'codex'
                      ? prepareCodexLaunch(remoteBriefing(buildCodexMd), info, extras)
                      : opts.kind === 'antigravity'
                        ? await prepareAntigravityLaunch(
                            remoteBriefing(buildAntigravityMd),
                            info,
                            extras
                          )
                        : opts.kind === 'muse'
                          ? await prepareMuseLaunch(remoteBriefing(buildMuseMd), info, extras)
                          : opts.kind === 'cursor'
                            ? prepareCursorLaunch(remoteBriefing(buildCursorMd), info, extras)
                            : await (async () => {
                                mkdirSync(piOpts.sessionDir, { recursive: true })
                                return prepareAgentLaunch(
                                  remoteBriefing(buildAgentsMd),
                                  info,
                                  piOpts
                                )
                              })()
        cleanupFn = spec.cleanup
        promptDelivered = spec.promptDelivered
        const start = await resolveLocalStart(opts.kind, spec)
        const created = pty.create(
          {
            shell: start.bin,
            args: [...start.prefix, ...spec.args],
            cwd: spec.cwd,
            env: start.env,
            cols: opts.cols,
            rows: opts.rows
          },
          reusePtyId
        )
        ptyId = created.id
      }

      const historyId = historyPrep.session.id
      const agentName = isCustom ? agentBinLabel(opts.kind) : opts.kind
      const where =
        executionMode === 'remote-native'
          ? 'remote host CLI'
          : isCustom && !toolArgs
            ? 'local CLI'
            : 'local MCP bridge'
      // Nothing is injected into a custom CLI, so don't claim it remembers.
      const memoryHint = isCustom ? undefined : historyPrep.memoryHint
      historyStore.appendEntry(historyId, {
        kind: 'system',
        role: 'system',
        text: historyPrep.resumedFromHistory
          ? `Resumed ${agentName} agent (${where}) in ${hostLabel}${
              (isLocal ? spawnCwd : cwds.get(opts.sessionId))
                ? ` (${isLocal ? spawnCwd : cwds.get(opts.sessionId)})`
                : ''
            }`
          : `Started ${agentName} agent (${where}) in ${hostLabel}${
              (isLocal ? spawnCwd : cwds.get(opts.sessionId))
                ? ` (${isLocal ? spawnCwd : cwds.get(opts.sessionId)})`
                : ''
            }`
      })
      if (opts.initialPrompt?.trim()) {
        historyStore.appendEntry(historyId, {
          kind: 'user_prompt',
          role: 'user',
          text: opts.initialPrompt
        })
      }

      const outputRecorder = historyStore.createOutputRecorder(historyId)
      const offPtyData = pty.addDataListener(ptyId, (chunk: string) => outputRecorder.push(chunk))
      const offActivity = bridgeActivity.on(opts.sessionId, (entry) => {
        if (entry.kind === 'tool_call') {
          historyStore.appendEntry(historyId, {
            kind: 'tool_call',
            role: 'tool',
            tool: entry.tool,
            ok: entry.ok,
            durationMs: entry.durationMs,
            text: entry.detail || entry.tool || 'tool call',
            ts: entry.ts
          })
        } else if (entry.kind === 'approval_request' || entry.kind === 'approval_outcome') {
          historyStore.appendEntry(historyId, {
            kind: 'approval',
            role: 'system',
            tool: entry.tool,
            ok: entry.ok,
            text: `${entry.kind === 'approval_request' ? 'Approval requested' : 'Approval decision'}: ${entry.detail}`,
            ts: entry.ts
          })
        }
      })
      historyDispose = () => {
        offPtyData()
        offActivity()
        outputRecorder.dispose()
      }

      // Remote only: track SSH state so tool calls can return a clear
      // reconnect message instead of "unknown session". Local agents have no
      // transport to drop.
      const sshDispose = isLocal
        ? undefined
        : ssh.addStatusListener(opts.sessionId, (status: SSHStatus) => {
            const sess = sessions.get(opts.sessionId)
            if (!sess) return
            if (status.type === 'closed') {
              sess.sshDown = true
              sendBridgeStatus(opts.sessionId, {
                ...(sess.lastBridgeStatus ?? {
                  state: 'disconnected',
                  mcpUrl: undefined,
                  message: 'SSH disconnected',
                  lastActivityAt: undefined,
                  lastHeartbeatAt: undefined,
                  activeStreams: 0
                }),
                state: 'disconnected',
                message: 'SSH disconnected; reconnecting…'
              })
            } else if (status.type === 'reconnecting') {
              sess.sshDown = true
              sendBridgeStatus(opts.sessionId, {
                ...(sess.lastBridgeStatus ?? {
                  state: 'disconnected',
                  mcpUrl: undefined,
                  message: 'SSH reconnecting',
                  lastActivityAt: undefined,
                  lastHeartbeatAt: undefined,
                  activeStreams: 0
                }),
                state: 'disconnected',
                message: `SSH reconnecting (attempt ${status.attempt}/${status.maxAttempts})…`
              })
            } else if (status.type === 'reconnected') {
              sess.sshDown = false
              const fresh = ssh.getContext(opts.sessionId)
              if (fresh) sess.lastContext = fresh
              sendBridgeStatus(opts.sessionId, {
                ...(sess.lastBridgeStatus ?? {
                  state: 'connected',
                  mcpUrl: undefined,
                  message: 'SSH reconnected',
                  lastActivityAt: Date.now(),
                  lastHeartbeatAt: undefined,
                  activeStreams: 0
                }),
                state: 'connected',
                message: `SSH reconnected (attempt ${status.attempt})`
              })
              if (sess.agentExited && sess.lastOpts) {
                sess.agentExited = false
                const restartOpts = {
                  ...sess.lastOpts,
                  cwd: cwds.get(opts.sessionId) ?? sess.lastOpts.cwd
                }
                const stablePtyId = sess.ptyId
                void enqueueLaunch(opts.sessionId, async () => {
                  await closeOne(opts.sessionId)
                  return launchAgent(restartOpts, stablePtyId)
                }).catch((err) => {
                  sendBridgeStatus(opts.sessionId, {
                    state: 'error',
                    mcpUrl: undefined,
                    message: `Auto-restart after reconnect failed: ${(err as Error).message}`,
                    lastActivityAt: Date.now(),
                    lastHeartbeatAt: undefined,
                    activeStreams: 0
                  })
                })
              }
            } else if (status.type === 'reconnect-failed') {
              sendBridgeStatus(opts.sessionId, {
                ...(sess.lastBridgeStatus ?? {
                  state: 'error',
                  mcpUrl: undefined,
                  message: 'SSH reconnect failed',
                  lastActivityAt: undefined,
                  lastHeartbeatAt: undefined,
                  activeStreams: 0
                }),
                state: 'error',
                message: `SSH reconnect failed: ${status.reason}`
              })
            }
          })

      const ptyDispose = pty.addExitListener(ptyId, () => {
        const sess = sessions.get(opts.sessionId)
        if (!sess) return
        sess.agentExited = true
        outputRecorder.flush()
        if (sess.historyId) historyStore.markInactive(sess.historyId)
        // Don't tear down the bridge here yet: if SSH reconnects shortly, we
        // want to restart the agent in place. closeOne will clean up the
        // bridge + runtime files when the renderer explicitly closes the pane
        // (or the window quits via closeAll).
        sendBridgeStatus(opts.sessionId, {
          ...(sess.lastBridgeStatus ?? {
            state: 'stopped',
            mcpUrl: undefined,
            message: 'Agent exited',
            lastActivityAt: undefined,
            lastHeartbeatAt: undefined,
            activeStreams: 0
          }),
          state: 'stopped',
          message: 'Agent process exited'
        })
      })

      sessions.set(opts.sessionId, {
        bridge,
        executionMode,
        ptyId,
        cleanup: cleanupFn,
        sshDown: false,
        lastContext: context,
        sshDispose,
        ptyDispose,
        historyDispose,
        historyId,
        resumedFromHistory: historyPrep.resumedFromHistory,
        memoryHint,
        agentExited: false,
        lastOpts: {
          ...opts,
          executionMode,
          initialPrompt: undefined,
          freshSession: undefined,
          resumeHistoryId: historyId
        },
        promptDelivered,
        lastBridgeStatus: initialBridgeStatus
      })
      return {
        ptyId,
        mcpUrl,
        executionMode,
        promptDelivered,
        historyId,
        resumedFromHistory: historyPrep.resumedFromHistory,
        memoryHint
      }
    } catch (err) {
      historyDispose?.()
      if (historyPrep.isNewRecord) {
        historyStore.discardIfEmpty(historyPrep.session.id)
      } else {
        historyStore.markInactive(historyPrep.session.id)
      }
      // Partial failure cleanup: the bridge may be listening, the launch
      // spec may have written runtime files, or the PTY may not have spawned.
      try {
        if (bridge) await bridge.stop()
      } catch {
        /* not started yet */
      }
      try {
        cleanupFn()
      } catch {
        /* already cleaned */
      }
      throw err
    }
  }

  ipcMain.handle(IPC.agentStatus, (_e, sessionId: string): AgentSessionStatus | null => {
    const s = sessions.get(sessionId)
    if (!s) return null
    const opts = s.lastOpts
    if (!opts) return null
    const bridgeStatus = s.bridge?.getStatus() ??
      s.lastBridgeStatus ?? {
        state: 'connected' as const,
        message: 'Running CLI directly on remote host',
        activeStreams: 1
      }
    return {
      ptyId: s.ptyId,
      kind: opts.kind,
      mode: opts.mode ?? 'full',
      executionMode: s.executionMode,
      bridge: bridgeStatus,
      uiMode: uiModes.get(sessionId)
    }
  })

  ipcMain.on(IPC.agentClose, (_e, sessionId: string) => {
    chatManager.close(sessionId)
    clearWorkspaceFileCache(sessionId)
    void closeOne(sessionId)
  })

  ipcMain.on(IPC.agentSetUiMode, (_e, sessionId: string, mode: AgentUiMode | null) => {
    if (typeof sessionId !== 'string') return
    if (mode === null || mode === undefined) {
      uiModes.delete(sessionId)
      closeAgentWindow(sessionId, false)
      broadcast(IPC.agentUiModeChanged, { sessionId, mode: null })
      return
    }
    if (mode !== 'docked' && mode !== 'floating' && mode !== 'hidden') return
    uiModes.set(sessionId, mode)
    if (mode !== 'floating') closeAgentWindow(sessionId, false)
    // Tell every renderer (especially the main window) so store state matches
    // when a floating window docks/hides itself.
    broadcast(IPC.agentUiModeChanged, { sessionId, mode })
  })

  ipcMain.handle(IPC.agentWindowOpen, async (_e, opts: AgentWindowOpenOpts): Promise<void> => {
    if (!opts || typeof opts.sessionId !== 'string') return
    const { sessionId } = opts
    const existing = agentWindows.get(sessionId)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return
    }

    uiModes.set(sessionId, 'floating')
    const hostLabel = (opts.title || 'agent').replace(/[^\w.@\-: ]+/g, '').slice(0, 64)
    const saved = loadFloatWindowState()
    const win = new BrowserWindow({
      width: saved.width,
      height: saved.height,
      ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
      minWidth: 420,
      minHeight: 320,
      show: false,
      frame: true,
      transparent: false,
      backgroundColor: loadWindowAppearance().background,
      title: hostLabel ? `Agent · ${hostLabel}` : 'DevTerm Agent',
      icon: resolveAppIconPath() ?? loadAppIcon(),
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
        webviewTag: false
      }
    })
    const floatIconPath = resolveAppIconPath()
    if (floatIconPath) win.setIcon(floatIconPath)
    else {
      const floatIcon = loadAppIcon()
      if (floatIcon) win.setIcon(floatIcon)
    }
    agentWindows.set(sessionId, win)

    const isLocalSession =
      sessions.get(sessionId)?.lastOpts?.sessionKind === 'local' || !ssh.getContext(sessionId)
    const params = new URLSearchParams({
      sessionId,
      kind: opts.kind,
      mode: opts.mode,
      title: opts.title ?? '',
      ...(isLocalSession ? { local: '1' } : {})
    })

    // Same hardening as the main window: the float carries the full preload
    // bridge, so its top frame must never navigate away from the app bundle.
    const floatIsAppUrl = (url: string): boolean => {
      if (process.env.ELECTRON_RENDERER_URL)
        return url.startsWith(process.env.ELECTRON_RENDERER_URL)
      return url.startsWith('file://')
    }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e, url) => {
      if (!floatIsAppUrl(url)) e.preventDefault()
    })

    // Persist the float's geometry so multi-monitor users don't reposition it
    // on every launch.
    let floatBoundsTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleFloatBoundsSave = () => {
      if (floatBoundsTimer) clearTimeout(floatBoundsTimer)
      floatBoundsTimer = setTimeout(() => {
        if (!win.isDestroyed()) saveFloatWindowState(win)
      }, 500)
    }
    win.on('resize', scheduleFloatBoundsSave)
    win.on('move', scheduleFloatBoundsSave)

    win.on('ready-to-show', () => win.show())
    win.on('closed', () => {
      if (agentWindows.get(sessionId) === win) agentWindows.delete(sessionId)
      // User closed the pop-out: keep the agent process, demote UI to hidden.
      if (uiModes.get(sessionId) === 'floating') {
        uiModes.set(sessionId, 'hidden')
        broadcast(IPC.agentUiModeChanged, { sessionId, mode: 'hidden' as AgentUiMode })
      }
      sendMain(IPC.agentWindowClosed, sessionId)
    })
    win.on('focus', () => win.flashFrame(false))

    if (process.env.ELECTRON_RENDERER_URL) {
      await win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/agent-window.html?${params}`)
    } else {
      await win.loadFile(join(__dirname, '../renderer/agent-window.html'), {
        query: Object.fromEntries(params.entries())
      })
    }
  })

  ipcMain.on(IPC.agentWindowClose, (_e, sessionId: string) => {
    if (typeof sessionId !== 'string') return
    closeAgentWindow(sessionId, false)
  })

  return {
    closeAll: async () => {
      if (historyNotifyTimer) {
        clearTimeout(historyNotifyTimer)
        historyNotifyTimer = undefined
      }
      for (const requestId of [...handoffWaiters.keys()]) {
        rejectHandoffWaiter(requestId, new Error('DevTerm is closing local agent handoffs.'))
      }
      delegatedBySource.clear()
      for (const id of [...agentWindows.keys()]) closeAgentWindow(id, false)
      await chatManager.closeAll()
      for (const id of [...sessions.keys()]) await closeOne(id)
    },
    runningCount: () => {
      let n = 0
      for (const sess of sessions.values()) if (!sess.agentExited) n++
      return n
    }
  }
}
