import { randomUUID } from 'crypto'
import { mkdirSync } from 'fs'
import { join } from 'path'
import type {
  AgentChatCatalog,
  AgentChatEvent,
  AgentChatMention,
  AgentChatMessage,
  AgentChatModelOption,
  AgentChatPart,
  AgentChatPermissionRequest,
  AgentChatProtocol,
  AgentChatSendOpts,
  AgentChatSlashCommand,
  AgentChatState,
  AgentChatToolStatus,
  AgentExecutionMode,
  AgentKind,
  HostContext
} from '@shared/types'
import { McpBridge, type BridgeInfo } from '../../mcp/server'
import { Policy } from '../../mcp/policy'
import type { ConfirmOutcome } from '../../mcp/tools'
import { browserControl } from '../../browser/control-instance'
import type { SSHManager } from '../../ssh/manager'
import * as approvalRules from '../approval-rules'
import {
  buildAgentsMd,
  deriveAgentSessionId,
  deriveLocalAgentSessionId,
  getBuiltinAgentCapabilities,
  prepareAgentLaunch,
  prepareBuiltinAgentLaunch,
  resolveLocalSpawnCwd,
  resolvePiBin,
  type AgentLaunchExtras
} from '../launch'
import { buildLocalNativeMd, localBrowserToolPrefix } from '../context'
import { buildClaudeMd, prepareClaudeLaunch, resolveClaudeBin } from '../claude-launch'
import { buildCodexMd, codexReasoningEffort, prepareCodexLaunch, resolveCodexBin } from '../codex-launch'
import { buildOpencodeMd, prepareOpencodeLaunch, resolveOpencodeBin } from '../opencode-launch'
import { buildCursorMd, prepareCursorLaunch, resolveCursorBin } from '../cursor-launch'
import {
  antigravityEffort,
  buildAntigravityMd,
  prepareAntigravityLaunch,
  resolveAntigravityBin
} from '../antigravity-launch'
import { buildGrokMd, normalizeGrokEffort, prepareGrokLaunch, resolveGrokBin } from '../grok-launch'
import { buildKimiMd, prepareKimiLaunch, resolveKimiBin } from '../kimi-launch'
import { buildMuseMd, museReasoningEffort, prepareMuseLaunch, resolveMuseBin } from '../muse-launch'
import { assertAgentBinPath } from '../agent-bin'
import { withBinDirOnPath } from '../resolve-cli'
import { resolveAgentWorkspaceDir } from '../workspace-dirs'
import { LocalHostBackend, SshHostBackend, localContext as buildLocalContext } from '../host-backend'
import { formatPromptWithMentions, readMentionedFiles } from '../workspace-files'
import { PiRpcClient } from './pi-rpc'
import { AcpClient, type AcpCatalogUpdate } from './acp-client'
import {
  buildInitialCatalog,
  getDefaultCommands,
  getDefaultEfforts,
  getDefaultModels,
  mergeCommands,
  mergeModels,
  toAgentEffort
} from './catalog'
import { StreamJsonTurnParser } from './stream-json'
import {
  buildRemoteChatShellCommand,
  createLineSplitter,
  spawnLocalChatProcess,
  spawnRemoteChatProcess,
  type ChatProcessHandle
} from './transport'

const ACP_PREFERRED_KINDS = new Set<AgentKind>([
  'antigravity',
  'grok',
  'kimi',
  'muse',
  'opencode',
  'cursor'
])

interface ChatRuntime {
  sessionId: string
  sessionKind: 'local' | 'remote'
  kind: AgentKind
  executionMode: AgentExecutionMode
  protocol?: AgentChatProtocol
  cwd?: string
  running: boolean
  ready: boolean
  messages: AgentChatMessage[]
  pendingPermission?: AgentChatPermissionRequest
  error?: string
  nativeSessionId?: string
  historyId?: string
  model?: string
  effort?: string
  availableModels?: AgentChatModelOption[]
  availableEfforts?: string[]
  commands?: AgentChatSlashCommand[]

  // Persistent protocol handles
  piRpc?: PiRpcClient
  acp?: AcpClient
  acpFallback?: boolean
  activeTurnProc?: ChatProcessHandle
  abortedTurn?: boolean
  activeAssistantId?: string

  // Optional MCP bridge (local-bridge remote sessions, or local browser tools)
  bridge?: McpBridge
  bridgeInfo?: BridgeInfo
  launchCleanup?: () => void
  sshDown?: boolean
  sshDispose?: () => void
}

export interface AgentChatManagerDeps {
  ssh: SSHManager
  dataRoot: string
  emitEvent: (sessionId: string, event: AgentChatEvent) => void
  confirmTool: (sessionId: string, tool: string, detail: string) => Promise<ConfirmOutcome>
  recordPrompt?: (sessionId: string, prompt: string) => void
  recordAssistant?: (sessionId: string, text: string) => void
}

function defaultProtocolFor(kind: AgentKind, acpFallback?: boolean): AgentChatProtocol {
  if (kind === 'devterm' || kind === 'pi') return 'pi-rpc'
  if (ACP_PREFERRED_KINDS.has(kind) && !acpFallback) return 'acp'
  return 'stream-json'
}

function remoteBinSpec(kind: AgentKind): { bin: string; fallbackBin?: string } {
  switch (kind) {
    case 'claude':
      return { bin: 'claude' }
    case 'codex':
      return { bin: 'codex' }
    case 'opencode':
      return { bin: 'opencode' }
    case 'pi':
      return { bin: 'pi' }
    case 'kimi':
      return { bin: 'kimi' }
    case 'grok':
      return { bin: 'grok' }
    case 'antigravity':
      return { bin: 'agy', fallbackBin: 'antigravity' }
    case 'muse':
      return { bin: 'muse' }
    case 'cursor':
      return { bin: 'cursor-agent', fallbackBin: 'agent' }
    case 'devterm':
      throw new Error(
        'DevTerm Agent is bundled locally. Switch execution mode to Local MCP Bridge or pick a CLI installed on the remote host.'
      )
  }
}

