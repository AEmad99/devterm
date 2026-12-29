import { randomUUID } from 'crypto'
import type {
  AgentChatModelOption,
  AgentChatPermissionOption,
  AgentChatSlashCommand,
  AgentChatToolStatus
} from '@shared/types'
import { UNDESCRIBED_COMMAND } from '@shared/chat-catalog'
import { describeToolInput, shortenToolPath } from './tool-summary'
import { createLineSplitter, type ChatProcessHandle } from './transport'

export interface AcpCatalogUpdate {
  model?: string
  availableModels?: AgentChatModelOption[]
  effort?: string
  availableEfforts?: string[]
  commands?: AgentChatSlashCommand[]
}

export interface AcpCallbacks {
  onTextDelta: (delta: string) => void
  onThinkingDelta: (delta: string) => void
  onToolUpsert: (tool: {
    callId: string
    name: string
    summary?: string
    args?: string
    output?: string
    status: AgentChatToolStatus
  }) => void
  onPermissionRequest: (req: {
    requestId: string
    title: string
    detail?: string
    options: AgentChatPermissionOption[]
  }) => void
  onCatalogUpdate?: (update: AcpCatalogUpdate) => void
  /** The agent named the conversation itself. */
  onTitle?: (title: string) => void
  onExit: (code: number, stderr: string) => void
}

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function extractTextBlock(block: unknown): string {
  if (typeof block === 'string') return block
  const obj = asObj(block)
  if (!obj) return ''
  if (typeof obj.text === 'string') return obj.text
  if (typeof obj.content === 'string') return obj.content
  const nested = asObj(obj.content)
  if (nested && typeof nested.text === 'string') return nested.text
  return ''
}

function extractToolContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => {
        const obj = asObj(item)
        if (!obj) return typeof item === 'string' ? item : ''
        if (obj.type === 'content' && obj.content) return extractTextBlock(obj.content)
        if (obj.type === 'diff') {
          const p = asStr(obj.path) || 'file'
          return `Diff ${p}:\n${asStr(obj.newText) ?? ''}`
        }
        return extractTextBlock(obj)
      })
      .filter(Boolean)
    return parts.length > 0 ? parts.join('\n') : undefined
  }
  const obj = asObj(content)
  if (!obj) return undefined
  const t = extractTextBlock(obj)
  if (t) return t
  try {
    return JSON.stringify(obj, null, 2)
  } catch {
    return undefined
  }
}

function mapAcpStatus(status: unknown): AgentChatToolStatus {
  const s = typeof status === 'string' ? status.toLowerCase() : ''
  if (s === 'completed' || s === 'done' || s === 'succeeded' || s === 'success') return 'completed'
  if (s === 'failed' || s === 'error' || s === 'cancelled' || s === 'canceled') return 'error'
  return 'running'
}

function mapPermissionKind(kind: unknown): AgentChatPermissionOption['kind'] {
  const k = typeof kind === 'string' ? kind.toLowerCase() : ''
  if (k === 'allow_once' || k === 'allow-once') return 'allow_once'
  if (k === 'allow_always' || k === 'allow-always') return 'allow_always'
  if (k === 'reject_once' || k === 'reject-once') return 'reject_once'
  if (k === 'reject_always' || k === 'reject-always') return 'reject_always'
  return undefined
}

/**
 * Normalize verbose ACP tool titles into crisp, deduplicated `(name, summary)` pairs.
 * Handles cases seen in Antigravity / other ACP servers:
 * - `"File /C:/Users/.../mcp/devterm/get_host_context.json"` → `{ name: "Read", summary: "…/mcp/devterm/get_host_context.json" }`
 * - `"MCP Tool get_host_context"` → `{ name: "get_host_context", summary: inputSummary }`
 * - `"MCP Tool"` (generic placeholder) → `{ name: "MCP Tool", summary: undefined }`
 */
