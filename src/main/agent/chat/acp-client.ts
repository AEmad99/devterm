import { randomUUID } from 'crypto'
import type { AgentChatPermissionOption, AgentChatToolStatus } from '@shared/types'
import { createLineSplitter, type ChatProcessHandle } from './transport'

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
  onExit: (code: number, stderr: string) => void
}

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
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
  private toolNames = new Map<string, string>()

  constructor(private cb: AcpCallbacks) {
    this.splitter = createLineSplitter((line) => this.handleLine(line))
  }

  get alive(): boolean {
    return !this.closed && this.proc !== null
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
      mcpServers?: Array<{
        name: string
        type?: 'http'
        url: string
        headers?: Array<{ name: string; value: string }>
      }>
      model?: string
    }
  ): Promise<string> {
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

    await this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientInfo: { name: 'DevTerm', version: '1.8.0' },
        clientCapabilities: {}
      },
      12_000
    )

    const sessionRes = asObj(
      await this.request(
        'session/new',
        {
          cwd: opts.cwd,
          mcpServers: opts.mcpServers ?? []
        },
        15_000
      )
    )
    const sid = asStr(sessionRes?.sessionId)
    if (!sid) {
      throw new Error('ACP agent did not return a sessionId from session/new')
    }
    this.sessionId = sid

    if (opts.model?.trim()) {
      // Best-effort model selection when supported by the ACP agent.
      await this.request('session/set_model', { sessionId: sid, modelId: opts.model.trim() }, 4000).catch(
        () => undefined
      )
    }

    return sid
  }

  async prompt(text: string): Promise<{ stopReason?: string }> {
    if (!this.sessionId) throw new Error('ACP session not initialized')
    const res = asObj(
      await this.request(
        'session/prompt',
        {
          sessionId: this.sessionId,
          prompt: [{ type: 'text', text }]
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
        outcome: optionId
          ? { outcome: 'selected', optionId }
          : { outcome: 'cancelled' }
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

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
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
      const title =
        asStr(toolCall?.title) ||
        asStr(params.title) ||
        'Agent permission request'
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
      const title = asStr(update.title) || asStr(update.name)
      const name = title || this.toolNames.get(callId) || asStr(update.kind) || 'tool'
      if (title) this.toolNames.set(callId, title)
      const args =
        update.rawInput !== undefined
          ? typeof update.rawInput === 'string'
            ? update.rawInput
            : JSON.stringify(update.rawInput, null, 2)
          : undefined
      const output =
        extractToolContent(update.content) ??
        (update.rawOutput !== undefined
          ? typeof update.rawOutput === 'string'
            ? update.rawOutput
            : JSON.stringify(update.rawOutput, null, 2)
          : undefined)
      const summary =
        asStr(update.title) ||
        (asObj(update.rawInput)
          ? asStr(asObj(update.rawInput)?.command) ||
            asStr(asObj(update.rawInput)?.path) ||
            asStr(asObj(update.rawInput)?.file_path)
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