function acpSubcommandArgs(kind: AgentKind): string[] {
  switch (kind) {
    case 'grok':
      return ['agent', 'stdio']
    case 'antigravity':
    case 'kimi':
    case 'muse':
    case 'opencode':
    case 'cursor':
      return ['acp']
    default:
      return ['acp']
  }
}

function buildStreamJsonArgs(opts: {
  kind: AgentKind
  prompt: string
  nativeSessionId?: string
  model?: string
  effort?: string
  isLocalNative: boolean
  mcpConfigPath?: string
  appendSystemPrompt?: string
  workspaceCwd?: string
}): string[] {
  const { kind, prompt, nativeSessionId, model, effort } = opts
  switch (kind) {
    case 'claude': {
      const args = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages'
      ]
      if (opts.mcpConfigPath) {
        args.push('--mcp-config', opts.mcpConfigPath, '--strict-mcp-config')
        args.push('--allowedTools', 'mcp__devterm__*')
      }
      if (opts.isLocalNative) {
        args.push('--permission-mode', 'acceptEdits')
      }
      if (opts.appendSystemPrompt) {
        args.push('--append-system-prompt', opts.appendSystemPrompt)
      }
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push('--resume', nativeSessionId)
      args.push(prompt)
      return args
    }

    case 'codex': {
      const sandbox = opts.isLocalNative ? 'workspace-write' : 'read-only'
      if (nativeSessionId) {
        const args = ['exec', 'resume', nativeSessionId, '--json', '--skip-git-repo-check']
        if (model?.trim()) args.push('-m', model.trim())
        const eff = codexReasoningEffort(effort)
        if (eff) args.push('-c', `model_reasoning_effort=${eff}`)
        args.push(prompt)
        return args
      }
      const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', sandbox]
      if (model?.trim()) args.push('-m', model.trim())
      const eff = codexReasoningEffort(effort)
      if (eff) args.push('-c', `model_reasoning_effort=${eff}`)
      args.push(prompt)
      return args
    }

    case 'cursor': {
      const args = [
        '-p',
        '--force',
        '--approve-mcps',
        '--trust',
        '--output-format',
        'stream-json',
        '--stream-partial-output'
      ]
      if (opts.workspaceCwd) args.push('--workspace', opts.workspaceCwd)
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push(`--resume=${nativeSessionId}`)
      args.push(prompt)
      return args
    }

    case 'opencode': {
      const args = ['run', '--format', 'json']
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push('--session', nativeSessionId)
      args.push(prompt)
      return args
    }

    case 'grok': {
      const args = ['-p', '--output-format', 'streaming-json']
      if (model?.trim()) args.push('--model', model.trim())
      const eff = normalizeGrokEffort(effort)
      if (eff) args.push('--effort', eff)
      args.push(prompt)
      return args
    }

    case 'kimi': {
      const args = ['--print', '--output-format', 'stream-json']
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push('--continue')
      args.push('-p', prompt)
      return args
    }

    case 'antigravity': {
      const args = ['-p', prompt]
      if (model?.trim()) args.push('--model', model.trim())
      const eff = antigravityEffort(effort)
      if (eff) args.push('--effort', eff)
      if (nativeSessionId) args.push('--continue')
      return args
    }

    case 'muse': {
      const args = ['exec', '--yolo']
      if (!opts.isLocalNative) args.push('--disable-shell', '--disable-write')
      if (model?.trim()) args.push('--model', model.trim())
      const eff = museReasoningEffort(effort)
      if (eff) args.push('--reasoning-effort', eff)
      args.push(prompt)
      return args
    }

    default:
      return [prompt]
  }
}

export class AgentChatManager {
  private runtimes = new Map<string, ChatRuntime>()
  private cwds = new Map<string, string>()
  private selectedModels = new Map<string, string>()
  private selectedEfforts = new Map<string, string>()

  constructor(private deps: AgentChatManagerDeps) {}

  setCwd(sessionId: string, cwd: string): void {
    const clean = cwd.trim()
    if (!clean) return
    this.cwds.set(sessionId, clean)
    const rt = this.runtimes.get(sessionId)
    if (rt && rt.cwd !== clean) {
      rt.cwd = clean
      this.emitState(rt)
    }
  }

  getState(sessionId: string): AgentChatState | null {
    const rt = this.runtimes.get(sessionId)
    if (!rt) return null
    return this.snapshot(rt)
  }

  async getCatalog(sessionId: string, kind: AgentKind): Promise<AgentChatCatalog> {
    const rt = this.runtimes.get(sessionId)
    let builtinCaps: Awaited<ReturnType<typeof getBuiltinAgentCapabilities>> | undefined
    if (kind === 'devterm' || kind === 'pi') {
      builtinCaps = await getBuiltinAgentCapabilities(false).catch(() => undefined)
    }
    const base = buildInitialCatalog(kind, builtinCaps)
    const sameKind = rt && rt.kind === kind
    const models = sameKind ? mergeModels(rt.availableModels, base.models) : base.models
    const efforts =
      sameKind && rt.availableEfforts?.length ? rt.availableEfforts : base.efforts
    const commands = sameKind ? mergeCommands(rt.commands, getDefaultCommands(kind)) : base.commands
    return {
      kind,
      model: (sameKind ? rt.model : undefined) ?? this.selectedModels.get(sessionId),
      effort: (sameKind ? rt.effort : undefined) ?? this.selectedEfforts.get(sessionId),
      models,
      efforts,
      commands
    }
  }

