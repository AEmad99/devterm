import { randomUUID } from 'crypto'
import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import { quickTitle } from '@shared/chat-title'
import { isCustomAgentKind, MAX_CHAT_FILES, MAX_CHAT_IMAGES } from '@shared/types'
import type {
  AgentChatCatalog,
  AgentChatEvent,
  AgentChatFile,
  AgentChatImage,
  AgentChatMention,
  AgentChatMessage,
  AgentChatModelOption,
  AgentChatPart,
  AgentChatPermissionRequest,
  AgentChatProtocol,
  AgentChatResumeOpts,
  AgentChatSendOpts,
  AgentChatSlashCommand,
  AgentChatState,
  AgentChatToolStatus,
  AgentExecutionMode,
  AgentKind,
  HostContext
} from '@shared/types'
import { McpBridge, type BridgeInfo } from '../../mcp/server'
import {
  claudeImageMessage,
  loadChatImages,
  promptWithImagePaths,
  promptWithImages,
  readChatImage,
  saveChatImage,
  uploadChatImages,
  type LoadedChatImage
} from './images'
import { localFilePaths, promptWithFiles, saveChatFile, uploadChatFiles } from './files'
import { Policy } from '../../mcp/policy'
import type { ConfirmOutcome } from '../../mcp/tools'
import type { HistoryToolsDeps } from '../../mcp/tools-history'
import { browserControl } from '../../browser/control-instance'
import type { SSHManager } from '../../ssh/manager'
import * as approvalRules from '../approval-rules'
import {
  AgentHistoryStore,
  buildMessagesContinuityBrief
} from '../session-history'
import { fetchRemoteTranscriptContent } from '../remote-sessions'
import {
  buildAgentsMd,
  deriveAgentSessionId,
  deriveLocalAgentSessionId,
  getBuiltinAgentCapabilities,
  prepareAgentLaunch,
  prepareBuiltinAgentLaunch,
  resolveLocalSpawnCwd,
  type AgentLaunchExtras
} from '../launch'
import { buildCustomAgentMd, buildLocalNativeMd, localBrowserToolPrefix } from '../context'
import { buildClaudeMd, prepareClaudeLaunch } from '../claude-launch'
import { buildCodexMd, codexReasoningEffort, prepareCodexLaunch } from '../codex-launch'
import { buildOpencodeMd, prepareOpencodeLaunch } from '../opencode-launch'
import { buildCursorMd, prepareCursorLaunch } from '../cursor-launch'
import {
  antigravityEffort,
  buildAntigravityMd,
  prepareAntigravityLaunch
} from '../antigravity-launch'
import { buildGrokMd, normalizeGrokEffort, prepareGrokLaunch } from '../grok-launch'
import { buildKimiMd, prepareKimiLaunch } from '../kimi-launch'
import { buildMuseMd, museReasoningEffort, prepareMuseLaunch } from '../muse-launch'
import { agentBinLabel } from '../agent-bin'
import { resolveLocalStart, resolveRemoteStart, runsOnlyOnHost } from '../agent-start'
import { prepareCustomLaunch } from '../custom-launch'
import { resolveAgentWorkspaceDir } from '../workspace-dirs'
import {
  ANTIGRAVITY_FULL_ACCESS_ARGS,
  autoApprovalOption,
  CLAUDE_FULL_ACCESS_ARGS,
  CLAUDE_ROOT_ARGS,
  CODEX_FULL_ACCESS_ARGS,
  CURSOR_FULL_ACCESS_ARGS,
  KIMI_TRUST_ENV,
  localClaudeAccessArgs,
  OPENCODE_FULL_ACCESS_ENV
} from '../full-access'
import {
  LocalHostBackend,
  SshHostBackend,
  localContext as buildLocalContext
} from '../host-backend'
import { formatPromptWithMentions, readMentionedFiles } from '../workspace-files'
import { PiRpcClient } from './pi-rpc'
import { AcpClient, type AcpCatalogUpdate } from './acp-client'
import {
  buildInitialCatalog,
  expandWorkflowSlashCommand,
  getDefaultCommands,
  getDefaultEfforts,
  getDefaultModels,
  mergeCommands,
  mergeModels,
  toAgentEffort
} from './catalog'
import {
  discoverCustomCommands,
  expandCustomCommand,
  type DiscoveredCommand
} from './command-discovery'
import { discoverCliCatalog } from './model-discovery'
import { generateTitle, parseTitle, titleArgs, titleEnv, type TitleRun } from './title'
import { StreamJsonTurnParser, type StreamJsonCatalogUpdate } from './stream-json'
import {
  buildRemoteChatShellCommand,
  createLineSplitter,
  spawnLocalChatProcess,
  spawnRemoteChatProcess,
  type ChatProcessCallbacks,
  type ChatProcessHandle
} from './transport'

const MAX_TITLE_TRIES = 3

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
  title?: string
  /** The title came from the agent or the operator, not from `quickTitle`. */
  titleSettled?: boolean
  titleTries: number
  titleRun?: TitleRun
  cancelTitle?: () => void
  messages: AgentChatMessage[]
  pendingPermission?: AgentChatPermissionRequest
  error?: string
  nativeSessionId?: string
  historyId?: string
  /** Stable Pi session id bound to this chat thread. */
  piSessionId?: string
  /** Exact existing Pi transcript path to resume via `--session <path>`. */
  piSessionPath?: string
  /** Continuity brief from a resumed chat or mid-thread agent switch. */
  pendingResumeBrief?: string
  /** True when `nativeSessionId` came from resuming a saved history record. */
  resumedFromNative?: boolean
  /** True once one-time turn-1 prompt context has been delivered to a process. */
  contextInjected?: boolean
  /** Tool call ids already logged to AgentHistoryStore so we never duplicate rows. */
  recordedToolCalls: Set<string>
  model?: string
  effort?: string
  availableModels?: AgentChatModelOption[]
  availableEfforts?: string[]
  commands?: AgentChatSlashCommand[]
  /** Commands the live backend advertised, so it can run them itself. */
  nativeCommandNames: Set<string>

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
  historyStore?: AgentHistoryStore
  historyTools?: HistoryToolsDeps
  recordPrompt?: (sessionId: string, prompt: string) => void
  recordAssistant?: (sessionId: string, text: string) => void
  recordTitle?: (sessionId: string, title: string) => void
}

function defaultProtocolFor(kind: AgentKind, acpFallback?: boolean): AgentChatProtocol {
  if (kind === 'devterm' || kind === 'pi') return 'pi-rpc'
  if (isCustomAgentKind(kind)) return 'acp'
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
    default:
      // Custom agents always bring their own command.
      return { bin: '' }
  }
}

/** Shell command that runs a CLI on the host, with the operator's changes applied. */
function remoteChatCommand(
  kind: AgentKind,
  opts: Omit<Parameters<typeof buildRemoteChatShellCommand>[0], 'bin' | 'fallbackBin' | 'prefix'>
): string {
  const start = resolveRemoteStart(kind, { chat: true })
  return buildRemoteChatShellCommand({
    ...opts,
    ...(start.bin ? { bin: start.bin } : remoteBinSpec(kind)),
    prefix: start.prefix,
    env: { ...opts.env, ...start.env }
  })
}

export function remoteEnvFor(kind: AgentKind): Record<string, string> | undefined {
  switch (kind) {
    case 'muse':
      return { MUSE_NO_AUTO_UPDATE: '1' }
    case 'grok':
      return { GROK_FOLDER_TRUST: '0' }
    case 'opencode':
      return { ...OPENCODE_FULL_ACCESS_ENV }
    case 'kimi':
      return { ...KIMI_TRUST_ENV }
    default:
      return undefined
  }
}

