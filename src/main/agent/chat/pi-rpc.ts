import { randomUUID } from 'crypto'
import type {
  AgentChatModelOption,
  AgentChatPermissionOption,
  AgentChatSlashCommand,
  AgentChatToolStatus
} from '@shared/types'
import { UNDESCRIBED_COMMAND } from '@shared/chat-catalog'
import { createLineSplitter, type ChatProcessHandle } from './transport'

export interface PiRpcCallbacks {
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
  onTurnEnd: (info: { error?: string; aborted?: boolean }) => void
  onPermissionRequest?: (req: {
    requestId: string
    title: string
    detail?: string
    options: AgentChatPermissionOption[]
  }) => void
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

function summarizeToolArgs(name: string, args: unknown): string | undefined {
  const obj = asObj(args)
  if (!obj) return typeof args === 'string' ? args.slice(0, 140) : undefined
  for (const key of [
    'command',
    'cmd',
    'path',
    'file_path',
    'filePath',
    'url',
    'pattern',
    'query'
  ]) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) {
      return val.replace(/\s+/g, ' ').trim().slice(0, 140)
    }
  }
  const keys = Object.keys(obj)
  if (keys.length === 0) return undefined
  try {
    return `${name}(${JSON.stringify(obj).slice(0, 120)})`
  } catch {
    return undefined
  }
}

function stringifyToolResult(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined
  if (typeof result === 'string') return result
  const obj = asObj(result)
  if (obj && Array.isArray(obj.content)) {
    const texts = obj.content
      .map((part) => {
        const p = asObj(part)
        return p && typeof p.text === 'string' ? p.text : ''
      })
      .filter(Boolean)
    if (texts.length > 0) return texts.join('\n')
  }
  try {
    return JSON.stringify(result, null, 2)
  } catch {
    return String(result)
  }
}

/**
 * Persistent JSONL RPC driver for `@earendil-works/pi-coding-agent` (`devterm`
 * bundled runtime and external `pi` CLI launched with `--mode rpc`).
 */
export class PiRpcClient {
  private proc: ChatProcessHandle | null = null
  private splitter: ReturnType<typeof createLineSplitter>
  private pending = new Map<
    string,
    { resolve: (data: unknown) => void; reject: (err: Error) => void }
  >()
  private uiRequests = new Map<string, { method: 'confirm' | 'select'; options?: string[] }>()
  private stderrBuf = ''
  private closed = false
  private activeTurn = false
  private sawDeltaInTurn = false
  private abortRequested = false
  private toolNames = new Map<string, string>()

  constructor(private cb: PiRpcCallbacks) {
    this.splitter = createLineSplitter((line) => this.handleLine(line))
  }

  attach(
    spawnFn: (callbacks: {
      onStdout: (chunk: string) => void
      onStderr: (chunk: string) => void
      onExit: (code: number) => void
    }) => Promise<ChatProcessHandle> | ChatProcessHandle
  ): Promise<void> {
    return Promise.resolve(
      spawnFn({
        onStdout: (chunk) => this.splitter.push(chunk),
        onStderr: (chunk) => {
          this.stderrBuf = (this.stderrBuf + chunk).slice(-8000)
        },
        onExit: (code) => {
          this.splitter.flush()
          this.closed = true
          this.proc = null
          for (const { reject } of this.pending.values()) {
            reject(new Error(`Pi RPC process exited (code ${code})`))
          }
          this.pending.clear()
          if (this.activeTurn) {
            this.activeTurn = false
            const errMsg = this.abortRequested
              ? undefined
              : this.stderrBuf.trim() || `Agent exited unexpectedly (code ${code})`
            this.cb.onTurnEnd({ error: errMsg, aborted: this.abortRequested })
          }
          this.cb.onExit(code, this.stderrBuf.trim())
        }
      })
    ).then((handle) => {
      this.proc = handle
    })
  }