  async setModel(sessionId: string, model: string, _kind?: AgentKind): Promise<AgentChatState | null> {
    const clean = model.trim()
    if (clean) {
      this.selectedModels.set(sessionId, clean)
    } else {
      this.selectedModels.delete(sessionId)
    }
    const rt = this.runtimes.get(sessionId)
    if (!rt) return null
    rt.model = clean || undefined

    if (clean) {
      if (rt.piRpc?.alive) {
        const matched = rt.availableModels?.find((m) => m.id === clean)
        const slashIdx = clean.indexOf('/')
        const provider = matched?.provider ?? (slashIdx > 0 ? clean.slice(0, slashIdx) : '')
        const modelId = slashIdx > 0 ? clean.slice(slashIdx + 1) : clean
        if (provider && modelId) {
          await rt.piRpc.setModel(provider, modelId)
        }
      } else if (rt.acp?.alive) {
        await rt.acp.setModel(clean)
      }
    }

    this.emitState(rt)
    return this.snapshot(rt)
  }

  async setEffort(sessionId: string, effort: string, _kind?: AgentKind): Promise<AgentChatState | null> {
    const clean = effort.trim()
    if (clean) {
      this.selectedEfforts.set(sessionId, clean)
    } else {
      this.selectedEfforts.delete(sessionId)
    }
    const rt = this.runtimes.get(sessionId)
    if (!rt) return null
    rt.effort = clean || undefined

    if (clean) {
      if (rt.piRpc?.alive) {
        await rt.piRpc.setThinkingLevel(clean)
      } else if (rt.acp?.alive) {
        await rt.acp.setEffort(clean)
      }
    }

    this.emitState(rt)
    return this.snapshot(rt)
  }