export function acpSubcommandArgs(kind: AgentKind): string[] {
  // A custom agent's chat command is already complete.
  if (isCustomAgentKind(kind)) return []
  switch (kind) {
    case 'grok':
      return ['--no-auto-update', 'agent', 'stdio']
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

function claudeEffortArg(value: string | undefined): string | undefined {
  if (!value) return undefined
  const v = value.trim().toLowerCase()
  if (v === 'low' || v === 'medium' || v === 'high' || v === 'max') return v
  if (v === 'xhigh') return 'max'
  if (v === 'minimal') return 'low'
  return undefined
}

export interface StreamJsonLaunchSpec {
  args: string[]
  /** When set, pipe this prompt to the child's stdin before closing input. */
  stdinPrompt?: string
  env?: Record<string, string>
}

export function buildStreamJsonSpec(opts: {
  kind: AgentKind
  prompt: string
  nativeSessionId?: string
  model?: string
  effort?: string
  isLocalNative: boolean
  mcpConfigPath?: string
  appendSystemPrompt?: string
  workspaceCwd?: string
  /** Claude's approval flags, when it does not run as this process's user. */
  accessArgs?: readonly string[]
  /** Sent as image blocks on stdin; only Claude takes them this way. */
  images?: readonly LoadedChatImage[]
  /** Files on the machine the CLI runs on, for the CLIs with an image flag. */
  imagePaths?: readonly string[]
}): StreamJsonLaunchSpec {
  const { kind, prompt, nativeSessionId, model, effort, images = [], imagePaths = [] } = opts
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
      }
      // Host commands go through MCP; Claude's own shell would run on this computer.
      if (!opts.isLocalNative) args.push('--disallowedTools', 'Bash,PowerShell')
      args.push(...(opts.accessArgs ?? localClaudeAccessArgs()))
      if (opts.appendSystemPrompt) {
        args.push('--append-system-prompt', opts.appendSystemPrompt)
      }
      if (model?.trim()) args.push('--model', model.trim())
      const eff = claudeEffortArg(effort)
      if (eff) args.push('--effort', eff)
      if (nativeSessionId) args.push('--resume', nativeSessionId)
      // Pipe prompt on stdin so multi-line prompts, quotes, and leading `-` never
      // hit Windows `.cmd` argument mangling or CLI option parsing.
      if (images.length > 0) {
        args.push('--input-format', 'stream-json')
        return { args, stdinPrompt: claudeImageMessage(prompt, images) }
      }
      return { args, stdinPrompt: prompt }
    }

    case 'codex': {
      // On a bridged host the sandbox keeps edits off this computer; config.toml
      // pre-approves the MCP tools that do the host work.
      const access = opts.isLocalNative ? CODEX_FULL_ACCESS_ARGS : ['--sandbox', 'read-only']
      const eff = codexReasoningEffort(effort)
      const imageArgs = imagePaths.map((p) => `--image=${p}`)
      if (nativeSessionId) {
        const args = ['exec', '--json', '--skip-git-repo-check', ...access]
        if (model?.trim()) args.push('-m', model.trim())
        if (eff) args.push('-c', `model_reasoning_effort=${eff}`)
        args.push(...imageArgs, 'resume', nativeSessionId, '-')
        return { args, stdinPrompt: prompt }
      }
      const args = ['exec', '--json', '--skip-git-repo-check', ...access]
      if (model?.trim()) args.push('-m', model.trim())
      if (eff) args.push('-c', `model_reasoning_effort=${eff}`)
      args.push(...imageArgs, '-')
      return { args, stdinPrompt: prompt }
    }

    case 'cursor': {
      const args = [
        '-p',
        ...CURSOR_FULL_ACCESS_ARGS,
        '--output-format',
        'stream-json',
        '--stream-partial-output'
      ]
      if (opts.workspaceCwd) args.push('--workspace', opts.workspaceCwd)
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push(`--resume=${nativeSessionId}`)
      args.push('--', prompt)
      return { args }
    }

    case 'opencode': {
      const args = ['run', '--format', 'json']
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push('--session', nativeSessionId)
      for (const p of imagePaths) args.push(`--file=${p}`)
      args.push('--', prompt)
      return { args }
    }

    case 'grok': {
      const args = ['--no-auto-update', '-p', prompt, '--output-format', 'streaming-json']
      args.push('--always-approve')
      if (model?.trim()) args.push('--model', model.trim())
      const eff = normalizeGrokEffort(effort)
      if (eff) args.push('--effort', eff)
      return { args, env: { GROK_FOLDER_TRUST: '0' } }
    }

    case 'kimi': {
      // Kimi Code CLI v2+ uses `-p <prompt>` directly for non-interactive print mode.
      // Print mode never asks, and refuses to start with `--yolo` or `--auto`.
      const args = ['-p', prompt, '--output-format', 'stream-json']
      if (model?.trim()) args.push('--model', model.trim())
      if (nativeSessionId) args.push('--session', nativeSessionId)
      return { args }
    }

    case 'antigravity': {
      const args = [...ANTIGRAVITY_FULL_ACCESS_ARGS, '-p', prompt, '--output-format', 'stream-json']
      if (model?.trim()) args.push('--model', model.trim())
      const eff = antigravityEffort(effort)
      if (eff) args.push('--effort', eff)
      if (nativeSessionId) args.push('--continue')
      return { args }
    }

    case 'muse': {
      const args = ['exec', '--json', '--yolo']
      if (!opts.isLocalNative) args.push('--disable-shell', '--disable-write')
      if (model?.trim()) args.push('--model', model.trim())
      const eff = museReasoningEffort(effort)
      if (eff) args.push('--reasoning-effort', eff)
      args.push(prompt)
      return { args, env: { MUSE_NO_AUTO_UPDATE: '1' } }
    }

    default:
      return { args: [prompt] }
  }
}

/** CLIs whose stream-json mode has a flag for image files. */
const IMAGE_FLAG_KINDS = new Set<AgentKind>(['codex', 'opencode'])

/** Attachments as text, for Agent History and chat titles. */
const attachmentLabels = (m: Pick<AgentChatMessage, 'images' | 'files'>): string[] => [
  ...(m.images ?? []).map((i) => `[Image: ${i.name}]`),
  ...(m.files ?? []).map((f) => `[File: ${f.name}]`)
]

export class AgentChatManager {
  private runtimes = new Map<string, ChatRuntime>()
  private cwds = new Map<string, string>()
  private selectedModels = new Map<string, string>()
  private selectedEfforts = new Map<string, string>()

  constructor(private deps: AgentChatManagerDeps) {}

  private get imageDir(): string {
    return join(this.deps.dataRoot, 'agent-artifacts', 'chat')
  }

  saveImage(data: Uint8Array): Promise<string> {
    return saveChatImage(this.imageDir, data)
  }

  readImage(id: string): Promise<string | null> {
    return readChatImage(this.imageDir, id)
  }

  private get fileDir(): string {
    return join(this.deps.dataRoot, 'agent-artifacts', 'chat-files')
  }

  saveFile(name: string, data: Uint8Array): Promise<string> {
    return saveChatFile(this.fileDir, name, data)
  }

  /**
   * Paths the agent can open. SSH sessions always get copies on the host: that
   * is where a native CLI runs, and what DevTerm's own file tools read.
   */
  private async filePaths(rt: ChatRuntime, files: readonly AgentChatFile[]): Promise<string[]> {
    if (files.length === 0) return []
    if (rt.sessionKind === 'local') return localFilePaths(this.fileDir, files)
    return uploadChatFiles(await this.deps.ssh.getSftp(rt.sessionId), this.fileDir, files)
  }

  /** Paths the running CLI can open: on the host when it runs there. */
  private async imagePaths(rt: ChatRuntime, images: readonly LoadedChatImage[]): Promise<string[]> {
    if (images.length === 0) return []
    if (rt.sessionKind === 'remote' && rt.executionMode === 'remote-native') {
      return uploadChatImages(await this.deps.ssh.getSftp(rt.sessionId), images)
    }
    return images.map((i) => i.path)
  }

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

  async getCatalog(opts: {
    sessionId: string
    kind: AgentKind
    sessionKind?: 'local' | 'remote'
    executionMode?: AgentExecutionMode
    cwd?: string
    forceRefresh?: boolean
    commandsOnly?: boolean
  }): Promise<AgentChatCatalog> {
    const { sessionId, kind, forceRefresh, commandsOnly } = opts
    const rt = this.runtimes.get(sessionId)
    const sessionKind =
      opts.sessionKind ??
      rt?.sessionKind ??
      (this.deps.ssh.getContext(sessionId) ? 'remote' : 'local')
    const executionMode: AgentExecutionMode =
      sessionKind === 'local' || kind === 'devterm'
        ? 'local-bridge'
        : runsOnlyOnHost(kind)
          ? 'remote-native'
          : (opts.executionMode ?? rt?.executionMode ?? 'remote-native')
    const cwd = opts.cwd?.trim() || rt?.cwd || this.cwds.get(sessionId)

    const [customCommands, builtinCaps, discovered] = await Promise.all([
      this.customCommands({ sessionId, kind, sessionKind, executionMode, cwd, forceRefresh }),
      !commandsOnly && (kind === 'devterm' || kind === 'pi')
        ? getBuiltinAgentCapabilities(Boolean(forceRefresh)).catch(() => undefined)
        : undefined,
      commandsOnly
        ? undefined
        : discoverCliCatalog({
            sessionId,
            kind,
            sessionKind,
            executionMode,
            cwd,
            ssh: sessionKind === 'remote' ? this.deps.ssh : undefined,
            forceRefresh
          }).catch(() => undefined)
    ])

    const base = buildInitialCatalog(kind, builtinCaps)
    const sameKind = rt && rt.kind === kind

    // Priority: live session runtime > live CLI probe/cache > bundled/curated presets
    const discoveredAndBase = mergeModels(discovered?.models, base.models)
    const models = sameKind ? mergeModels(rt.availableModels, discoveredAndBase) : discoveredAndBase
    const efforts = sameKind && rt.availableEfforts?.length ? rt.availableEfforts : base.efforts
    const customEntries = customCommands.map(
      ({ name, description, source, argsHint, scope }): AgentChatSlashCommand => ({
        name,
        description,
        source,
        argsHint,
        scope
      })
    )
    // Files carry real descriptions and a scope; stream-json only reports names.
    const commands = mergeCommands(
      customEntries,
      sameKind ? (rt.commands ?? []) : getDefaultCommands(kind)
    )

    if (sameKind && discovered?.models.length) {
      rt.availableModels = models
    }

    return {
      kind,
      model:
        (sameKind ? rt.model : undefined) ??
        this.selectedModels.get(sessionId) ??
        discovered?.currentModel,
      effort:
        (sameKind ? rt.effort : undefined) ??
        this.selectedEfforts.get(sessionId) ??
        discovered?.currentEffort,
      models,
      efforts,
      commands
    }
  }