export function formatAcpToolLabel(
  rawTitle: string | undefined,
  acpKind: string | undefined,
  rawInput: unknown,
  prev?: { name: string; summary?: string }
): { name: string; summary?: string } {
  const title = rawTitle?.replace(/\s+/g, ' ').trim()
  const input = describeToolInput(rawInput)
  // Status updates often leave the arguments out.
  const inputSummary = input.summary ?? prev?.summary

  const mcpMatch = title?.match(/^MCP\s+Tool(?:\s+(.+))?$/i)
  if (mcpMatch) {
    const toolName = mcpMatch[1]?.trim() || input.tool
    if (toolName) {
      const summary =
        inputSummary && inputSummary.toLowerCase() !== toolName.toLowerCase()
          ? inputSummary
          : undefined
      return { name: toolName, summary }
    }
    // Generic `"MCP Tool"` update with no tool name: keep richer prior name if known.
    if (prev?.name && prev.name.toLowerCase() !== 'mcp tool') {
      return {
        name: prev.name,
        summary: prev.summary ?? inputSummary
      }
    }
    return {
      name: 'MCP Tool',
      summary: inputSummary && inputSummary.toLowerCase() !== 'mcp tool' ? inputSummary : undefined
    }
  }

  const fileMatch = title?.match(/^(File|Read|Write|Edit|Delete|Open)\s+(.+)$/i)
  if (fileMatch) {
    const verbRaw = fileMatch[1].toLowerCase()
    const verb =
      verbRaw === 'file'
        ? acpKind === 'edit'
          ? 'Edit'
          : acpKind === 'delete'
            ? 'Delete'
            : 'Read'
        : fileMatch[1][0].toUpperCase() + fileMatch[1].slice(1).toLowerCase()
    const target = shortenToolPath(fileMatch[2])
    return { name: verb, summary: target }
  }

  // A title such as "Run command" or "Check pod status" says less than the command.
  if (title && input.command && !/^[\w.-]+$/.test(title)) {
    return { name: 'Run', summary: inputSummary }
  }

  const cmdMatch = title?.match(/^(Run|Exec|Execute|Command|Shell|Terminal|Bash)\s+(.+)$/i)
  if (cmdMatch) {
    const generic = /^command$/i.test(cmdMatch[2])
    return { name: 'Run', summary: generic ? inputSummary : cmdMatch[2].slice(0, 240) }
  }

  if (title) {
    const summary =
      inputSummary && inputSummary.toLowerCase() !== title.toLowerCase() ? inputSummary : undefined
    return { name: title, summary }
  }

  if (prev?.name) {
    const candidate = prev.summary ?? inputSummary
    const summary =
      candidate && candidate.toLowerCase() !== prev.name.toLowerCase() ? candidate : undefined
    return { name: prev.name, summary }
  }

  const fallbackName = acpKind?.trim() || 'tool'
  const summary =
    inputSummary && inputSummary.toLowerCase() !== fallbackName.toLowerCase()
      ? inputSummary
      : undefined
  return { name: fallbackName, summary }
}

function parseAcpCommands(raw: unknown): AgentChatSlashCommand[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: AgentChatSlashCommand[] = []
  for (const item of raw) {
    const obj = asObj(item)
    const name = asStr(obj?.name)?.trim().replace(/^\/+/, '')
    if (!name) continue
    const input = asObj(obj?.input)
    out.push({
      name,
      description: asStr(obj?.description)?.trim() || UNDESCRIBED_COMMAND,
      source: 'agent',
      argsHint: asStr(input?.hint)?.trim() || undefined
    })
  }
  return out
}

function parseAcpModels(modelsObj: unknown): {
  current?: string
  available?: AgentChatModelOption[]
} {
  const obj = asObj(modelsObj)
  if (!obj) return {}
  const current = asStr(obj.currentModelId)?.trim() || undefined
  const rawList = Array.isArray(obj.availableModels) ? obj.availableModels : []
  const available: AgentChatModelOption[] = []
  for (const item of rawList) {
    const m = asObj(item)
    const id = asStr(m?.modelId)?.trim() || asStr(m?.id)?.trim()
    if (!id) continue
    available.push({
      id,
      label: asStr(m?.name)?.trim() || id,
      group: asStr(m?.description)?.trim() || undefined
    })
  }
  return { current, available: available.length > 0 ? available : undefined }
}