  async compact(sessionId: string): Promise<{ ok: boolean; error?: string }> {
    const rt = this.runtimes.get(sessionId)
    if (rt?.piRpc?.alive) {
      try {
        await rt.piRpc.compact()
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return {
      ok: false,
      error: 'Direct compaction is only exposed over Pi RPC; send /compact as a message for this CLI.'
    }
  }

  private applyAcpCatalog(rt: ChatRuntime, update: AcpCatalogUpdate): void {
    if (update.model) rt.model = update.model
    if (update.availableModels?.length) {
      rt.availableModels = mergeModels(update.availableModels, getDefaultModels(rt.kind))
    }
    if (update.effort) rt.effort = update.effort
    if (update.availableEfforts?.length) {
      rt.availableEfforts = update.availableEfforts
    }
    if (update.commands) {
      rt.commands = mergeCommands(update.commands, getDefaultCommands(rt.kind))
    }
    this.emitState(rt)
  }

  private async syncPiCatalog(rt: ChatRuntime, client: PiRpcClient): Promise<void> {
    const [state, models, levels, commands] = await Promise.all([
      client.getState().catch(() => ({} as { model?: string; thinkingLevel?: string })),
      client.getAvailableModels().catch(() => [] as AgentChatModelOption[]),
      client.getAvailableThinkingLevels().catch(() => [] as string[]),
      client.getCommands().catch(() => [] as AgentChatSlashCommand[])
    ])
    if (rt.piRpc !== client) return
    if (!rt.model && state.model) rt.model = state.model
    if (!rt.effort && state.thinkingLevel) rt.effort = state.thinkingLevel
    if (models.length > 0) {
      rt.availableModels = mergeModels(models, rt.availableModels ?? getDefaultModels(rt.kind))
    }
    if (levels.length > 0) {
      rt.availableEfforts = levels
    }
    if (commands.length > 0) {
      rt.commands = mergeCommands(commands, getDefaultCommands(rt.kind))
    }
    this.emitState(rt)
  }

  private snapshot(rt: ChatRuntime): AgentChatState {
    return {
      sessionId: rt.sessionId,
      kind: rt.kind,
      executionMode: rt.executionMode,
      protocol: rt.protocol,
      cwd: rt.cwd,
      running: rt.running,
      ready: rt.ready,
      messages: rt.messages,
      pendingPermission: rt.pendingPermission,
      error: rt.error,
      nativeSessionId: rt.nativeSessionId,
      historyId: rt.historyId,
      model: rt.model,
      effort: rt.effort,
      availableModels: rt.availableModels,
      availableEfforts: rt.availableEfforts,
      commands: rt.commands
    }
  }

  private emitState(rt: ChatRuntime): void {
    this.deps.emitEvent(rt.sessionId, { type: 'state', state: this.snapshot(rt) })
  }

  private getOrCreate(opts: {
    sessionId: string
    kind: AgentKind
    sessionKind: 'local' | 'remote'
    executionMode: AgentExecutionMode
    cwd?: string
  }): ChatRuntime {
    const existing = this.runtimes.get(opts.sessionId)
    if (existing) {
      // If the user switched agent kind or execution mode, tear down the old persistent driver
      // while preserving visible conversation history (like T3 Code mid-thread provider switch!).
      if (existing.kind !== opts.kind || existing.executionMode !== opts.executionMode) {
        const kindChanged = existing.kind !== opts.kind
        this.teardownProcesses(existing)
        existing.kind = opts.kind
        existing.executionMode = opts.executionMode
        existing.protocol = undefined
        existing.nativeSessionId = undefined
        existing.acpFallback = false
        existing.ready = false
        existing.error = undefined
        if (kindChanged) {
          existing.availableModels = undefined
          existing.availableEfforts = getDefaultEfforts(opts.kind)
          existing.commands = mergeCommands(undefined, getDefaultCommands(opts.kind))
          existing.model = this.selectedModels.get(opts.sessionId)
          existing.effort = this.selectedEfforts.get(opts.sessionId)
        }
      }
      if (opts.cwd) existing.cwd = opts.cwd
      return existing
    }

    const rt: ChatRuntime = {
      sessionId: opts.sessionId,
      sessionKind: opts.sessionKind,
      kind: opts.kind,
      executionMode: opts.executionMode,
      cwd: opts.cwd ?? this.cwds.get(opts.sessionId),
      running: false,
      ready: false,
      messages: [],
      model: this.selectedModels.get(opts.sessionId),
      effort: this.selectedEfforts.get(opts.sessionId),
      availableEfforts: getDefaultEfforts(opts.kind),
      commands: mergeCommands(undefined, getDefaultCommands(opts.kind))
    }
    this.runtimes.set(opts.sessionId, rt)
    return rt
  }

  private teardownProcesses(rt: ChatRuntime): void {
    rt.activeTurnProc?.close()
    rt.activeTurnProc = undefined
    rt.piRpc?.close()
    rt.piRpc = undefined
    rt.acp?.close()
    rt.acp = undefined
    rt.pendingPermission = undefined
    rt.sshDispose?.()
    rt.sshDispose = undefined
    const cleanup = rt.launchCleanup
    rt.launchCleanup = undefined
    if (cleanup) {
      try {
        cleanup()
      } catch {
        /* ignore */
      }
    }
    const bridge = rt.bridge
    rt.bridge = undefined
    rt.bridgeInfo = undefined
    if (bridge) void bridge.stop().catch(() => undefined)
  }

  async send(opts: AgentChatSendOpts): Promise<AgentChatState> {
    const isLocal = opts.sessionKind === 'local'
    const effectiveMode: AgentExecutionMode = isLocal
      ? 'local-bridge'
      : opts.kind === 'devterm'
        ? 'local-bridge'
        : (opts.executionMode ?? opts.preferences?.remoteExecutionMode ?? 'remote-native')
    const cwd = opts.cwd?.trim() || this.cwds.get(opts.sessionId)
    if (cwd) this.cwds.set(opts.sessionId, cwd)

    const rt = this.getOrCreate({
      sessionId: opts.sessionId,
      kind: opts.kind,
      sessionKind: opts.sessionKind,
      executionMode: effectiveMode,
      cwd
    })

    if (rt.running) {
      throw new Error('Wait for the current turn to finish or click Stop first.')
    }

    const mentions: AgentChatMention[] = (opts.mentions ?? []).filter((m) => Boolean(m.path?.trim()))
    const userMsg: AgentChatMessage = {
      id: randomUUID(),
      role: 'user',
      createdAt: Date.now(),
      kind: opts.kind,
      mentions: mentions.length > 0 ? mentions : undefined,
      parts: [{ type: 'text', text: opts.prompt.trim() }],
      status: 'done'
    }
    rt.messages.push(userMsg)
    this.deps.emitEvent(rt.sessionId, { type: 'message', message: userMsg })
    this.deps.recordPrompt?.(rt.sessionId, opts.prompt.trim())

    // Build the prompt sent to the agent.
    // - Local / remote-native agents sit directly in the workspace and can read files natively.
    //   Still inline if the user explicitly toggled `inlineMentions`.
    // - Remote `local-bridge` agents run locally in a scratch workspace, so automatically read
    //   `@mentioned` remote files over SFTP and attach them right in the prompt!
    const shouldInline =
      mentions.length > 0 &&
      (opts.inlineMentions === true || (!isLocal && effectiveMode === 'local-bridge'))
    const snapshots = shouldInline
      ? await readMentionedFiles({
          sessionId: opts.sessionId,
          sessionKind: opts.sessionKind,
          cwd: rt.cwd,
          paths: mentions.map((m) => m.path),
          ssh: this.deps.ssh
        })
      : undefined
    const formattedPrompt = formatPromptWithMentions(opts.prompt, mentions, snapshots)

    const effectiveModel =
      opts.model?.trim() || rt.model || this.selectedModels.get(opts.sessionId) || opts.preferences?.model?.trim() || undefined
    const effectiveEffort =
      opts.reasoningEffort?.trim() || opts.effort || rt.effort || this.selectedEfforts.get(opts.sessionId) || undefined
    if (effectiveModel) {
      rt.model = effectiveModel
      this.selectedModels.set(opts.sessionId, effectiveModel)
    }
    if (effectiveEffort) {
      rt.effort = effectiveEffort
      this.selectedEfforts.set(opts.sessionId, effectiveEffort)
    }

    // Create streaming assistant placeholder message
    const assistantMsg: AgentChatMessage = {
      id: randomUUID(),
      role: 'assistant',
      createdAt: Date.now(),
      kind: opts.kind,
      model: effectiveModel,
      parts: [],
      status: 'streaming'
    }
    rt.messages.push(assistantMsg)
    rt.activeAssistantId = assistantMsg.id
    rt.running = true
    rt.abortedTurn = false
    rt.error = undefined
    this.deps.emitEvent(rt.sessionId, { type: 'message', message: assistantMsg })
    this.emitState(rt)

    // Run the turn asynchronously so IPC returns quickly while deltas stream live.
    void this.executeTurn(rt, assistantMsg, formattedPrompt, opts)
    return this.snapshot(rt)
  }

  private closeOpenThinking(msg: AgentChatMessage): void {
    for (const part of msg.parts) {
      if (part.type === 'thinking' && !part.done) part.done = true
    }
  }

  private appendText(rt: ChatRuntime, msg: AgentChatMessage, delta: string): void {
    if (!delta) return
    this.closeOpenThinking(msg)
    const last = msg.parts[msg.parts.length - 1]
    if (last && last.type === 'text') {
      last.text += delta
    } else {
      msg.parts.push({ type: 'text', text: delta })
    }
    this.deps.emitEvent(rt.sessionId, { type: 'text_delta', messageId: msg.id, delta })
  }

  private appendThinking(rt: ChatRuntime, msg: AgentChatMessage, delta: string): void {
    if (!delta) return
    const last = msg.parts[msg.parts.length - 1]
    if (last && last.type === 'thinking' && !last.done) {
      last.text += delta
    } else {
      msg.parts.push({ type: 'thinking', text: delta, done: false })
    }
    this.deps.emitEvent(rt.sessionId, { type: 'thinking_delta', messageId: msg.id, delta })
  }

  private upsertTool(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    tool: {
      callId: string
      name: string
      summary?: string
      args?: string
      output?: string
      status: AgentChatToolStatus
    }
  ): void {
    this.closeOpenThinking(msg)
    const existing = msg.parts.find(
      (p): p is Extract<AgentChatPart, { type: 'tool' }> =>
        p.type === 'tool' && p.callId === tool.callId
    )
    if (existing) {
      if (tool.name) existing.name = tool.name
      if (tool.summary !== undefined) existing.summary = tool.summary
      if (tool.args !== undefined) existing.args = tool.args
      if (tool.output !== undefined) existing.output = tool.output
      existing.status = tool.status
    } else {
      msg.parts.push({ type: 'tool', ...tool })
    }
    this.deps.emitEvent(rt.sessionId, {
      type: 'tool_upsert',
      messageId: msg.id,
      ...tool
    })
  }

  private finishMessage(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    status: 'done' | 'aborted' | 'error',
    error?: string
  ): void {
    if (msg.status !== 'streaming') return
    for (const part of msg.parts) {
      if (part.type === 'thinking') part.done = true
      if (part.type === 'tool' && part.status === 'running') {
        part.status = status === 'done' ? 'completed' : 'error'
      }
    }
    if (error) {
      msg.parts.push({ type: 'error', message: error, recoverable: true })
      rt.error = error
    }
    msg.status = status
    msg.completedAt = Date.now()
    rt.running = false
    rt.activeAssistantId = undefined
    rt.activeTurnProc = undefined
    rt.pendingPermission = undefined

    const finalText = msg.parts
      .filter((p): p is Extract<AgentChatPart, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim()
    if (finalText) this.deps.recordAssistant?.(rt.sessionId, finalText)

    this.deps.emitEvent(rt.sessionId, {
      type: 'message_done',
      messageId: msg.id,
      status,
      error
    })
    this.emitState(rt)
  }

  private async ensureMcpBridge(
    rt: ChatRuntime,
    opts: AgentChatSendOpts,
    context: HostContext
  ): Promise<BridgeInfo> {
    if (rt.bridge && rt.bridgeInfo) return rt.bridgeInfo
    const isLocal = opts.sessionKind === 'local'
    const policy = new Policy('full', (sessionId, command) =>
      approvalRules.match(sessionId, command).then((r) => (r ? { outcome: r.outcome } : undefined))
    )
    const bridge = new McpBridge({
      sessionId: rt.sessionId,
      host: isLocal
        ? new LocalHostBackend()
        : new SshHostBackend(this.deps.ssh, rt.sessionId, () => Boolean(rt.sshDown)),
      getContext: () =>
        isLocal ? context : (this.deps.ssh.getContext(rt.sessionId) ?? context),
      hostDown: () => (isLocal ? false : Boolean(rt.sshDown)),
      airGapped: false,
      policy,
      getCwd: () => this.cwds.get(rt.sessionId) ?? rt.cwd,
      confirm: (tool, detail) => this.deps.confirmTool(rt.sessionId, tool, detail),
      browser: { service: browserControl(), enabled: opts.browserTools !== false },
      hostTools: !isLocal
    })
    const info = await bridge.start()
    rt.bridge = bridge
    rt.bridgeInfo = info
    if (!isLocal && !rt.sshDispose) {
      rt.sshDispose = this.deps.ssh.addStatusListener(rt.sessionId, (st) => {
        rt.sshDown = st.type === 'closed' || st.type === 'reconnecting'
      })
    }
    return info
  }

  private async executeTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    opts: AgentChatSendOpts
  ): Promise<void> {
    const isLocal = opts.sessionKind === 'local'
    const context = isLocal ? buildLocalContext() : this.deps.ssh.getContext(opts.sessionId)
    if (!context) {
      this.finishMessage(rt, msg, 'error', 'Connect the SSH session before messaging the agent.')
      return
    }

    const protocol = defaultProtocolFor(rt.kind, rt.acpFallback)
    rt.protocol = protocol
    this.emitState(rt)

    try {
      if (protocol === 'pi-rpc') {
        await this.runPiRpcTurn(rt, msg, prompt, opts, context)
        return
      }
      if (protocol === 'acp') {
        try {
          await this.runAcpTurn(rt, msg, prompt, opts, context)
          return
        } catch (acpErr) {
          // If ACP startup failed before any text streamed (e.g. older CLI without `acp`
          // subcommand), cleanly fall back to stream-json for this session.
          const hasOutput = msg.parts.some(
            (p) => (p.type === 'text' && p.text.length > 0) || p.type === 'tool'
          )
          if (!hasOutput && !rt.abortedTurn && rt.kind !== 'devterm' && rt.kind !== 'pi') {
            rt.acp?.close()
            rt.acp = undefined
            rt.acpFallback = true
            rt.protocol = 'stream-json'
            this.emitState(rt)
            await this.runStreamJsonTurn(rt, msg, prompt, opts, context)
            return
          }
          throw acpErr
        }
      }
      await this.runStreamJsonTurn(rt, msg, prompt, opts, context)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      this.finishMessage(rt, msg, rt.abortedTurn ? 'aborted' : 'error', rt.abortedTurn ? undefined : errMsg)
    }
  }

  private async runPiRpcTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    opts: AgentChatSendOpts,
    context: HostContext
  ): Promise<void> {
    const isLocal = opts.sessionKind === 'local'
    const isRemoteNative = !isLocal && rt.executionMode === 'remote-native'

    let resolveTurn!: () => void
    let rejectTurn!: (err: Error) => void
    const turnDone = new Promise<void>((res, rej) => {
      resolveTurn = res
      rejectTurn = rej
    })

    const activeCallbacks = {
      onTextDelta: (d: string) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) this.appendText(rt, cur, d)
      },
      onThinkingDelta: (d: string) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) this.appendThinking(rt, cur, d)
      },
      onToolUpsert: (t: {
        callId: string
        name: string
        summary?: string
        args?: string
        output?: string
        status: AgentChatToolStatus
      }) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) this.upsertTool(rt, cur, t)
      },
      onTurnEnd: (info: { error?: string; aborted?: boolean }) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) {
          this.finishMessage(
            rt,
            cur,
            info.aborted ? 'aborted' : info.error ? 'error' : 'done',
            info.error
          )
        }
        resolveTurn()
      },
      onPermissionRequest: (req: {
        requestId: string
        title: string
        detail?: string
        options: AgentChatPermissionRequest['options']
      }) => {
        const full: AgentChatPermissionRequest = { ...req, sessionId: rt.sessionId }
        rt.pendingPermission = full
        this.deps.emitEvent(rt.sessionId, { type: 'permission_request', request: full })
        this.emitState(rt)
      },
      onExit: (code: number, stderr: string) => {
        rt.ready = false
        rt.piRpc = undefined
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur && cur.status === 'streaming') {
          this.finishMessage(
            rt,
            cur,
            rt.abortedTurn ? 'aborted' : 'error',
            rt.abortedTurn ? undefined : stderr || `Agent exited with code ${code}`
          )
        }
        resolveTurn()
      }
    }

    if (!rt.piRpc || !rt.piRpc.alive) {
      const client = new PiRpcClient(activeCallbacks)
      if (isRemoteNative) {
        const args = ['--mode', 'rpc']
        const model = rt.model || opts.model?.trim() || opts.preferences?.model?.trim()
        const effort = rt.effort || opts.reasoningEffort?.trim() || opts.effort
        if (model) args.push('--model', model)
        if (effort) args.push('--thinking', effort)
        const command = buildRemoteChatShellCommand({
          os: context.os,
          cwd: rt.cwd,
          bin: 'pi',
          args
        })
        await client.attach((cb) => spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, command, cb))
      } else {
        const info = await this.ensureMcpBridge(rt, opts, context)
        const spawnCwd = isLocal ? resolveLocalSpawnCwd(rt.cwd) : undefined
        const profile = isLocal ? undefined : this.deps.ssh.getProfile(rt.sessionId)
        const memoryKey = isLocal
          ? deriveLocalAgentSessionId(spawnCwd)
          : deriveAgentSessionId(rt.sessionId, profile)
        const workspaceDir = isLocal
          ? undefined
          : resolveAgentWorkspaceDir(this.deps.dataRoot, memoryKey, {
              hostLabel: context.hostname || 'remote',
              connectionId: profile?.id
            })
        const sessionDir = join(this.deps.dataRoot, 'agent-sessions')
        mkdirSync(sessionDir, { recursive: true })
        const rawEffort = rt.effort || opts.reasoningEffort?.trim() || opts.effort
        const extras: AgentLaunchExtras = {
          model: rt.model || opts.model,
          preferences: opts.preferences,
          effort: toAgentEffort(rawEffort),
          resumeSessions: opts.preferences?.resumeSessions !== false,
          dataRoot: this.deps.dataRoot,
          workspaceDir,
          ...(isLocal
            ? {
                nativeLocal: true,
                spawnCwd,
                appendSystemPrompt: buildLocalNativeMd(context, {
                  cwd: spawnCwd,
                  browserTools: opts.browserTools !== false,
                  agentHandoff: false,
                  toolPrefix: localBrowserToolPrefix(rt.kind)
                })
              }
            : {})
        }
        const briefing = buildAgentsMd(context, false, rt.cwd)
        const piOpts = {
          preferences: opts.preferences,
          sessionDir,
          sessionId: memoryKey,
          ...extras,
          approveProject: isLocal
        }
        const spec =
          rt.kind === 'devterm'
            ? await prepareBuiltinAgentLaunch(briefing, info, piOpts)
            : await prepareAgentLaunch(briefing, info, piOpts)
        rt.launchCleanup?.()
        rt.launchCleanup = spec.cleanup
        const bin = assertAgentBinPath(rt.kind, spec.bin)
        const env = rt.kind === 'devterm' ? spec.env : withBinDirOnPath(spec.env, bin)
        // Put `--mode rpc` right after cli.js (for devterm) or at index 0 (for external pi)
        const rpcArgs =
          rt.kind === 'devterm'
            ? [spec.args[0], '--mode', 'rpc', ...spec.args.slice(1)]
            : ['--mode', 'rpc', ...spec.args]
        await client.attach((cb) =>
          spawnLocalChatProcess({ bin, args: rpcArgs, cwd: spec.cwd, env }, cb)
        )
      }
      rt.piRpc = client
      rt.ready = true
      this.emitState(rt)
      // Sync live models, thinking levels, and commands without delaying the first turn.
      const desiredEffort = rt.effort || opts.reasoningEffort?.trim() || opts.effort
      if (desiredEffort) {
        void client.setThinkingLevel(desiredEffort).catch(() => undefined)
      }
      void this.syncPiCatalog(rt, client)
    } else {
      // Update callbacks pointer indirectly via rt.activeAssistantId; wire turnDone
      // by wrapping a fresh listener on the next agent_end via a dedicated waiter.
      const prevClient = rt.piRpc
      // Rebind turnDone handler via thin shim on the existing client:
      ;(prevClient as unknown as { cb: typeof activeCallbacks }).cb = activeCallbacks
    }

    try {
      await rt.piRpc.prompt(prompt)
      await turnDone
    } catch (err) {
      rejectTurn(err instanceof Error ? err : new Error(String(err)))
      throw err
    }
  }

  private async runAcpTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    opts: AgentChatSendOpts,
    context: HostContext
  ): Promise<void> {
    const isLocal = opts.sessionKind === 'local'
    const isRemoteNative = !isLocal && rt.executionMode === 'remote-native'

    const makeCallbacks = () => ({
      onTextDelta: (d: string) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) this.appendText(rt, cur, d)
      },
      onThinkingDelta: (d: string) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) this.appendThinking(rt, cur, d)
      },
      onToolUpsert: (t: {
        callId: string
        name: string
        summary?: string
        args?: string
        output?: string
        status: AgentChatToolStatus
      }) => {
        const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
        if (cur) this.upsertTool(rt, cur, t)
      },
      onPermissionRequest: (req: {
        requestId: string
        title: string
        detail?: string
        options: AgentChatPermissionRequest['options']
      }) => {
        const full: AgentChatPermissionRequest = { ...req, sessionId: rt.sessionId }
        rt.pendingPermission = full
        this.deps.emitEvent(rt.sessionId, { type: 'permission_request', request: full })
        this.emitState(rt)
      },
      onCatalogUpdate: (update: AcpCatalogUpdate) => {
        this.applyAcpCatalog(rt, update)
      },
      onExit: (_code: number, _stderr: string) => {
        rt.ready = false
        rt.acp = undefined
      }
    })

    if (!rt.acp || !rt.acp.alive) {
      const client = new AcpClient(makeCallbacks())
      const subArgs = acpSubcommandArgs(rt.kind)
      const desiredModel = rt.model || opts.model || opts.preferences?.model || undefined
      const desiredEffort = rt.effort || opts.reasoningEffort || opts.effort || undefined

      if (isRemoteNative) {
        const { bin, fallbackBin } = remoteBinSpec(rt.kind)
        const command = buildRemoteChatShellCommand({
          os: context.os,
          cwd: rt.cwd,
          bin,
          fallbackBin,
          args: subArgs
        })
        const sid = await client.start(
          (cb) => spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, command, cb),
          {
            cwd: rt.cwd || '.',
            model: desiredModel,
            effort: desiredEffort
          }
        )
        rt.nativeSessionId = sid
      } else {
        const info = await this.ensureMcpBridge(rt, opts, context)
        const bin = assertAgentBinPath(rt.kind, await this.resolveLocalBin(rt.kind))
        const spawnCwd = isLocal
          ? resolveLocalSpawnCwd(rt.cwd)
          : resolveAgentWorkspaceDir(
              this.deps.dataRoot,
              deriveAgentSessionId(rt.sessionId, this.deps.ssh.getProfile(rt.sessionId)),
              { hostLabel: context.hostname || 'remote' }
            )
        const mcpServers = [
          {
            name: 'devterm',
            type: 'http' as const,
            url: info.url,
            headers: [{ name: 'Authorization', value: `Bearer ${info.token}` }]
          }
        ]
        const env = withBinDirOnPath({}, bin)
        const sid = await client.start(
          (cb) => spawnLocalChatProcess({ bin, args: subArgs, cwd: spawnCwd, env }, cb),
          {
            cwd: spawnCwd,
            mcpServers,
            model: desiredModel,
            effort: desiredEffort
          }
        )
        rt.nativeSessionId = sid
      }

      rt.acp = client
      rt.ready = true
      this.emitState(rt)
    }

    await rt.acp.prompt(prompt)
    this.finishMessage(rt, msg, rt.abortedTurn ? 'aborted' : 'done')
  }

  private async runStreamJsonTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    opts: AgentChatSendOpts,
    context: HostContext
  ): Promise<void> {
    const isLocal = opts.sessionKind === 'local'
    const isRemoteNative = !isLocal && rt.executionMode === 'remote-native'
    const effectiveModel = rt.model || opts.model || opts.preferences?.model || undefined
    const effectiveEffort = rt.effort || opts.reasoningEffort || opts.effort || undefined

    let streamError: string | undefined
    const parser = new StreamJsonTurnParser(rt.kind, {
      onSessionId: (sid) => {
        rt.nativeSessionId = sid
      },
      onTextDelta: (d) => this.appendText(rt, msg, d),
      onThinkingDelta: (d) => this.appendThinking(rt, msg, d),
      onToolUpsert: (t) => this.upsertTool(rt, msg, t),
      onError: (e) => {
        streamError = e
      }
    })

    let stderrBuf = ''
    const splitter = createLineSplitter((line) => parser.feedLine(line))

    const exitCode = await new Promise<number>((resolve, reject) => {
      const start = async () => {
        if (isRemoteNative) {
          const { bin, fallbackBin } = remoteBinSpec(rt.kind)
          const args = buildStreamJsonArgs({
            kind: rt.kind,
            prompt,
            nativeSessionId: rt.nativeSessionId,
            model: effectiveModel,
            effort: effectiveEffort,
            isLocalNative: true,
            workspaceCwd: rt.cwd
          })
          const command = buildRemoteChatShellCommand({
            os: context.os,
            cwd: rt.cwd,
            bin,
            fallbackBin,
            args
          })
          const handle = await spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, command, {
            onStdout: (chunk) => splitter.push(chunk),
            onStderr: (chunk) => {
              stderrBuf = (stderrBuf + chunk).slice(-8000)
            },
            onExit: (code) => {
              splitter.flush()
              resolve(code)
            }
          })
          rt.activeTurnProc = handle
          handle.endInput()
          return
        }

        // Local or remote `local-bridge`
        const info = await this.ensureMcpBridge(rt, opts, context)
        const spawnCwd = isLocal ? resolveLocalSpawnCwd(rt.cwd) : undefined
        const profile = isLocal ? undefined : this.deps.ssh.getProfile(rt.sessionId)
        const memoryKey = isLocal
          ? deriveLocalAgentSessionId(spawnCwd)
          : deriveAgentSessionId(rt.sessionId, profile)
        const workspaceDir = isLocal
          ? undefined
          : resolveAgentWorkspaceDir(this.deps.dataRoot, memoryKey, {
              hostLabel: context.hostname || 'remote',
              connectionId: profile?.id
            })
        const extras: AgentLaunchExtras = {
          model: effectiveModel,
          preferences: opts.preferences,
          effort: toAgentEffort(effectiveEffort),
          resumeSessions: opts.preferences?.resumeSessions !== false,
          dataRoot: this.deps.dataRoot,
          workspaceDir,
          ...(isLocal
            ? {
                nativeLocal: true,
                spawnCwd,
                appendSystemPrompt: buildLocalNativeMd(context, {
                  cwd: spawnCwd,
                  browserTools: opts.browserTools !== false,
                  agentHandoff: false,
                  toolPrefix: localBrowserToolPrefix(rt.kind)
                })
              }
            : {})
        }

        // Prepare per-CLI isolated config/env (reuses existing launcher config setup)
        const prep = await this.prepareLocalConfigSpec(rt.kind, context, info, extras)
        rt.launchCleanup?.()
        rt.launchCleanup = prep.cleanup

        const mcpConfigIdx = prep.args.indexOf('--mcp-config')
        const mcpConfigPath =
          mcpConfigIdx >= 0 && typeof prep.args[mcpConfigIdx + 1] === 'string'
            ? prep.args[mcpConfigIdx + 1]
            : undefined

        const args = buildStreamJsonArgs({
          kind: rt.kind,
          prompt,
          nativeSessionId: rt.nativeSessionId,
          model: effectiveModel,
          effort: effectiveEffort,
          isLocalNative: isLocal,
          mcpConfigPath,
          appendSystemPrompt: isLocal ? extras.appendSystemPrompt : undefined,
          workspaceCwd: prep.cwd
        })
        const bin = assertAgentBinPath(rt.kind, prep.bin)
        const env = withBinDirOnPath(prep.env, bin)
        const handle = spawnLocalChatProcess(
          { bin, args, cwd: prep.cwd, env },
          {
            onStdout: (chunk) => splitter.push(chunk),
            onStderr: (chunk) => {
              stderrBuf = (stderrBuf + chunk).slice(-8000)
            },
            onExit: (code) => {
              splitter.flush()
              resolve(code)
            }
          }
        )
        rt.activeTurnProc = handle
        handle.endInput()
      }

      start().catch(reject)
    })

    rt.ready = true
    if (rt.abortedTurn) {
      this.finishMessage(rt, msg, 'aborted')
      return
    }
    if (streamError) {
      this.finishMessage(rt, msg, 'error', streamError)
      return
    }
    if (exitCode !== 0 && msg.parts.length === 0) {
      this.finishMessage(
        rt,
        msg,
        'error',
        stderrBuf.trim() || `${rt.kind} exited with code ${exitCode}`
      )
      return
    }
    this.finishMessage(rt, msg, 'done')
  }

  private async resolveLocalBin(kind: AgentKind): Promise<string> {
    switch (kind) {
      case 'claude':
        return resolveClaudeBin()
      case 'codex':
        return resolveCodexBin()
      case 'opencode':
        return resolveOpencodeBin()
      case 'cursor':
        return resolveCursorBin()
      case 'antigravity':
        return resolveAntigravityBin()
      case 'grok':
        return resolveGrokBin()
      case 'kimi':
        return resolveKimiBin()
      case 'muse':
        return resolveMuseBin()
      case 'pi':
        return resolvePiBin()
      default:
        return resolvePiBin()
    }
  }

  private async prepareLocalConfigSpec(
    kind: AgentKind,
    context: HostContext,
    bridge: BridgeInfo,
    extras: AgentLaunchExtras
  ) {
    const cwd = extras.spawnCwd || extras.workspaceDir
    switch (kind) {
      case 'claude':
        return prepareClaudeLaunch(buildClaudeMd(context, false, cwd), bridge, extras)
      case 'codex':
        return prepareCodexLaunch(buildCodexMd(context, false, cwd), bridge, extras)
      case 'opencode':
        return prepareOpencodeLaunch(buildOpencodeMd(context, false, cwd), bridge, extras)
      case 'cursor':
        return prepareCursorLaunch(buildCursorMd(context, false, cwd), bridge, extras)
      case 'antigravity':
        return prepareAntigravityLaunch(buildAntigravityMd(context, false, cwd), bridge, extras)
      case 'grok':
        return prepareGrokLaunch(buildGrokMd(context, false, cwd), bridge, extras)
      case 'kimi':
        return prepareKimiLaunch(buildKimiMd(context, false, cwd), bridge, extras)
      case 'muse':
        return prepareMuseLaunch(buildMuseMd(context, false, cwd), bridge, extras)
      default:
        return prepareAgentLaunch(buildAgentsMd(context, false, cwd), bridge, extras)
    }
  }

  async abort(sessionId: string): Promise<void> {
    const rt = this.runtimes.get(sessionId)
    if (!rt || !rt.running) return
    rt.abortedTurn = true
    if (rt.piRpc?.alive) {
      await rt.piRpc.abort()
    } else if (rt.acp?.alive) {
      rt.acp.cancel()
    } else if (rt.activeTurnProc) {
      rt.activeTurnProc.close()
    }
    const cur = rt.messages.find((m) => m.id === rt.activeAssistantId)
    if (cur && cur.status === 'streaming') {
      this.finishMessage(rt, cur, 'aborted')
    }
  }

  respondPermission(sessionId: string, requestId: string, optionId: string | null): void {
    const rt = this.runtimes.get(sessionId)
    if (!rt) return
    if (rt.pendingPermission?.requestId === requestId) {
      rt.pendingPermission = undefined
    }
    if (rt.acp?.alive) {
      rt.acp.respondPermission(requestId, optionId)
    } else if (rt.piRpc?.alive) {
      rt.piRpc.respondPermission(requestId, optionId ?? 'cancel')
    }
    this.deps.emitEvent(sessionId, { type: 'permission_resolved', requestId })
    this.emitState(rt)
  }

  clear(sessionId: string): void {
    const rt = this.runtimes.get(sessionId)
    if (!rt) return
    this.teardownProcesses(rt)
    rt.messages = []
    rt.running = false
    rt.ready = false
    rt.error = undefined
    rt.nativeSessionId = undefined
    rt.acpFallback = false
    this.deps.emitEvent(sessionId, { type: 'cleared' })
    this.emitState(rt)
  }

  close(sessionId: string): void {
    const rt = this.runtimes.get(sessionId)
    if (!rt) return
    this.teardownProcesses(rt)
    this.runtimes.delete(sessionId)
    this.cwds.delete(sessionId)
    this.selectedModels.delete(sessionId)
    this.selectedEfforts.delete(sessionId)
  }

  async closeAll(): Promise<void> {
    for (const id of [...this.runtimes.keys()]) {
      this.close(id)
    }
  }
}