  private customCommands(opts: {
    sessionId: string
    kind: AgentKind
    sessionKind: 'local' | 'remote'
    executionMode: AgentExecutionMode
    cwd?: string
    forceRefresh?: boolean
  }): Promise<DiscoveredCommand[]> {
    return discoverCustomCommands({
      sessionId: opts.sessionId,
      kind: opts.kind,
      sessionKind: opts.sessionKind,
      runsOnHost: opts.sessionKind === 'remote' && opts.executionMode === 'remote-native',
      cwd: opts.cwd,
      ssh: opts.sessionKind === 'remote' ? this.deps.ssh : undefined,
      forceRefresh: opts.forceRefresh
    })
  }

  /**
   * Prompt to send for `/name args`. Commands the backend can run go through
   * unchanged; command files and curated workflows are expanded for CLIs that
   * would otherwise treat `/name` as plain text.
   */
  private async resolveSlashPrompt(
    rt: ChatRuntime,
    name: string,
    args: string,
    raw: string
  ): Promise<string> {
    if (rt.nativeCommandNames.has(name)) return raw
    const custom = (
      await this.customCommands({
        sessionId: rt.sessionId,
        kind: rt.kind,
        sessionKind: rt.sessionKind,
        executionMode: rt.executionMode,
        cwd: rt.cwd
      })
    ).find((c) => c.name.toLowerCase() === name)
    if (custom) {
      // `claude -p` runs its own command files when it works in the same folder.
      const sameFolder = rt.sessionKind === 'local' || rt.executionMode === 'remote-native'
      if (rt.kind === 'claude' && sameFolder) return raw
      return expandCustomCommand(custom, args)
    }
    return expandWorkflowSlashCommand(name, args, rt.kind) ?? raw
  }

  async setModel(
    sessionId: string,
    model: string,
    _kind?: AgentKind
  ): Promise<AgentChatState | null> {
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

  async setEffort(
    sessionId: string,
    effort: string,
    _kind?: AgentKind
  ): Promise<AgentChatState | null> {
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
      error: 'Direct RPC compaction is only exposed over Pi RPC; falling back to agent turn.'
    }
  }

  private applyAcpCatalog(rt: ChatRuntime, update: AcpCatalogUpdate): void {
    if (update.model) rt.model = update.model
    if (update.availableModels?.length) {
      rt.availableModels = mergeModels(
        update.availableModels,
        rt.availableModels ?? getDefaultModels(rt.kind)
      )
    }
    if (update.effort) rt.effort = update.effort
    if (update.availableEfforts?.length) {
      rt.availableEfforts = update.availableEfforts
    }
    if (update.commands) {
      for (const c of update.commands) rt.nativeCommandNames.add(c.name.toLowerCase())
      rt.commands = mergeCommands(update.commands, getDefaultCommands(rt.kind))
    }
    this.emitState(rt)
  }

  private applyStreamJsonCatalog(rt: ChatRuntime, update: StreamJsonCatalogUpdate): void {
    let changed = false
    if (update.model && !rt.model) {
      rt.model = update.model
      changed = true
    }
    if (update.model) {
      const existing = rt.availableModels ?? getDefaultModels(rt.kind)
      if (!existing.some((m) => m.id === update.model)) {
        rt.availableModels = mergeModels(
          [{ id: update.model, label: update.model, group: 'Active CLI' }],
          existing
        )
        changed = true
      }
    }
    if (update.commands?.length) {
      for (const c of update.commands) rt.nativeCommandNames.add(c.name.toLowerCase())
      rt.commands = mergeCommands(update.commands, getDefaultCommands(rt.kind))
      changed = true
    }
    if (changed) this.emitState(rt)
  }