function parseAcpConfigOptions(configOptions: unknown): {
  modelConfigId?: string
  model?: string
  availableModels?: AgentChatModelOption[]
  effortConfigId?: string
  effort?: string
  availableEfforts?: string[]
} {
  if (!Array.isArray(configOptions)) return {}
  let modelConfigId: string | undefined
  let model: string | undefined
  let availableModels: AgentChatModelOption[] | undefined
  let effortConfigId: string | undefined
  let effort: string | undefined
  let availableEfforts: string[] | undefined

  for (const raw of configOptions) {
    const opt = asObj(raw)
    if (!opt || opt.type !== 'select') continue
    const id = asStr(opt.id)?.trim()
    if (!id) continue
    const category = asStr(opt.category)?.toLowerCase() ?? ''
    const label = asStr(opt.name)?.toLowerCase() ?? ''
    const currentValue = asStr(opt.currentValue)?.trim() || undefined
    const rawChoices = Array.isArray(opt.options) ? opt.options : []
    const flatChoices: Array<{ value: string; name: string }> = []
    for (const c of rawChoices) {
      const co = asObj(c)
      if (!co) continue
      if (Array.isArray(co.options)) {
        for (const sub of co.options) {
          const so = asObj(sub)
          const v = asStr(so?.value)?.trim()
          if (v) flatChoices.push({ value: v, name: asStr(so?.name)?.trim() || v })
        }
      } else {
        const v = asStr(co.value)?.trim()
        if (v) flatChoices.push({ value: v, name: asStr(co.name)?.trim() || v })
      }
    }

    if (
      category === 'thought_level' ||
      /effort|reason|think/i.test(id) ||
      /effort|reasoning|thinking/i.test(label)
    ) {
      effortConfigId = id
      effort = currentValue
      if (flatChoices.length > 0) availableEfforts = flatChoices.map((c) => c.value)
    } else if (category === 'model' || id.toLowerCase() === 'model') {
      modelConfigId = id
      model = currentValue
      if (flatChoices.length > 0) {
        availableModels = flatChoices.map((c) => ({ id: c.value, label: c.name }))
      }
    }
  }

  return { modelConfigId, model, availableModels, effortConfigId, effort, availableEfforts }
}

/**
 * Standard Agent Client Protocol (ACP) JSON-RPC 2.0 client over stdio.
 * Drives ACP-capable agents (`agy acp`, `grok agent stdio`, `kimi acp`,
 * `muse acp`, `opencode acp`, `cursor-agent acp`) over either a local child
 * process or a remote non-PTY SSH `exec` channel.
 */
export class AcpClient {
  private proc: ChatProcessHandle | null = null
  private splitter: ReturnType<typeof createLineSplitter>
  private nextId = 1
  private pending = new Map<
    number | string,
    { resolve: (result: unknown) => void; reject: (err: Error) => void }
  >()
  private permissionWaiters = new Map<string, number | string>()
  private stderrBuf = ''
  private closed = false
  private sessionId: string | null = null
  private toolMeta = new Map<string, { name: string; summary?: string }>()
  private modelConfigId?: string
  private effortConfigId?: string
  private acceptsImages = false
  private canLoadSession = false
  private loadedExistingSession = false

  constructor(private cb: AcpCallbacks) {
    this.splitter = createLineSplitter((line) => this.handleLine(line))
  }

  get alive(): boolean {
    return !this.closed && this.proc !== null
  }

  /** Whether the agent takes image blocks in a prompt. */
  get supportsImages(): boolean {
    return this.acceptsImages
  }

  /** True when the current ACP session was restored via `session/load`. */
  get sessionWasLoaded(): boolean {
    return this.loadedExistingSession
  }

  get acpSessionId(): string | null {
    return this.sessionId
  }