  get alive(): boolean {
    return !this.closed && this.proc !== null
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc || this.closed) {
      throw new Error('Pi RPC process is not running')
    }
    this.proc.write(`${JSON.stringify(payload)}\n`)
  }

  request(command: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`Pi RPC "${String(command.type)}" timed out`))
        }
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (data) => {
          clearTimeout(timer)
          resolve(data)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })
      try {
        this.sendRaw({ ...command, id })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async prompt(
    message: string,
    images: ReadonlyArray<{ data: string; mimeType: string }> = []
  ): Promise<void> {
    this.activeTurn = true
    this.sawDeltaInTurn = false
    this.abortRequested = false
    try {
      await this.request(
        {
          type: 'prompt',
          message,
          ...(images.length > 0
            ? { images: images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })) }
            : {}),
          streamingBehavior: 'followUp'
        },
        // Images can take a while to reach a CLI on a slow SSH link.
        images.length > 0 ? 120_000 : undefined
      )
    } catch (err) {
      this.activeTurn = false
      throw err
    }
  }

  async abort(): Promise<void> {
    this.abortRequested = true
    if (!this.alive) return
    try {
      await this.request({ type: 'abort' }, 4000)
    } catch {
      /* best effort */
    }
  }

  async newSession(): Promise<void> {
    if (!this.alive) return
    await this.request({ type: 'new_session' }, 8000)
  }

  setCallbacks(cb: PiRpcCallbacks): void {
    this.cb = cb
  }

  async getState(): Promise<{ model?: string; provider?: string; thinkingLevel?: string }> {
    if (!this.alive) return {}
    const data = asObj(await this.request({ type: 'get_state' }, 5000))
    const modelObj = asObj(data?.model)
    const provider = asStr(modelObj?.provider)
    const modelId = asStr(modelObj?.id)
    const model = provider && modelId ? `${provider}/${modelId}` : modelId
    return {
      model,
      provider,
      thinkingLevel: asStr(data?.thinkingLevel)
    }
  }

  async getSessionStats(): Promise<Record<string, unknown> | null> {
    if (!this.alive) return null
    const data = asObj(await this.request({ type: 'get_session_stats' }, 5000))
    return data ?? null
  }

  async setSessionName(name: string): Promise<boolean> {
    if (!this.alive || !name.trim()) return false
    try {
      await this.request({ type: 'set_session_name', name: name.trim() }, 5000)
      return true
    } catch {
      return false
    }
  }

  async getAvailableModels(): Promise<AgentChatModelOption[]> {
    if (!this.alive) return []
    const data = asObj(await this.request({ type: 'get_available_models' }, 6000))
    const list = Array.isArray(data?.models) ? data.models : []
    const out: AgentChatModelOption[] = []
    for (const raw of list) {
      const m = asObj(raw)
      const modelId = asStr(m?.id)?.trim()
      if (!modelId) continue
      const provider = asStr(m?.provider)?.trim() || undefined
      const supportsReasoning = m?.reasoning === true || m?.thinking === true
      out.push({
        id: provider ? `${provider}/${modelId}` : modelId,
        label: asStr(m?.name)?.trim() || modelId,
        provider,
        group: provider,
        ...(supportsReasoning
          ? { reasoningLevels: ['off', 'minimal', 'low', 'medium', 'high'] }
          : {})
      })
    }
    return out
  }

  async getAvailableThinkingLevels(): Promise<string[]> {
    if (!this.alive) return []
    const data = asObj(await this.request({ type: 'get_available_thinking_levels' }, 5000))
    if (!Array.isArray(data?.levels)) return []
    return data.levels.filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
  }

  async getCommands(): Promise<AgentChatSlashCommand[]> {
    if (!this.alive) return []
    const data = asObj(await this.request({ type: 'get_commands' }, 5000))
    const list = Array.isArray(data?.commands) ? data.commands : []
    const out: AgentChatSlashCommand[] = []
    for (const raw of list) {
      const c = asObj(raw)
      const name = asStr(c?.name)?.trim().replace(/^\/+/, '')
      if (!name) continue
      const sourceRaw = asStr(c?.source)
      out.push({
        name,
        description:
          asStr(c?.description)?.trim() || (sourceRaw === 'skill' ? 'Skill' : UNDESCRIBED_COMMAND),
        source: sourceRaw === 'skill' ? 'skill' : 'agent'
      })
    }
    return out
  }

  async setModel(provider: string, modelId: string): Promise<boolean> {
    if (!this.alive || !provider.trim() || !modelId.trim()) return false
    try {
      await this.request(
        { type: 'set_model', provider: provider.trim(), modelId: modelId.trim() },
        5000
      )
      return true
    } catch {
      return false
    }
  }

  async setThinkingLevel(level: string): Promise<boolean> {
    if (!this.alive || !level.trim()) return false
    try {
      await this.request({ type: 'set_thinking_level', level: level.trim() }, 5000)
      return true
    } catch {
      return false
    }
  }

  async compact(customInstructions?: string): Promise<void> {
    if (!this.alive) throw new Error('Agent session is not running')
    await this.request(
      {
        type: 'compact',
        ...(customInstructions?.trim() ? { customInstructions: customInstructions.trim() } : {})
      },
      30_000
    )
  }

  respondPermission(requestId: string, optionId: string): void {
    const req = this.uiRequests.get(requestId)
    if (!req || !this.alive) return
    this.uiRequests.delete(requestId)
    if (req.method === 'confirm') {
      this.sendRaw({
        type: 'extension_ui_response',
        id: requestId,
        confirmed: optionId === 'allow'
      })
    } else if (optionId === 'cancel') {
      this.sendRaw({
        type: 'extension_ui_response',
        id: requestId,
        cancelled: true
      })
    } else {
      this.sendRaw({
        type: 'extension_ui_response',
        id: requestId,
        value: optionId
      })
    }
  }

  close(): void {
    this.closed = true
    this.proc?.close()
    this.proc = null
  }

  /** Exposed for unit testing of JSONL event decoding. */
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

    const type = asStr(msg.type)
    if (!type) return

    if (type === 'response') {
      const id = asStr(msg.id)
      const waiter = id ? this.pending.get(id) : undefined
      if (waiter) {
        this.pending.delete(id!)
        if (msg.success === true) {
          waiter.resolve(msg.data)
        } else {
          waiter.reject(new Error(asStr(msg.error) || `Pi command "${asStr(msg.command)}" failed`))
        }
      }
      return
    }

    if (type === 'message_update') {
      const ev = asObj(msg.assistantMessageEvent)
      const evType = asStr(ev?.type)
      if (evType === 'text_delta') {
        const delta = asStr(ev?.delta)
        if (delta) {
          this.sawDeltaInTurn = true
          this.cb.onTextDelta(delta)
        }
      } else if (evType === 'thinking_delta') {
        const delta = asStr(ev?.delta)
        if (delta) this.cb.onThinkingDelta(delta)
      }
      return
    }

    if (type === 'message_end') {
      const m = asObj(msg.message)
      if (m && asStr(m.role) === 'assistant') {
        const errMsg = asStr(m.errorMessage)
        if (errMsg && this.activeTurn) {
          this.activeTurn = false
          this.cb.onTurnEnd({ error: errMsg })
          return
        }
        // Fallback when provider sends a non-streamed full message without deltas
        if (!this.sawDeltaInTurn && Array.isArray(m.content)) {
          for (const block of m.content) {
            const b = asObj(block)
            if (b && asStr(b.type) === 'text' && typeof b.text === 'string' && b.text) {
              this.sawDeltaInTurn = true
              this.cb.onTextDelta(b.text)
            }
          }
        }
      }
      return
    }

    if (type === 'tool_execution_start') {
      const callId = asStr(msg.toolCallId) || randomUUID()
      const name = asStr(msg.toolName) || 'tool'
      this.toolNames.set(callId, name)
      this.cb.onToolUpsert({
        callId,
        name,
        summary: summarizeToolArgs(name, msg.args),
        args: msg.args !== undefined ? stringifyToolResult(msg.args) : undefined,
        status: 'running'
      })
      return
    }

    if (type === 'tool_execution_update') {
      const callId = asStr(msg.toolCallId)
      if (!callId) return
      const name = asStr(msg.toolName) || this.toolNames.get(callId) || 'tool'
      this.cb.onToolUpsert({
        callId,
        name,
        output: stringifyToolResult(msg.partialResult),
        status: 'running'
      })
      return
    }

    if (type === 'tool_execution_end') {
      const callId = asStr(msg.toolCallId)
      if (!callId) return
      const name = asStr(msg.toolName) || this.toolNames.get(callId) || 'tool'
      this.cb.onToolUpsert({
        callId,
        name,
        output: stringifyToolResult(msg.result),
        status: msg.isError === true ? 'error' : 'completed'
      })
      return
    }

    if (type === 'agent_end') {
      if (this.activeTurn) {
        this.activeTurn = false
        this.cb.onTurnEnd({ aborted: this.abortRequested })
      }
      return
    }

    if (type === 'extension_ui_request') {
      const reqId = asStr(msg.id)
      const method = asStr(msg.method)
      if (!reqId || !method) return
      if (method === 'confirm') {
        this.uiRequests.set(reqId, { method: 'confirm' })
        this.cb.onPermissionRequest?.({
          requestId: reqId,
          title: asStr(msg.title) || 'Confirm action',
          detail: asStr(msg.message),
          options: [
            { optionId: 'allow', label: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', label: 'Deny', kind: 'reject_once' }
          ]
        })
      } else if (method === 'select' && Array.isArray(msg.options)) {
        const opts = msg.options.filter((o): o is string => typeof o === 'string')
        this.uiRequests.set(reqId, { method: 'select', options: opts })
        this.cb.onPermissionRequest?.({
          requestId: reqId,
          title: asStr(msg.title) || 'Choose an option',
          options: [
            ...opts.map((o) => ({ optionId: o, label: o })),
            { optionId: 'cancel', label: 'Cancel', kind: 'reject_once' as const }
          ]
        })
      } else if (method === 'input' || method === 'editor') {
        // Auto-cancel unsupported interactive modal prompts in headless RPC mode.
        try {
          this.sendRaw({ type: 'extension_ui_response', id: reqId, cancelled: true })
        } catch {
          /* ignore */
        }
      }
    }
  }
}