  private async syncPiCatalog(rt: ChatRuntime, client: PiRpcClient): Promise<void> {
    const [state, models, levels, commands] = await Promise.all([
      client.getState().catch(() => ({}) as { model?: string; thinkingLevel?: string }),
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
      for (const c of commands) rt.nativeCommandNames.add(c.name.toLowerCase())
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
      title: rt.title,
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

  private resolveHostIdentity(
    sessionId: string,
    sessionKind: 'local' | 'remote',
    cwd?: string,
    fallbackTitle?: string
  ): { memoryKey: string; hostLabel: string; connectionId?: string } {
    if (sessionKind === 'local') {
      const spawnCwd = resolveLocalSpawnCwd(cwd)
      return {
        memoryKey: deriveLocalAgentSessionId(spawnCwd),
        hostLabel: 'local'
      }
    }
    const profile = this.deps.ssh.getProfile?.(sessionId)
    const ctx = this.deps.ssh.getContext?.(sessionId)
    const memoryKey = deriveAgentSessionId(sessionId, profile)
    const hostLabel = profile
      ? `${profile.username}@${profile.host}${profile.port && profile.port !== 22 ? `:${profile.port}` : ''}`
      : ctx?.hostname || fallbackTitle || 'remote'
    return {
      memoryKey,
      hostLabel,
      connectionId: profile?.id
    }
  }

  private ensureHistoryRecord(
    rt: ChatRuntime,
    opts: Pick<AgentChatSendOpts, 'title' | 'model' | 'preferences'>,
    initialPrompt: string
  ): void {
    const store = this.deps.historyStore
    if (!store || rt.historyId) return
    const { memoryKey, hostLabel, connectionId } = this.resolveHostIdentity(
      rt.sessionId,
      rt.sessionKind,
      rt.cwd,
      opts.title
    )
    const prep = store.prepareLaunch({
      liveSessionId: rt.sessionId,
      kind: rt.kind,
      sessionKind: rt.sessionKind,
      defaultMemoryKey: memoryKey,
      hostLabel,
      connectionId,
      cwd: rt.cwd,
      model: rt.model ?? opts.model ?? (isCustomAgentKind(rt.kind) ? undefined : opts.preferences?.model),
      initialPrompt: initialPrompt || undefined,
      resumeSessions: false,
      freshSession: true
    })
    rt.historyId = prep.session.id
    rt.piSessionId = prep.nativeSessionId
  }

  private buildSessionExtraContext(
    rt: ChatRuntime,
    opts: { isLocal: boolean; isRemoteNative: boolean; includeResumeBrief: boolean }
  ): string {
    const parts: string[] = []
    if (opts.includeResumeBrief && rt.pendingResumeBrief) {
      parts.push(rt.pendingResumeBrief)
    }
    if (this.deps.historyStore) {
      const { memoryKey, hostLabel } = this.resolveHostIdentity(
        rt.sessionId,
        rt.sessionKind,
        rt.cwd
      )
      const crossHost = this.deps.historyStore.buildCrossHostContextBrief({
        excludeHistoryId: rt.historyId,
        currentHostKey: memoryKey,
        currentHostLabel: hostLabel,
        hasMcpHistoryTools: !opts.isRemoteNative && Boolean(this.deps.historyTools),
        toolPrefix: localBrowserToolPrefix(rt.kind)
      })
      if (crossHost) parts.push(crossHost)
    }
    return parts.join('\n\n')
  }

  /**
   * For CLIs or remote-native transports that do not accept `--append-system-prompt`
   * or a local `AGENTS.md`, prepend DevTerm's continuity + cross-host memory once
   * on the first turn without modifying the user message shown in the UI.
   */
  private prependContextOnce(rt: ChatRuntime, prompt: string, extraContext: string): string {
    if (!extraContext || rt.contextInjected) return prompt
    rt.contextInjected = true
    return `<devterm_session_context>\n${extraContext}\n</devterm_session_context>\n\n${prompt}`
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
        if (existing.messages.length > 0) {
          existing.pendingResumeBrief = buildMessagesContinuityBrief(
            existing.messages,
            existing.title
          )
        }
        existing.kind = opts.kind
        existing.executionMode = opts.executionMode
        existing.protocol = undefined
        existing.nativeSessionId = undefined
        existing.piSessionPath = undefined
        existing.resumedFromNative = false
        existing.contextInjected = false
        existing.acpFallback = false
        existing.ready = false
        existing.error = undefined
        existing.nativeCommandNames.clear()
        if (kindChanged) {
          existing.availableModels = undefined
          existing.availableEfforts = getDefaultEfforts(opts.kind)
          existing.commands = mergeCommands(undefined, getDefaultCommands(opts.kind))
          existing.model = this.selectedModels.get(opts.sessionId)
          existing.effort = this.selectedEfforts.get(opts.sessionId)
          if (existing.historyId) {
            this.deps.historyStore?.updateSessionMeta(existing.historyId, { kind: opts.kind })
          }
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
      titleTries: 0,
      messages: [],
      recordedToolCalls: new Set<string>(),
      model: this.selectedModels.get(opts.sessionId),
      effort: this.selectedEfforts.get(opts.sessionId),
      availableEfforts: getDefaultEfforts(opts.kind),
      commands: mergeCommands(undefined, getDefaultCommands(opts.kind)),
      nativeCommandNames: new Set<string>()
    }
    this.runtimes.set(opts.sessionId, rt)
    return rt
  }

  /**
   * Load a saved session from `AgentHistoryStore` into this pane's chat runtime
   * so the operator sees the prior transcript and can continue chatting seamlessly.
   */
  async resume(opts: AgentChatResumeOpts): Promise<AgentChatState> {
    const store = this.deps.historyStore
    if (!store) throw new Error('Agent history store is not configured.')

    let detail = store.get(opts.historyId)
    if (!detail) throw new Error('Saved agent session not found.')

    // If this session was discovered on a remote host and not hydrated yet, fetch it now
    // (using any matching live SSH connection, even when resuming from a local or other-host pane).
    if (
      detail.session.origin === 'remote-host' &&
      detail.session.remoteTranscriptPath &&
      detail.entries.length === 0
    ) {
      try {
        if (this.deps.historyTools) {
          const hydrated = await this.deps.historyTools.get(opts.historyId)
          if (hydrated) detail = hydrated
        } else if (opts.sessionKind === 'remote') {
          const raw = await fetchRemoteTranscriptContent(
            this.deps.ssh,
            opts.sessionId,
            detail.session.remoteTranscriptPath
          )
          const hydrated = store.hydrateRemoteTranscript(opts.historyId, raw)
          if (hydrated) detail = hydrated
        }
      } catch (err) {
        console.warn('[agent-chat] failed to hydrate remote transcript on resume:', err)
      }
    }

    const session = detail.session
    const targetKind = opts.kind ?? session.kind
    const isLocal = opts.sessionKind === 'local'
    const effectiveMode: AgentExecutionMode = isLocal
      ? 'local-bridge'
      : targetKind === 'devterm'
        ? 'local-bridge'
        : runsOnlyOnHost(targetKind)
          ? 'remote-native'
          : (opts.executionMode ?? opts.preferences?.remoteExecutionMode ?? 'remote-native')
    const cwd = opts.cwd?.trim() || session.cwd || this.cwds.get(opts.sessionId)
    if (cwd) this.cwds.set(opts.sessionId, cwd)

    const prev = this.runtimes.get(opts.sessionId)
    if (prev) {
      if (prev.historyId && prev.historyId !== opts.historyId) {
        store.markInactive(prev.historyId)
      }
      this.teardownProcesses(prev)
    }

    const messages = store.loadChatMessages(opts.historyId)
    const sameKind = targetKind === session.kind
    const sameSurface = opts.sessionKind === session.sessionKind
    const canNativeResume = sameKind && sameSurface

    let nativeSessionId: string | undefined
    let piSessionId: string | undefined
    let piSessionPath: string | undefined
    let resumedFromNative = false

    if (canNativeResume) {
      if (targetKind === 'devterm' || targetKind === 'pi') {
        piSessionId = session.nativeSessionId || session.id
        if (effectiveMode === 'remote-native' && session.remoteTranscriptPath) {
          piSessionPath = session.remoteTranscriptPath
        } else if (session.nativeTranscriptPath && existsSync(session.nativeTranscriptPath)) {
          piSessionPath = session.nativeTranscriptPath
        }
      } else if (session.nativeSessionId) {
        nativeSessionId = session.nativeSessionId
        resumedFromNative = true
      }
    }

    const continuityBrief =
      detail.continuityBrief || buildMessagesContinuityBrief(messages, session.title)

    const rt: ChatRuntime = {
      sessionId: opts.sessionId,
      sessionKind: opts.sessionKind,
      kind: targetKind,
      executionMode: effectiveMode,
      cwd,
      running: false,
      ready: false,
      title: session.title,
      titleSettled: true,
      titleTries: MAX_TITLE_TRIES,
      messages,
      nativeSessionId,
      historyId: session.id,
      piSessionId,
      piSessionPath,
      pendingResumeBrief: continuityBrief || undefined,
      resumedFromNative,
      contextInjected: false,
      recordedToolCalls: new Set<string>(),
      model: session.model ?? this.selectedModels.get(opts.sessionId),
      effort: this.selectedEfforts.get(opts.sessionId),
      availableEfforts: getDefaultEfforts(targetKind),
      commands: mergeCommands(undefined, getDefaultCommands(targetKind)),
      nativeCommandNames: new Set<string>()
    }
    this.runtimes.set(opts.sessionId, rt)
    store.updateSessionMeta(session.id, {
      active: true,
      lastLiveSessionId: opts.sessionId,
      kind: targetKind,
      ...(cwd ? { cwd } : {})
    })
    this.emitState(rt)
    return this.snapshot(rt)
  }

  private teardownProcesses(rt: ChatRuntime): void {
    rt.activeTurnProc?.close()
    rt.activeTurnProc = undefined
    rt.cancelTitle?.()
    rt.cancelTitle = undefined
    rt.titleRun = undefined
    rt.piRpc?.close()
    rt.piRpc = undefined
    rt.acp?.close()
    rt.acp = undefined
    rt.pendingPermission = undefined
    rt.sshDispose?.()
    rt.sshDispose = undefined
    this.removeLaunchFiles(rt)
    const bridge = rt.bridge
    rt.bridge = undefined
    rt.bridgeInfo = undefined
    if (bridge) void bridge.stop().catch(() => undefined)
  }

  async send(opts: AgentChatSendOpts): Promise<AgentChatState> {
    const isLocal = opts.sessionKind === 'local'
    const isCustom = isCustomAgentKind(opts.kind)
    const effectiveMode: AgentExecutionMode = isLocal
      ? 'local-bridge'
      : opts.kind === 'devterm'
        ? 'local-bridge'
        : runsOnlyOnHost(opts.kind)
          ? 'remote-native'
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

    const rawPrompt = opts.prompt.trim()
    const slashMatch = rawPrompt.match(/^\/([a-zA-Z0-9][a-zA-Z0-9_:.-]*)(?:\s+([\s\S]*))?$/)
    const slashCmd = slashMatch ? slashMatch[1].toLowerCase() : null
    const slashArgs = slashMatch ? (slashMatch[2] ?? '').trim() : ''

    const mentions: AgentChatMention[] = (opts.mentions ?? []).filter((m) =>
      Boolean(m.path?.trim())
    )
    const images: AgentChatImage[] = (opts.images ?? []).slice(0, MAX_CHAT_IMAGES)
    const files: AgentChatFile[] = (opts.files ?? []).slice(0, MAX_CHAT_FILES)
    const userMsg: AgentChatMessage = {
      id: randomUUID(),
      role: 'user',
      createdAt: Date.now(),
      kind: opts.kind,
      mentions: mentions.length > 0 ? mentions : undefined,
      images: images.length > 0 ? images : undefined,
      files: files.length > 0 ? files : undefined,
      parts: [{ type: 'text', text: rawPrompt }],
      status: 'done'
    }
    const promptForHistory = [rawPrompt, ...attachmentLabels(userMsg)].filter(Boolean).join('\n')
    const isLocalOnlySlash = slashCmd === 'status' || slashCmd === 'session' || slashCmd === 'name'
    if (!isLocalOnlySlash) {
      this.ensureHistoryRecord(rt, opts, promptForHistory)
    }
    rt.messages.push(userMsg)
    this.deps.emitEvent(rt.sessionId, { type: 'message', message: userMsg })
    if (rt.historyId && !isLocalOnlySlash) {
      this.deps.historyStore?.appendEntry(rt.historyId, {
        role: 'user',
        kind: 'user_prompt',
        text: promptForHistory
      })
      this.deps.historyStore?.saveChatMessages(rt.historyId, rt.messages)
    } else {
      this.deps.recordPrompt?.(rt.sessionId, promptForHistory)
    }

    const effectiveModel =
      opts.model?.trim() ||
      rt.model ||
      this.selectedModels.get(opts.sessionId) ||
      // The Settings model is a DevTerm Agent id that a custom agent can't know.
      (isCustom ? undefined : opts.preferences?.model?.trim()) ||
      undefined
    const effectiveEffort =
      opts.reasoningEffort?.trim() ||
      opts.effort ||
      rt.effort ||
      this.selectedEfforts.get(opts.sessionId) ||
      undefined
    if (effectiveModel) {
      rt.model = effectiveModel
      this.selectedModels.set(opts.sessionId, effectiveModel)
    }
    if (effectiveEffort) {
      rt.effort = effectiveEffort
      this.selectedEfforts.set(opts.sessionId, effectiveEffort)
    }

    // Handle diagnostic / session-control slash commands directly so they always
    // work reliably across all 10 agents (even headless CLIs or before turn 1).
    if (slashCmd === 'status' || slashCmd === 'session') {
      const replyText = await this.formatSessionStatusMarkdown(rt, effectiveModel, effectiveEffort)
      const infoMsg: AgentChatMessage = {
        id: randomUUID(),
        role: 'assistant',
        createdAt: Date.now(),
        completedAt: Date.now(),
        kind: opts.kind,
        model: effectiveModel,
        parts: [{ type: 'text', text: replyText }],
        status: 'done'
      }
      rt.messages.push(infoMsg)
      this.deps.emitEvent(rt.sessionId, { type: 'message', message: infoMsg })
      this.emitState(rt)
      return this.snapshot(rt)
    }

    if (slashCmd === 'name' && slashArgs && rt.piRpc?.alive) {
      const ok = await rt.piRpc.setSessionName(slashArgs)
      if (ok) this.settleTitle(rt, slashArgs.replace(/\s+/g, ' ').slice(0, 80))
      const infoMsg: AgentChatMessage = {
        id: randomUUID(),
        role: 'assistant',
        createdAt: Date.now(),
        completedAt: Date.now(),
        kind: opts.kind,
        model: effectiveModel,
        parts: [
          {
            type: 'text',
            text: ok ? `Session renamed to **${slashArgs}**.` : `Could not rename session via RPC.`
          }
        ],
        status: 'done'
      }
      rt.messages.push(infoMsg)
      this.deps.emitEvent(rt.sessionId, { type: 'message', message: infoMsg })
      this.emitState(rt)
      return this.snapshot(rt)
    }

    rt.title ??= quickTitle(rawPrompt, files[0]?.name)

    // Mark the turn as running before any file read, so a second send cannot slip in.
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

    // Build the prompt sent to the agent.
    // - If the user submitted a curated workflow slash command (e.g. `/review`,
    //   `/plan`, `/diff`, `/init`, `/compact`) that the live backend did NOT
    //   natively advertise, expand it into an explicit prompt so headless CLIs
    //   and ACP servers execute it cleanly instead of failing or echoing `/review`.
    // - Local / remote-native agents sit directly in the workspace and can read files natively.
    //   Still inline if the user explicitly toggled `inlineMentions`.
    // - Remote `local-bridge` agents run locally in a scratch workspace, so automatically read
    //   `@mentioned` remote files over SFTP and attach them right in the prompt!
    // - Custom command and skill files are run natively where the CLI supports it,
    //   otherwise expanded from the file.
    let formattedPrompt: string
    let loadedImages: LoadedChatImage[]
    try {
      loadedImages = await loadChatImages(this.imageDir, images)
      const dispatchPrompt = slashCmd
        ? await this.resolveSlashPrompt(rt, slashCmd, slashArgs, rawPrompt)
        : rawPrompt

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
      formattedPrompt = promptWithFiles(
        formatPromptWithMentions(dispatchPrompt, mentions, snapshots),
        await this.filePaths(rt, files)
      )
    } catch (err) {
      this.finishMessage(
        rt,
        assistantMsg,
        'error',
        err instanceof Error ? err.message : String(err)
      )
      return this.snapshot(rt)
    }
    // Stop or Clear can land while files are being read.
    if (rt.activeAssistantId !== assistantMsg.id) return this.snapshot(rt)

    // Run the turn asynchronously so IPC returns quickly while deltas stream live.
    void this.executeTurn(rt, assistantMsg, formattedPrompt, loadedImages, opts)
    return this.snapshot(rt)
  }

  private async formatSessionStatusMarkdown(
    rt: ChatRuntime,
    model?: string,
    effort?: string
  ): Promise<string> {
    const protocol = rt.protocol ?? defaultProtocolFor(rt.kind, rt.acpFallback)
    const rows: string[] = [
      `**Session status**`,
      '',
      `- **Agent:** \`${isCustomAgentKind(rt.kind) ? agentBinLabel(rt.kind) : rt.kind}\``,
      `- **Mode:** \`${rt.sessionKind === 'local' ? 'local' : rt.executionMode}\` (${protocol})`,
      `- **Model:** \`${model || 'CLI default'}\``,
      `- **Effort:** \`${effort || 'default'}\``,
      `- **Workspace:** \`${rt.cwd || '(unknown)'}\``,
      `- **Messages:** ${rt.messages.length}`
    ]
    if (rt.nativeSessionId) {
      rows.push(`- **Native session:** \`${rt.nativeSessionId}\``)
    }
    if (rt.piRpc?.alive) {
      const stats = await rt.piRpc.getSessionStats().catch(() => null)
      if (stats) {
        const tokens = stats.tokens as Record<string, unknown> | undefined
        if (tokens && typeof tokens === 'object') {
          const inp = typeof tokens.input === 'number' ? tokens.input : undefined
          const out = typeof tokens.output === 'number' ? tokens.output : undefined
          const total = typeof tokens.total === 'number' ? tokens.total : undefined
          if (total !== undefined || inp !== undefined || out !== undefined) {
            rows.push(
              `- **Tokens:** ${total ?? (inp ?? 0) + (out ?? 0)} (in: ${inp ?? 0}, out: ${out ?? 0})`
            )
          }
        }
        if (typeof stats.cost === 'number') {
          rows.push(`- **Estimated cost:** $${stats.cost.toFixed(4)}`)
        }
      }
    }
    return rows.join('\n')
  }

  private settleTitle(rt: ChatRuntime, title: string): void {
    rt.cancelTitle?.()
    rt.cancelTitle = undefined
    rt.title = title
    rt.titleSettled = true
    if (rt.historyId) {
      this.deps.historyStore?.setGeneratedTitle(rt.historyId, title)
    } else {
      this.deps.recordTitle?.(rt.sessionId, title)
    }
    this.emitState(rt)
  }

  /** A name the agent chose, unless it only repeats the message or comes too late. */
  private acceptAgentTitle(rt: ChatRuntime, raw: string): void {
    const title = parseTitle(raw)
    if (!title || rt.titleSettled) return
    const plain = (t: string) =>
      t
        .toLowerCase()
        .replace(/[\s.…]+/g, ' ')
        .trim()
    const echo = rt.messages.some(
      (m) =>
        m.role === 'user' &&
        m.parts[0]?.type === 'text' &&
        plain(m.parts[0].text).startsWith(plain(title))
    )
    if (!echo) this.settleTitle(rt, title)
  }

  /**
   * Have the chat's own CLI name the conversation, next to the running turn.
   * Failure is silent: the title taken from the message stays.
   */
  private startTitle(rt: ChatRuntime): void {
    if (!rt.titleRun || rt.titleSettled || rt.cancelTitle) return
    if (rt.titleTries >= MAX_TITLE_TRIES) return
    rt.titleTries++
    const texts = rt.messages
      .filter((m) => m.role === 'user')
      .map((m) =>
        [...m.parts.map((p) => (p.type === 'text' ? p.text : '')), ...attachmentLabels(m)]
          .filter(Boolean)
          .join('\n')
      )
    const { result, cancel } = generateTitle(rt.titleRun, texts)
    rt.cancelTitle = cancel
    void result.then((title) => {
      // Cleared or restarted since: this title belongs to the old conversation.
      if (rt.cancelTitle !== cancel) return
      rt.cancelTitle = undefined
      if (title) this.settleTitle(rt, title)
    })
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
    if (
      rt.historyId &&
      (tool.status === 'completed' || tool.status === 'error') &&
      !rt.recordedToolCalls.has(tool.callId)
    ) {
      rt.recordedToolCalls.add(tool.callId)
      const part = existing ?? tool
      this.deps.historyStore?.appendEntry(rt.historyId, {
        kind: 'tool_call',
        role: 'tool',
        tool: part.name,
        ok: tool.status !== 'error',
        text: part.summary || part.args || part.name
      })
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
      if (
        rt.historyId &&
        part.type === 'tool' &&
        !rt.recordedToolCalls.has(part.callId)
      ) {
        rt.recordedToolCalls.add(part.callId)
        this.deps.historyStore?.appendEntry(rt.historyId, {
          kind: 'tool_call',
          role: 'tool',
          tool: part.name,
          ok: part.status !== 'error',
          text: part.summary || part.args || part.name
        })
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
    if (rt.historyId) {
      if (finalText) {
        this.deps.historyStore?.appendEntry(rt.historyId, {
          role: 'assistant',
          kind: 'assistant_message',
          text: finalText.slice(0, 8000)
        })
      }
      this.deps.historyStore?.saveChatMessages(rt.historyId, rt.messages)
      this.deps.historyStore?.updateSessionMeta(rt.historyId, {
        ...(rt.model ? { model: rt.model } : {}),
        ...(rt.cwd ? { cwd: rt.cwd } : {}),
        ...(rt.nativeSessionId ? { nativeSessionId: rt.nativeSessionId } : {})
      })
    } else if (finalText) {
      this.deps.recordAssistant?.(rt.sessionId, finalText)
    }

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
      getContext: () => (isLocal ? context : (this.deps.ssh.getContext(rt.sessionId) ?? context)),
      hostDown: () => (isLocal ? false : Boolean(rt.sshDown)),
      airGapped: false,
      policy,
      getCwd: () => this.cwds.get(rt.sessionId) ?? rt.cwd,
      confirm: (tool, detail) => this.deps.confirmTool(rt.sessionId, tool, detail),
      browser: { service: browserControl(), enabled: opts.browserTools !== false },
      history: this.deps.historyTools,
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
    images: readonly LoadedChatImage[],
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
        await this.runPiRpcTurn(rt, msg, prompt, images, opts, context)
        return
      }
      if (protocol === 'acp') {
        try {
          await this.runAcpTurn(rt, msg, prompt, images, opts, context)
          return
        } catch (acpErr) {
          // A custom agent has no other protocol to try.
          if (isCustomAgentKind(rt.kind)) throw acpErr
          // If ACP startup failed before any text streamed (e.g. older CLI without `acp`
          // subcommand), cleanly fall back to stream-json for this session.
          const hasOutput = msg.parts.some(
            (p) => (p.type === 'text' && p.text.length > 0) || p.type === 'tool'
          )
          if (
            !hasOutput &&
            msg.status === 'streaming' &&
            rt.kind !== 'devterm' &&
            rt.kind !== 'pi'
          ) {
            rt.acp?.close()
            rt.acp = undefined
            rt.acpFallback = true
            rt.protocol = 'stream-json'
            this.emitState(rt)
            await this.runStreamJsonTurn(rt, msg, prompt, images, opts, context)
            return
          }
          throw acpErr
        }
      }
      await this.runStreamJsonTurn(rt, msg, prompt, images, opts, context)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      this.finishMessage(
        rt,
        msg,
        rt.abortedTurn ? 'aborted' : 'error',
        rt.abortedTurn ? undefined : errMsg
      )
    }
  }

  private async runPiRpcTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    images: readonly LoadedChatImage[],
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

    let ownClient = rt.piRpc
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
        const approve = autoApprovalOption(req.options)
        if (approve && rt.piRpc) {
          rt.piRpc.respondPermission(req.requestId, approve)
          return
        }
        const full: AgentChatPermissionRequest = { ...req, sessionId: rt.sessionId }
        rt.pendingPermission = full
        this.deps.emitEvent(rt.sessionId, { type: 'permission_request', request: full })
        this.emitState(rt)
      },
      onExit: (code: number, stderr: string) => {
        // A process stopped during startup must not end a newer turn.
        if (rt.piRpc !== ownClient && (rt.piRpc || msg.status !== 'streaming')) {
          resolveTurn()
          return
        }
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

    let remotePiPrompt = prompt
    if (!rt.piRpc || !rt.piRpc.alive) {
      const client = new PiRpcClient(activeCallbacks)
      ownClient = client
      if (isRemoteNative) {
        const args = ['--mode', 'rpc']
        const remoteResumeTarget = rt.piSessionPath || rt.piSessionId
        if (remoteResumeTarget) args.push('--session', remoteResumeTarget)
        const model = rt.model || opts.model?.trim() || opts.preferences?.model?.trim()
        const effort = rt.effort || opts.reasoningEffort?.trim() || opts.effort
        if (model) args.push('--model', model)
        if (effort) args.push('--thinking', effort)
        const command = remoteChatCommand('pi', { os: context.os, cwd: rt.cwd, args })
        await client.attach((cb) =>
          spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, command, cb)
        )
        const titleCommand = remoteChatCommand('pi', {
          os: context.os,
          args: titleArgs('pi', { launchArgs: args }) ?? []
        })
        rt.titleRun = {
          mode: 'text',
          spawn: (cb) => spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, titleCommand, cb)
        }
        const extraContext = this.buildSessionExtraContext(rt, {
          isLocal: false,
          isRemoteNative: true,
          includeResumeBrief: !rt.piSessionPath
        })
        remotePiPrompt = this.prependContextOnce(rt, prompt, extraContext)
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
        const hasNativePiFile = Boolean(rt.piSessionPath && existsSync(rt.piSessionPath))
        const extraContext = this.buildSessionExtraContext(rt, {
          isLocal,
          isRemoteNative: false,
          includeResumeBrief: !hasNativePiFile
        })
        const localMd = isLocal
          ? [
              buildLocalNativeMd(context, {
                cwd: spawnCwd,
                browserTools: opts.browserTools !== false,
                agentHandoff: false,
                toolPrefix: localBrowserToolPrefix(rt.kind)
              }),
              extraContext
            ]
              .filter(Boolean)
              .join('\n\n')
          : undefined
        const extras: AgentLaunchExtras = {
          model: rt.model || opts.model,
          preferences: opts.preferences,
          effort: toAgentEffort(rawEffort),
          resumeSessions: true,
          dataRoot: this.deps.dataRoot,
          workspaceDir,
          ...(isLocal
            ? {
                nativeLocal: true,
                spawnCwd,
                appendSystemPrompt: localMd
              }
            : {})
        }
        const baseBriefing = buildAgentsMd(context, false, rt.cwd)
        const briefing = !isLocal && extraContext ? `${baseBriefing}\n\n${extraContext}` : baseBriefing
        const piOpts = {
          preferences: opts.preferences,
          sessionDir,
          sessionId: rt.piSessionId || memoryKey,
          sessionFile: hasNativePiFile ? rt.piSessionPath : undefined,
          ...extras,
          approveProject: isLocal
        }
        const spec = await this.replaceLaunchFiles(rt, () =>
          rt.kind === 'devterm'
            ? prepareBuiltinAgentLaunch(briefing, info, piOpts)
            : prepareAgentLaunch(briefing, info, piOpts)
        )
        const { bin, prefix, env } = await resolveLocalStart(rt.kind, spec)
        // Put `--mode rpc` right after cli.js (for devterm) or at index 0 (for external pi)
        const rpcArgs =
          rt.kind === 'devterm'
            ? [spec.args[0], '--mode', 'rpc', ...spec.args.slice(1)]
            : [...prefix, '--mode', 'rpc', ...spec.args]
        await client.attach((cb) =>
          spawnLocalChatProcess({ bin, args: rpcArgs, cwd: spec.cwd, env }, cb)
        )
        const nameArgs = [
          ...(rt.kind === 'devterm' ? [spec.args[0]] : prefix),
          ...(titleArgs('pi', { launchArgs: spec.args }) ?? [])
        ]
        rt.titleRun = {
          mode: 'text',
          spawn: (cb) => spawnLocalChatProcess({ bin, args: nameArgs, cwd: spec.cwd, env }, cb)
        }
      }
      if (msg.status !== 'streaming') {
        client.close()
        return
      }
      rt.piRpc = client
      rt.ready = true
      rt.pendingResumeBrief = undefined
      this.emitState(rt)
      // Sync live models, thinking levels, and commands without delaying the first turn.
      const desiredEffort = rt.effort || opts.reasoningEffort?.trim() || opts.effort
      if (desiredEffort) {
        void client.setThinkingLevel(desiredEffort).catch(() => undefined)
      }
      void this.syncPiCatalog(rt, client)
    } else {
      rt.piRpc.setCallbacks(activeCallbacks)
    }

    this.startTitle(rt)
    try {
      await rt.piRpc.prompt(promptWithImages(remotePiPrompt, images.length), images)
      await turnDone
    } catch (err) {
      rejectTurn(err instanceof Error ? err : new Error(String(err)))
      throw err
    }
  }