  async start(
    spawnFn: (callbacks: {
      onStdout: (chunk: string) => void
      onStderr: (chunk: string) => void
      onExit: (code: number) => void
    }) => Promise<ChatProcessHandle> | ChatProcessHandle,
    opts: {
      cwd: string
      mcpServers?: Array<
        | {
            name: string
            type?: 'http'
            url: string
            headers?: Array<{ name: string; value: string }>
          }
        | { name: string; command: string; args: string[]; env: [] }
      >
      model?: string
      effort?: string
      /** Optional prior ACP session id to resume via `session/load` when advertised. */
      resumeSessionId?: string
    }
  ): Promise<string> {
    this.loadedExistingSession = false
    this.proc = await spawnFn({
      onStdout: (chunk) => this.splitter.push(chunk),
      onStderr: (chunk) => {
        this.stderrBuf = (this.stderrBuf + chunk).slice(-8000)
      },
      onExit: (code) => {
        this.splitter.flush()
        this.closed = true
        this.proc = null
        const detail = this.stderrBuf.trim()
        const err = new Error(detail || `ACP process exited (code ${code})`)
        for (const { reject } of this.pending.values()) reject(err)
        this.pending.clear()
        this.permissionWaiters.clear()
        this.cb.onExit(code, detail)
      }
    })

    const initRes = asObj(
      await this.request(
        'initialize',
        {
          protocolVersion: 1,
          clientInfo: { name: 'DevTerm', version: '1.16.0' },
          clientCapabilities: {}
        },
        12_000
      )
    )

    const caps = asObj(initRes?.agentCapabilities)
    this.acceptsImages = asObj(caps?.promptCapabilities)?.image === true
    this.canLoadSession = caps?.loadSession === true

    const authMethodIds: string[] = Array.isArray(initRes?.authMethods)
      ? initRes.authMethods.map((m) => asStr(asObj(m)?.id)?.trim() || '').filter(Boolean)
      : []

    // Some ACP servers (notably `cursor-agent acp` with `cursor_login`) require
    // `authenticate` before `session/new`. Run it proactively when advertised as
    // `cursor_login`, or reactively if `session/new` rejects with auth-required.
    const tryAuthenticate = async (): Promise<boolean> => {
      const preferred =
        authMethodIds.find((id) => /login|oauth|token|cursor/i.test(id)) ?? authMethodIds[0]
      if (!preferred) return false
      try {
        await this.request('authenticate', { methodId: preferred }, 10_000)
        return true
      } catch {
        return false
      }
    }

    if (authMethodIds.includes('cursor_login')) {
      await tryAuthenticate()
    }

    const openSession = async (): Promise<Record<string, unknown> | undefined> => {
      if (this.canLoadSession && opts.resumeSessionId?.trim()) {
        try {
          const loaded = asObj(
            await this.request(
              'session/load',
              {
                sessionId: opts.resumeSessionId.trim(),
                cwd: opts.cwd,
                mcpServers: opts.mcpServers ?? []
              },
              15_000
            )
          )
          this.loadedExistingSession = true
          return { ...(loaded ?? {}), sessionId: asStr(loaded?.sessionId) || opts.resumeSessionId.trim() }
        } catch {
          this.loadedExistingSession = false
        }
      }
      return asObj(
        await this.request(
          'session/new',
          {
            cwd: opts.cwd,
            mcpServers: opts.mcpServers ?? []
          },
          15_000
        )
      )
    }

    let sessionRes: Record<string, unknown> | undefined
    try {
      sessionRes = await openSession()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/auth|login|unauthoriz|credential/i.test(msg) && authMethodIds.length > 0) {
        const authed = await tryAuthenticate()
        if (authed) {
          sessionRes = await openSession()
        } else {
          throw err
        }
      } else {
        throw err
      }
    }

    const sid = asStr(sessionRes?.sessionId)
    if (!sid) {
      throw new Error('ACP agent did not return a sessionId from session/new')
    }
    this.sessionId = sid

    const parsedModels = parseAcpModels(sessionRes?.models)
    const parsedConfig = parseAcpConfigOptions(sessionRes?.configOptions)
    if (parsedConfig.modelConfigId) this.modelConfigId = parsedConfig.modelConfigId
    if (parsedConfig.effortConfigId) this.effortConfigId = parsedConfig.effortConfigId

    const catalogUpdate: AcpCatalogUpdate = {}
    const models = parsedModels.available ?? parsedConfig.availableModels
    if (models?.length) catalogUpdate.availableModels = models
    const currentModel = parsedModels.current ?? parsedConfig.model
    if (currentModel) catalogUpdate.model = currentModel
    if (parsedConfig.availableEfforts?.length) {
      catalogUpdate.availableEfforts = parsedConfig.availableEfforts
    }
    if (parsedConfig.effort) catalogUpdate.effort = parsedConfig.effort
    if (Object.keys(catalogUpdate).length > 0) {
      this.cb.onCatalogUpdate?.(catalogUpdate)
    }

    if (opts.model?.trim()) {
      await this.setModel(opts.model.trim())
    }
    if (opts.effort?.trim()) {
      await this.setEffort(opts.effort.trim())
    }