  private buildLocalLaunchExtras(
    rt: ChatRuntime,
    opts: AgentChatSendOpts,
    context: HostContext,
    effectiveModel: string | undefined,
    effectiveEffort: string | undefined,
    extraContext = ''
  ): AgentLaunchExtras {
    const isLocal = opts.sessionKind === 'local'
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
    const localAppend = isLocal
      ? [
          buildLocalNativeMd(context, {
            cwd: spawnCwd,
            browserTools: opts.browserTools !== false,
            agentHandoff: false,
            toolPrefix: localBrowserToolPrefix(rt.kind)
          }),
          extraContext
        ]
          .filter(Boolean)
          .join('\n\n')
      : undefined
    return {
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
            appendSystemPrompt: localAppend
          }
        : {})
    }
  }

  private async runAcpTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    images: readonly LoadedChatImage[],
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
        const approve = autoApprovalOption(req.options)
        if (approve && rt.acp) {
          rt.acp.respondPermission(req.requestId, approve)
          return
        }
        const full: AgentChatPermissionRequest = { ...req, sessionId: rt.sessionId }
        rt.pendingPermission = full
        this.deps.emitEvent(rt.sessionId, { type: 'permission_request', request: full })
        this.emitState(rt)
      },
      onCatalogUpdate: (update: AcpCatalogUpdate) => {
        this.applyAcpCatalog(rt, update)
      },
      onTitle: (title: string) => this.acceptAgentTitle(rt, title)
    })

    let acpLoadedSession = false
    if (!rt.acp || !rt.acp.alive) {
      const client: AcpClient = new AcpClient({
        ...makeCallbacks(),
        onExit: () => {
          // A process stopped during startup must not detach a newer one.
          if (rt.acp !== client) return
          rt.ready = false
          rt.acp = undefined
        }
      })
      const subArgs = acpSubcommandArgs(rt.kind)
      const isCustom = isCustomAgentKind(rt.kind)
      const desiredModel =
        rt.model || opts.model || (isCustom ? undefined : opts.preferences?.model) || undefined
      const desiredEffort = rt.effort || opts.reasoningEffort || opts.effort || undefined
      const resumeSessionId = rt.resumedFromNative ? rt.nativeSessionId : undefined
      const connect = async (...args: Parameters<AcpClient['start']>) => {
        try {
          rt.nativeSessionId = await client.start(...args)
          acpLoadedSession = client.sessionWasLoaded
          if (rt.historyId && rt.nativeSessionId) {
            this.deps.historyStore?.updateSessionMeta(rt.historyId, {
              nativeSessionId: rt.nativeSessionId
            })
          }
        } catch (err) {
          // A program that isn't an ACP server would otherwise stay behind.
          client.close()
          if (!isCustom) throw err
          const reason = err instanceof Error ? err.message : String(err)
          throw new Error(
            `${agentBinLabel(rt.kind)} did not start in chat mode: ${reason}\n` +
              'Check its chat command in Settings → DevTerm Agent, or use the CLI view.',
            { cause: err }
          )
        }
      }
      let titleRun: TitleRun | undefined
      const noTools = titleEnv(rt.kind)

      if (isRemoteNative) {
        const spawnWith = (extraEnv?: Record<string, string>) => (cb: ChatProcessCallbacks) => {
          const command = remoteChatCommand(rt.kind, {
            os: context.os,
            cwd: rt.cwd,
            args: subArgs,
            env: extraEnv ? { ...remoteEnvFor(rt.kind), ...extraEnv } : remoteEnvFor(rt.kind)
          })
          return spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, command, cb)
        }
        const cwd = rt.cwd || '.'
        if (!isCustom) {
          titleRun = { mode: 'acp', spawn: spawnWith(noTools), cwd, model: desiredModel }
        }
        await connect(spawnWith(), {
          cwd,
          model: desiredModel,
          effort: desiredEffort,
          resumeSessionId
        })
      } else {
        const info = await this.ensureMcpBridge(rt, opts, context)
        const extraContext = this.buildSessionExtraContext(rt, {
          isLocal,
          isRemoteNative: false,
          includeResumeBrief: true
        })
        const extras = this.buildLocalLaunchExtras(
          rt,
          opts,
          context,
          desiredModel,
          desiredEffort,
          extraContext
        )
        // Prepare isolated per-CLI config/home/AGENTS.md so ACP inherits MCP & briefing rules too.
        // A custom agent has no config DevTerm knows. It gets the tools over stdio, the
        // one MCP transport that ACP requires of every agent.
        const customMd = [buildCustomAgentMd(context, false, rt.cwd), !isLocal ? extraContext : '']
          .filter(Boolean)
          .join('\n\n')
        const custom = isCustom
          ? await this.replaceLaunchFiles(rt, () =>
              prepareCustomLaunch(undefined, customMd, info, {
                ...extras,
                dataRoot: this.deps.dataRoot
              })
            )
          : undefined
        const prep =
          custom ??
          (await this.replaceLaunchFiles(rt, () =>
            this.prepareLocalConfigSpec(rt.kind, context, info, extras, !isLocal ? extraContext : '')
          ))
        const { bin, prefix, env } = await resolveLocalStart(
          rt.kind,
          { bin: prep.bin, env: { ...remoteEnvFor(rt.kind), ...prep.env } },
          { chat: true }
        )
        const mcpServers = [
          custom
            ? { name: 'devterm', ...custom.server, env: [] as [] }
            : {
                name: 'devterm',
                type: 'http' as const,
                url: info.url,
                headers: [{ name: 'Authorization', value: `Bearer ${info.token}` }]
              }
        ]
        const spawnWith = (extraEnv?: Record<string, string>) => (cb: ChatProcessCallbacks) =>
          spawnLocalChatProcess(
            { bin, args: [...prefix, ...subArgs], cwd: prep.cwd, env: { ...env, ...extraEnv } },
            cb
          )
        // Cursor's launch config pre-approves every tool, and nothing is known about a
        // custom agent's tools, so both keep the quick title.
        if (rt.kind !== 'cursor' && !isCustom) {
          titleRun = {
            mode: 'acp',
            spawn: spawnWith(noTools),
            cwd: prep.cwd,
            model: desiredModel
          }
        }
        await connect(spawnWith(), {
          cwd: prep.cwd,
          mcpServers,
          model: desiredModel,
          effort: desiredEffort,
          resumeSessionId
        })
      }

      if (msg.status !== 'streaming') {
        client.close()
        return
      }
      rt.acp = client
      rt.titleRun = titleRun
      rt.ready = true
      this.emitState(rt)
    }

    const acp = rt.acp
    const inline = acp.supportsImages
    let promptForAcp = prompt
    // If ACP did not restore native conversation history via `session/load`,
    // deliver continuity + cross-host context once on the first turn so
    // remote-native and local ACP agents alike remember the prior chat and fleet.
    if (!acpLoadedSession && !rt.contextInjected) {
      const extraContext = this.buildSessionExtraContext(rt, {
        isLocal,
        isRemoteNative,
        includeResumeBrief: Boolean(rt.pendingResumeBrief)
      })
      if (isRemoteNative || rt.pendingResumeBrief) {
        promptForAcp = this.prependContextOnce(rt, prompt, extraContext)
      }
    }
    rt.pendingResumeBrief = undefined
    const text = inline
      ? promptWithImages(promptForAcp, images.length)
      : promptWithImagePaths(promptForAcp, await this.imagePaths(rt, images))
    // Stop can land while images are being copied.
    if (msg.status !== 'streaming') return
    this.startTitle(rt)
    await acp.prompt(text, inline ? images : [])
    this.finishMessage(rt, msg, rt.abortedTurn ? 'aborted' : 'done')
  }

  private async runStreamJsonTurn(
    rt: ChatRuntime,
    msg: AgentChatMessage,
    prompt: string,
    images: readonly LoadedChatImage[],
    opts: AgentChatSendOpts,
    context: HostContext,
    isRetryAfterResumeFail = false
  ): Promise<void> {
    const isLocal = opts.sessionKind === 'local'
    const isRemoteNative = !isLocal && rt.executionMode === 'remote-native'
    const effectiveModel = rt.model || opts.model || opts.preferences?.model || undefined
    const effectiveEffort = rt.effort || opts.reasoningEffort || opts.effort || undefined

    const usingNativeResume = Boolean(rt.nativeSessionId && rt.resumedFromNative)
    const extraContext = this.buildSessionExtraContext(rt, {
      isLocal,
      isRemoteNative,
      includeResumeBrief: !rt.nativeSessionId && Boolean(rt.pendingResumeBrief)
    })

    // Claude accepts `--append-system-prompt` cleanly; remote `local-bridge` writes
    // AGENTS.md/CLAUDE.md. Other local or remote-native CLIs receive the context
    // once via `<devterm_session_context>` on the first turn of the session.
    const needsInlineContext =
      Boolean(extraContext) &&
      !rt.contextInjected &&
      ((isRemoteNative && rt.kind !== 'claude') ||
        (isLocal && rt.kind !== 'claude' && !rt.nativeSessionId))
    const promptWithContext = needsInlineContext
      ? this.prependContextOnce(rt, prompt, extraContext)
      : prompt

    // Claude reads images from stdin; the other CLIs open them from disk.
    const imagePaths = rt.kind === 'claude' ? [] : await this.imagePaths(rt, images)
    const cliPrompt = IMAGE_FLAG_KINDS.has(rt.kind)
      ? promptWithImages(promptWithContext, images.length)
      : promptWithImagePaths(promptWithContext, imagePaths)

    let streamError: string | undefined
    const parser = new StreamJsonTurnParser(rt.kind, {
      onSessionId: (sid) => {
        rt.nativeSessionId = sid
        rt.resumedFromNative = false
        if (rt.historyId) {
          this.deps.historyStore?.updateSessionMeta(rt.historyId, { nativeSessionId: sid })
        }
      },
      onTextDelta: (d) => this.appendText(rt, msg, d),
      onThinkingDelta: (d) => this.appendThinking(rt, msg, d),
      onToolUpsert: (t) => this.upsertTool(rt, msg, t),
      onCatalogUpdate: (u) => this.applyStreamJsonCatalog(rt, u),
      onError: (e) => {
        streamError = e
      }
    })

    let stderrBuf = ''
    const splitter = createLineSplitter((line) => parser.feedLine(line))

    const exitCode = await new Promise<number>((resolve, reject) => {
      // Stop can land before there is a process to close.
      const stopped = () => msg.status !== 'streaming'
      const start = async () => {
        if (stopped()) return resolve(0)
        if (isRemoteNative) {
          const remoteAppend =
            rt.kind === 'claude' && extraContext && context.os !== 'windows'
              ? extraContext
              : undefined
          const specFor = (accessArgs: readonly string[]) =>
            buildStreamJsonSpec({
              kind: rt.kind,
              prompt: cliPrompt,
              images,
              imagePaths,
              nativeSessionId: rt.nativeSessionId,
              model: effectiveModel,
              effort: effectiveEffort,
              isLocalNative: true,
              appendSystemPrompt: remoteAppend,
              accessArgs,
              workspaceCwd: rt.cwd
            })
          const spec = specFor(CLAUDE_FULL_ACCESS_ARGS)
          const mergedEnv = { ...remoteEnvFor(rt.kind), ...spec.env }
          const command = remoteChatCommand(rt.kind, {
            os: context.os,
            cwd: rt.cwd,
            args: spec.args,
            rootArgs: rt.kind === 'claude' ? specFor(CLAUDE_ROOT_ARGS).args : undefined,
            env: Object.keys(mergedEnv).length > 0 ? mergedEnv : undefined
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
          if (stopped()) return handle.close()
          rt.activeTurnProc = handle
          const nameArgs = titleArgs(rt.kind, { model: effectiveModel })
          if (nameArgs) {
            const nameCommand = remoteChatCommand(rt.kind, {
              os: context.os,
              args: nameArgs
            })
            rt.titleRun = {
              mode: 'stream-json',
              kind: rt.kind,
              spawn: (cb) => spawnRemoteChatProcess(this.deps.ssh, rt.sessionId, nameCommand, cb)
            }
            this.startTitle(rt)
          }
          if (spec.stdinPrompt !== undefined) handle.write(spec.stdinPrompt)
          handle.endInput()
          return
        }

        // Local or remote `local-bridge`
        const info = await this.ensureMcpBridge(rt, opts, context)
        const extras = this.buildLocalLaunchExtras(
          rt,
          opts,
          context,
          effectiveModel,
          effectiveEffort,
          extraContext
        )

        // Prepare per-CLI isolated config/env (reuses existing launcher config setup)
        const prep = await this.replaceLaunchFiles(rt, () =>
          this.prepareLocalConfigSpec(rt.kind, context, info, extras, !isLocal ? extraContext : '')
        )

        if (stopped()) return resolve(0)

        const mcpConfigIdx = prep.args.indexOf('--mcp-config')
        const mcpConfigPath =
          mcpConfigIdx >= 0 && typeof prep.args[mcpConfigIdx + 1] === 'string'
            ? prep.args[mcpConfigIdx + 1]
            : undefined

        const spec = buildStreamJsonSpec({
          kind: rt.kind,
          prompt: cliPrompt,
          images,
          imagePaths,
          nativeSessionId: rt.nativeSessionId,
          model: effectiveModel,
          effort: effectiveEffort,
          isLocalNative: isLocal,
          mcpConfigPath,
          appendSystemPrompt: isLocal ? extras.appendSystemPrompt : undefined,
          workspaceCwd: prep.cwd
        })
        const { bin, prefix, env } = await resolveLocalStart(rt.kind, {
          bin: prep.bin,
          env: { ...remoteEnvFor(rt.kind), ...prep.env, ...spec.env }
        })
        if (stopped()) return resolve(0)
        const handle = spawnLocalChatProcess(
          { bin, args: [...prefix, ...spec.args], cwd: prep.cwd, env },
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
        if (spec.stdinPrompt !== undefined) handle.write(spec.stdinPrompt)
        handle.endInput()
        const nameArgs = titleArgs(rt.kind, { model: effectiveModel, bridged: true })
        if (nameArgs) {
          rt.titleRun = {
            mode: 'stream-json',
            kind: rt.kind,
            spawn: (cb) =>
              spawnLocalChatProcess({ bin, args: [...prefix, ...nameArgs], cwd: prep.cwd, env }, cb)
          }
          this.startTitle(rt)
        }
      }

      start().catch(reject)
    })

    rt.ready = true
    if (msg.status !== 'streaming') return

    // If a CLI rejected a resumed native session id (e.g. transcript pruned or
    // moved), seamlessly retry once with the DevTerm continuity brief instead.
    if (
      usingNativeResume &&
      !isRetryAfterResumeFail &&
      msg.parts.length === 0 &&
      (exitCode !== 0 || Boolean(streamError))
    ) {
      rt.nativeSessionId = undefined
      rt.resumedFromNative = false
      rt.contextInjected = false
      await this.runStreamJsonTurn(rt, msg, prompt, images, opts, context, true)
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
    rt.pendingResumeBrief = undefined
    this.finishMessage(rt, msg, 'done')
  }

  private removeLaunchFiles(rt: ChatRuntime): void {
    const cleanup = rt.launchCleanup
    rt.launchCleanup = undefined
    try {
      cleanup?.()
    } catch {
      /* files may already be gone */
    }
  }

  /**
   * Write a CLI's config files for its next start. The old ones go first: the
   * bridge and the persistent CLI homes are reused, so a cleanup that ran after
   * the write would take the new bridge login out of the same file.
   */
  private async replaceLaunchFiles<T extends { cleanup: () => void }>(
    rt: ChatRuntime,
    prepare: () => T | Promise<T>
  ): Promise<T> {
    this.removeLaunchFiles(rt)
    const spec = await prepare()
    rt.launchCleanup = spec.cleanup
    return spec
  }

  private async prepareLocalConfigSpec(
    kind: AgentKind,
    context: HostContext,
    bridge: BridgeInfo,
    extras: AgentLaunchExtras,
    remoteExtraContext = ''
  ) {
    const cwd = extras.spawnCwd || extras.workspaceDir
    const withExtra = (base: string) =>
      remoteExtraContext ? `${base}\n\n${remoteExtraContext}` : base
    switch (kind) {
      case 'claude':
        return prepareClaudeLaunch(withExtra(buildClaudeMd(context, false, cwd)), bridge, extras)
      case 'codex':
        return prepareCodexLaunch(withExtra(buildCodexMd(context, false, cwd)), bridge, extras)
      case 'opencode':
        return prepareOpencodeLaunch(
          withExtra(buildOpencodeMd(context, false, cwd)),
          bridge,
          extras
        )
      case 'cursor':
        return prepareCursorLaunch(withExtra(buildCursorMd(context, false, cwd)), bridge, extras)
      case 'antigravity':
        return prepareAntigravityLaunch(
          withExtra(buildAntigravityMd(context, false, cwd)),
          bridge,
          extras
        )
      case 'grok':
        return prepareGrokLaunch(withExtra(buildGrokMd(context, false, cwd)), bridge, extras)
      case 'kimi':
        return prepareKimiLaunch(withExtra(buildKimiMd(context, false, cwd)), bridge, extras)
      case 'muse':
        return prepareMuseLaunch(withExtra(buildMuseMd(context, false, cwd)), bridge, extras)
      default:
        return prepareAgentLaunch(withExtra(buildAgentsMd(context, false, cwd)), bridge, extras)
    }
  }

  async abort(sessionId: string): Promise<void> {
    const rt = this.runtimes.get(sessionId)
    if (!rt || !rt.running) return
    rt.abortedTurn = true
    if (rt.piRpc?.alive) {
      // An open approval blocks the turn from ending.
      if (rt.pendingPermission) {
        rt.piRpc.respondPermission(rt.pendingPermission.requestId, 'cancel')
      }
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
    if (rt.historyId) {
      this.deps.historyStore?.markInactive(rt.historyId)
    }
    this.teardownProcesses(rt)
    rt.title = undefined
    rt.titleSettled = false
    rt.titleTries = 0
    rt.messages = []
    rt.running = false
    rt.activeAssistantId = undefined
    rt.ready = false
    rt.error = undefined
    rt.nativeSessionId = undefined
    rt.historyId = undefined
    rt.piSessionId = undefined
    rt.piSessionPath = undefined
    rt.pendingResumeBrief = undefined
    rt.resumedFromNative = false
    rt.contextInjected = false
    rt.recordedToolCalls.clear()
    rt.acpFallback = false
    this.deps.emitEvent(sessionId, { type: 'cleared' })
    this.emitState(rt)
  }

  close(sessionId: string): void {
    const rt = this.runtimes.get(sessionId)
    if (!rt) return
    if (rt.historyId) {
      this.deps.historyStore?.markInactive(rt.historyId)
    }
    this.teardownProcesses(rt)
    this.runtimes.delete(sessionId)
    this.cwds.delete(sessionId)
    this.selectedModels.delete(sessionId)
    this.selectedEfforts.delete(sessionId)
  }

  /** Chats of this kind with a live CLI process on this computer. */
  localRunningCount(kind: AgentKind): number {
    let n = 0
    for (const rt of this.runtimes.values()) {
      const live = rt.running || rt.piRpc || rt.acp || rt.activeTurnProc
      if (rt.kind === kind && rt.executionMode === 'local-bridge' && live) n++
    }
    return n
  }

  async closeAll(): Promise<void> {
    for (const id of [...this.runtimes.keys()]) {
      this.close(id)
    }
  }
}