    return sid
  }

  async setModel(modelId: string): Promise<boolean> {
    if (!this.alive || !this.sessionId) return false
    const clean = modelId.trim()
    if (!clean) return false
    try {
      await this.request('session/set_model', { sessionId: this.sessionId, modelId: clean }, 4000)
      this.cb.onCatalogUpdate?.({ model: clean })
      return true
    } catch {
      if (!this.modelConfigId) return false
      try {
        await this.request(
          'session/set_config_option',
          { sessionId: this.sessionId, configId: this.modelConfigId, value: clean },
          4000
        )
        this.cb.onCatalogUpdate?.({ model: clean })
        return true
      } catch {
        return false
      }
    }
  }

  async setEffort(effort: string): Promise<boolean> {
    if (!this.alive || !this.sessionId || !this.effortConfigId) return false
    const clean = effort.trim()
    if (!clean) return false
    try {
      await this.request(
        'session/set_config_option',
        { sessionId: this.sessionId, configId: this.effortConfigId, value: clean },
        4000
      )
      this.cb.onCatalogUpdate?.({ effort: clean })
      return true
    } catch {
      return false
    }
  }

  async prompt(
    text: string,
    images: ReadonlyArray<{ data: string; mimeType: string }> = []
  ): Promise<{ stopReason?: string }> {
    if (!this.sessionId) throw new Error('ACP session not initialized')
    const res = asObj(
      await this.request(
        'session/prompt',
        {
          sessionId: this.sessionId,
          prompt: [
            { type: 'text', text },
            ...images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))
          ]
        },
        // Turns can run for several minutes during builds/tests.
        30 * 60 * 1000
      )
    )
    return { stopReason: asStr(res?.stopReason) }
  }

  cancel(): void {
    if (!this.alive || !this.sessionId) return
    try {
      // The agent waits on open approvals, so close them or it never stops.
      for (const requestId of [...this.permissionWaiters.keys()]) {
        this.respondPermission(requestId, null)
      }
      this.sendRaw({
        jsonrpc: '2.0',
        method: 'session/cancel',
        params: { sessionId: this.sessionId }
      })
    } catch {
      /* ignore */
    }
  }

  respondPermission(requestId: string, optionId: string | null): void {
    const rpcId = this.permissionWaiters.get(requestId)
    if (rpcId === undefined || !this.alive) return
    this.permissionWaiters.delete(requestId)
    this.sendRaw({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' }
      }
    })
  }

  close(): void {
    this.closed = true
    this.proc?.close()
    this.proc = null
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc || this.closed) {
      throw new Error('ACP process is not running')
    }
    this.proc.write(`${JSON.stringify(payload)}\n`)
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`ACP "${method}" timed out after ${timeoutMs}ms`))
        }
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer)
          resolve(res)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /** Exposed for unit testing of JSON-RPC message handling. */
  handleLine(raw: string): void {
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{')) return
    let msg: Record<string, unknown>
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const obj = asObj(parsed)
      if (!obj) return
      msg = obj
    } catch {
      return
    }

    const method = asStr(msg.method)
    const hasId = msg.id !== undefined && msg.id !== null

    // Response to one of our outgoing requests
    if (!method && hasId) {
      const id = msg.id as number | string
      const waiter = this.pending.get(id)
      if (!waiter) return
      this.pending.delete(id)
      if (msg.error) {
        const errObj = asObj(msg.error)
        const errMsg = asStr(errObj?.message) || JSON.stringify(msg.error)
        waiter.reject(new Error(errMsg))
      } else {
        waiter.resolve(msg.result)
      }
      return
    }

    // Incoming notification or agent->client request
    if (method === 'session/update') {
      const params = asObj(msg.params)
      const update = asObj(params?.update) ?? params
      if (!update) return
      this.handleSessionUpdate(update)
      return
    }

    if (method === 'session/request_permission' && hasId) {
      const rpcId = msg.id as number | string
      const params = asObj(msg.params) ?? {}
      const toolCall = asObj(params.toolCall)
      const title = asStr(toolCall?.title) || asStr(params.title) || 'Agent permission request'
      const rawInput = toolCall?.rawInput
      const detail =
        rawInput !== undefined
          ? typeof rawInput === 'string'
            ? rawInput
            : JSON.stringify(rawInput, null, 2)
          : asStr(params.description)
      const rawOptions = Array.isArray(params.options) ? params.options : []
      const options: AgentChatPermissionOption[] = rawOptions
        .map((o) => {
          const obj = asObj(o)
          const optionId = asStr(obj?.optionId) || asStr(obj?.id)
          if (!optionId) return null
          return {
            optionId,
            label: asStr(obj?.name) || asStr(obj?.label) || optionId,
            kind: mapPermissionKind(obj?.kind)
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)

      if (options.length === 0) {
        options.push(
          { optionId: 'allow_once', label: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', label: 'Reject', kind: 'reject_once' }
        )
      }

      const requestId = randomUUID()
      this.permissionWaiters.set(requestId, rpcId)
      this.cb.onPermissionRequest({ requestId, title, detail, options })
      return
    }

    // Reply cleanly to any unknown agent->client request so the agent never stalls.
    if (method && hasId) {
      try {
        this.sendRaw({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Method not supported by DevTerm: ${method}` }
        })
      } catch {
        /* ignore */
      }
    }
  }

  private handleSessionUpdate(update: Record<string, unknown>): void {
    const kind = asStr(update.sessionUpdate) || asStr(update.type)
    if (!kind) return

    if (kind === 'available_commands_update') {
      const commands = parseAcpCommands(update.availableCommands)
      if (commands) this.cb.onCatalogUpdate?.({ commands })
      return
    }

    if (kind === 'session_info_update') {
      const title = asStr(update.title)?.trim()
      if (title) this.cb.onTitle?.(title)
      return
    }

    if (kind === 'available_models_update' || kind === 'models_update') {
      const parsed = parseAcpModels(update.models ?? update)
      const catalogUpdate: AcpCatalogUpdate = {}
      if (parsed.available?.length) catalogUpdate.availableModels = parsed.available
      if (parsed.current) catalogUpdate.model = parsed.current
      if (Object.keys(catalogUpdate).length > 0) {
        this.cb.onCatalogUpdate?.(catalogUpdate)
      }
      return
    }

    if (kind === 'config_option_update' || kind === 'config_options_update') {
      const parsed = parseAcpConfigOptions(update.configOptions)
      if (parsed.modelConfigId) this.modelConfigId = parsed.modelConfigId
      if (parsed.effortConfigId) this.effortConfigId = parsed.effortConfigId
      const catalogUpdate: AcpCatalogUpdate = {}
      if (parsed.availableModels?.length) catalogUpdate.availableModels = parsed.availableModels
      if (parsed.model) catalogUpdate.model = parsed.model
      if (parsed.availableEfforts?.length) catalogUpdate.availableEfforts = parsed.availableEfforts
      if (parsed.effort) catalogUpdate.effort = parsed.effort
      if (Object.keys(catalogUpdate).length > 0) {
        this.cb.onCatalogUpdate?.(catalogUpdate)
      }
      return
    }

    if (kind === 'agent_message_chunk' || kind === 'agent_message') {
      const text = extractTextBlock(update.content ?? update.delta ?? update.text)
      if (text) this.cb.onTextDelta(text)
      return
    }

    if (kind === 'agent_thought_chunk' || kind === 'agent_thought') {
      const text = extractTextBlock(update.content ?? update.delta ?? update.text)
      if (text) this.cb.onThinkingDelta(text)
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const callId = asStr(update.toolCallId) || asStr(update.id) || randomUUID()
      const rawTitle = asStr(update.title) || asStr(update.name)
      const acpKind = asStr(update.kind)
      const prev = this.toolMeta.get(callId)
      const { name, summary } = formatAcpToolLabel(rawTitle, acpKind, update.rawInput, prev)
      this.toolMeta.set(callId, { name, summary })

      const { args } = describeToolInput(update.rawInput)
      const output =
        extractToolContent(update.content) ??
        (update.rawOutput !== undefined
          ? typeof update.rawOutput === 'string'
            ? update.rawOutput
            : JSON.stringify(update.rawOutput, null, 2)
          : undefined)
      this.cb.onToolUpsert({
        callId,
        name,
        summary,
        args,
        output,
        status: mapAcpStatus(update.status)
      })
    }
  }
}
