import { randomUUID } from 'crypto'
import type { AgentChatSlashCommand, AgentChatToolStatus, AgentKind } from '@shared/types'
import { UNDESCRIBED_COMMAND } from '@shared/chat-catalog'

export interface StreamJsonCatalogUpdate {
  model?: string
  commands?: AgentChatSlashCommand[]
}

export interface StreamJsonCallbacks {
  onSessionId?: (sessionId: string) => void
  onCatalogUpdate?: (update: StreamJsonCatalogUpdate) => void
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
  onError?: (message: string) => void
}

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function summarizeInput(input: unknown): string | undefined {
  const obj = asObj(input)
  if (!obj) return typeof input === 'string' ? input.slice(0, 140) : undefined
  for (const key of [
    'command',
    'cmd',
    'path',
    'file_path',
    'filePath',
    'pattern',
    'query',
    'url'
  ]) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) {
      return val.replace(/\s+/g, ' ').trim().slice(0, 140)
    }
  }
  return undefined
}

function stringifyVal(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined
  if (typeof val === 'string') return val
  if (Array.isArray(val)) {
    const texts = val
      .map((item) => {
        const o = asObj(item)
        if (o && typeof o.text === 'string') return o.text
        return typeof item === 'string' ? item : ''
      })
      .filter(Boolean)
    if (texts.length > 0) return texts.join('\n')
  }
  try {
    return JSON.stringify(val, null, 2)
  } catch {
    return String(val)
  }
}

/**
 * Stateful line-by-line JSONL stream parser supporting:
 * - Claude Code (`--output-format stream-json --verbose --include-partial-messages`)
 * - OpenAI Codex (`codex exec --json`)
 * - Cursor (`cursor-agent -p --output-format stream-json --stream-partial-output`)
 * - OpenCode (`opencode run --format json`)
 * - Grok (`grok -p <prompt> --output-format streaming-json`)
 * - Kimi (`kimi -p <prompt> --output-format stream-json`)
 * - Antigravity (`agy -p <prompt> --output-format stream-json`, or plain text fallback)
 * - Muse (`muse exec --json` envelope records, or plain text fallback)
 */
export class StreamJsonTurnParser {
  private sawDeltaText = false
  private sawDeltaThinking = false
  private sawJsonEvent = false
  private streamedText = ''
  private toolNames = new Map<string, string>()
  private codexItemText = new Map<string, string>()

  constructor(
    private kind: AgentKind,
    private cb: StreamJsonCallbacks
  ) {}

  private emitText(delta: string): void {
    if (!delta) return
    this.sawDeltaText = true
    this.streamedText += delta
    this.cb.onTextDelta(delta)
  }

  feedLine(raw: string): void {
    const trimmed = raw.trim()
    if (!trimmed) return

    if (!trimmed.startsWith('{')) {
      // Plain-text fallback when a CLI emits non-JSON output (e.g. `muse exec`,
      // `agy -p` older builds, or plain-text responses before any JSON frame).
      if (this.kind === 'muse' || this.kind === 'antigravity' || !this.sawJsonEvent) {
        this.emitText(`${raw}\n`)
      }
      return
    }

    let ev: Record<string, unknown>
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const obj = asObj(parsed)
      if (!obj) return
      ev = obj
    } catch {
      if (this.kind === 'muse' || this.kind === 'antigravity' || !this.sawJsonEvent) {
        this.emitText(`${raw}\n`)
      }
      return
    }

    this.sawJsonEvent = true

    // Capture session / thread identifiers across all CLIs
    const streamObj = asObj(ev.stream)
    const sid =
      asStr(ev.session_id) ||
      asStr(ev.sessionId) ||
      asStr(ev.sessionID) ||
      asStr(ev.thread_id) ||
      asStr(ev.chat_id) ||
      asStr(ev.chatId) ||
      asStr(streamObj?.id)
    if (sid) this.cb.onSessionId?.(sid)

    if (this.kind === 'codex') {
      this.handleCodexEvent(ev)
      return
    }

    if (this.kind === 'opencode') {
      this.handleOpencodeEvent(ev)
      return
    }

    if (this.kind === 'kimi') {
      this.handleKimiEvent(ev)
      return
    }

    if (this.kind === 'muse' && (ev.payload_type || ev.payload)) {
      this.handleMuseEnvelope(ev)
      return
    }

    this.handleClaudeLikeEvent(ev)
  }

  private handleMuseEnvelope(ev: Record<string, unknown>): void {
    const pType = (asStr(ev.payload_type) || asStr(ev.type) || '').toLowerCase()
    const payload = asObj(ev.payload) ?? ev

    if (pType === 'run.model.configured') {
      const model = asStr(payload.model)?.trim()
      if (model) this.cb.onCatalogUpdate?.({ model })
      return
    }

    if (
      pType === 'run.output.delta' ||
      pType === 'output.delta' ||
      pType === 'assistant.delta' ||
      pType === 'text.delta'
    ) {
      const t = asStr(payload.text) || asStr(payload.delta) || asStr(payload.content)
      if (t) this.emitText(t)
      return
    }

    if (
      pType === 'run.reasoning.delta' ||
      pType === 'reasoning.delta' ||
      pType === 'thinking.delta'
    ) {
      const t = asStr(payload.text) || asStr(payload.delta)
      if (t) {
        this.sawDeltaThinking = true
        this.cb.onThinkingDelta(t)
      }
      return
    }

    if (pType.startsWith('task.')) {
      const taskKind = asStr(payload.task_kind) || asStr(payload.kind) || ''
      if (taskKind.startsWith('tool.')) {
        const name = taskKind.slice('tool.'.length) || 'tool'
        const callId = asStr(payload.task_id) || asStr(ev.id) || `muse-${name}`
        this.toolNames.set(name, callId)
        this.cb.onToolUpsert({
          callId,
          name,
          summary: summarizeInput(payload.input ?? payload.args),
          args: stringifyVal(payload.input ?? payload.args),
          status: pType.includes('fail')
            ? 'error'
            : pType.includes('complet') || pType.includes('finish')
              ? 'completed'
              : 'running'
        })
      }
      return
    }

    if (pType === 'tool.result') {
      const facts = asObj(payload.correlation_facts)
      const name = asStr(facts?.tool_name) || asStr(payload.tool_name) || 'tool'
      const callId = this.toolNames.get(name) || asStr(payload.task_id) || randomUUID()
      const output = asStr(payload.text) || stringifyVal(payload.output ?? payload.result)
      this.cb.onToolUpsert({
        callId,
        name,
        output,
        status: payload.is_error === true || payload.ok === false ? 'error' : 'completed'
      })
      return
    }

    if (pType === 'run.failed' || pType === 'error') {
      this.cb.onError?.(asStr(payload.message) || asStr(payload.error) || 'Muse run failed')
      return
    }

    if (pType === 'run.completed' || pType === 'run.output') {
      const t = asStr(payload.text) || asStr(payload.output) || asStr(payload.response)
      if (t && !this.sawDeltaText) this.emitText(t)
    }
  }

  private handleClaudeLikeEvent(ev: Record<string, unknown>): void {
    const type = asStr(ev.type)

    // 0. System init metadata (Claude Code & Cursor emit model + slash_commands)
    if (type === 'system') {
      const subtype = asStr(ev.subtype)
      if (subtype === 'init') {
        const model = asStr(ev.model)?.trim() || undefined
        const rawCmds = Array.isArray(ev.slash_commands)
          ? ev.slash_commands
          : Array.isArray(ev.commands)
            ? ev.commands
            : undefined
        const commands: AgentChatSlashCommand[] | undefined = rawCmds
          ? rawCmds
              .map((item): AgentChatSlashCommand | null => {
                if (typeof item === 'string') {
                  const clean = item.trim().replace(/^\/+/, '')
                  return clean
                    ? { name: clean, description: UNDESCRIBED_COMMAND, source: 'agent' }
                    : null
                }
                const obj = asObj(item)
                const clean = asStr(obj?.name)?.trim().replace(/^\/+/, '')
                if (!clean) return null
                return {
                  name: clean,
                  description: asStr(obj?.description)?.trim() || UNDESCRIBED_COMMAND,
                  source: 'agent' as const
                }
              })
              .filter((x): x is AgentChatSlashCommand => x !== null)
          : undefined
        if (model || (commands && commands.length > 0)) {
          this.cb.onCatalogUpdate?.({ model, commands })
        }
      }
      return
    }

    // 1. Anthropic / Claude streaming deltas (`stream_event`)
    if (type === 'stream_event') {
      const inner = asObj(ev.event)
      const innerType = asStr(inner?.type)
      if (innerType === 'content_block_delta') {
        const delta = asObj(inner?.delta)
        const dType = asStr(delta?.type)
        if (dType === 'text_delta') {
          const t = asStr(delta?.text)
          if (t) this.emitText(t)
        } else if (dType === 'thinking_delta') {
          const t = asStr(delta?.thinking)
          if (t) {
            this.sawDeltaThinking = true
            this.cb.onThinkingDelta(t)
          }
        }
      } else if (innerType === 'content_block_start') {
        const block = asObj(inner?.content_block)
        if (asStr(block?.type) === 'tool_use') {
          const callId = asStr(block?.id) || randomUUID()
          const name = asStr(block?.name) || 'tool'
          this.toolNames.set(callId, name)
          this.cb.onToolUpsert({ callId, name, status: 'running' })
        }
      }
      return
    }

    // 2. Cursor / Grok / Antigravity incremental delta objects
    if (type === 'thinking' || type === 'thought') {
      const subtype = asStr(ev.subtype)
      const t = asStr(ev.text) || asStr(ev.delta) || asStr(ev.thinking)
      if ((subtype === 'delta' || !subtype) && t) {
        this.sawDeltaThinking = true
        this.cb.onThinkingDelta(t)
      }
      return
    }

    if (type === 'text' || type === 'delta' || type === 'content_delta' || type === 'message') {
      const t = asStr(ev.delta) || asStr(ev.text) || asStr(ev.content)
      if (t) this.emitText(t)
      return
    }

    // 3. Full assistant message (Claude / Cursor / Grok / Antigravity)
    if (type === 'assistant') {
      const msg = asObj(ev.message) ?? ev
      const content = msg.content
      // Cursor `--stream-partial-output` sends incremental deltas with `timestamp_ms`,
      // followed by a final consolidated snapshot omitting `timestamp_ms` (and often
      // matching the full streamed text). Skip only the consolidated duplicate.
      const isCursorConsolidated =
        this.kind === 'cursor' && this.sawDeltaText && ev.timestamp_ms === undefined
      if (typeof content === 'string' && content) {
        if (!isCursorConsolidated && (!this.sawDeltaText || this.kind === 'cursor')) {
          if (this.kind === 'cursor' && this.streamedText && content === this.streamedText) return
          this.emitText(content)
        }
      } else if (Array.isArray(content)) {
        for (const item of content) {
          const block = asObj(item)
          if (!block) continue
          const bType = asStr(block.type)
          if (bType === 'text' && typeof block.text === 'string' && block.text) {
            if (isCursorConsolidated) continue
            if (this.kind === 'cursor') {
              if (this.streamedText && block.text === this.streamedText) continue
              this.emitText(block.text)
            } else if (!this.sawDeltaText) {
              this.emitText(block.text)
            }
          } else if (bType === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
            if (!this.sawDeltaThinking) {
              this.sawDeltaThinking = true
              this.cb.onThinkingDelta(block.thinking)
            }
          } else if (bType === 'tool_use') {
            const callId = asStr(block.id) || randomUUID()
            const name = asStr(block.name) || 'tool'
            this.toolNames.set(callId, name)
            this.cb.onToolUpsert({
              callId,
              name,
              summary: summarizeInput(block.input),
              args: stringifyVal(block.input),
              status: 'running'
            })
          }
        }
      }
      return
    }

    // 4. Tool results (Claude `user` message carrying `tool_result` blocks)
    if (type === 'user') {
      const msg = asObj(ev.message) ?? ev
      if (Array.isArray(msg.content)) {
        for (const item of msg.content) {
          const block = asObj(item)
          if (block && asStr(block.type) === 'tool_result') {
            const callId = asStr(block.tool_use_id) || randomUUID()
            const name = this.toolNames.get(callId) || 'tool'
            this.cb.onToolUpsert({
              callId,
              name,
              output: stringifyVal(block.content),
              status: block.is_error === true ? 'error' : 'completed'
            })
          }
        }
      }
      return
    }

    // 5. Cursor / Grok top-level tool_call events
    if (type === 'tool_call') {
      const callId = asStr(ev.call_id) || asStr(ev.id) || randomUUID()
      const subtype = asStr(ev.subtype)
      const tc = asObj(ev.tool_call) ?? ev
      // Cursor nests tool calls by tool name key e.g. { readToolCall: { args, result } }
      let name = asStr(ev.name) || asStr(ev.tool) || this.toolNames.get(callId) || 'tool'
      let args: unknown = ev.args ?? ev.input
      let result: unknown = ev.result ?? ev.output
      if (!asStr(ev.name) && tc && tc !== ev) {
        const firstKey = Object.keys(tc)[0]
        if (firstKey) {
          name = firstKey.replace(/ToolCall$/, '')
          const inner = asObj(tc[firstKey])
          if (inner) {
            args = inner.args ?? args
            result = inner.result ?? result
          }
        }
      }
      this.toolNames.set(callId, name)
      this.cb.onToolUpsert({
        callId,
        name,
        summary: summarizeInput(args),
        args: stringifyVal(args),
        output: stringifyVal(result),
        status:
          subtype === 'completed'
            ? ev.is_error === true
              ? 'error'
              : 'completed'
            : subtype === 'error' || subtype === 'failed'
              ? 'error'
              : 'running'
      })
      return
    }

    // 6. Final result / error
    if (type === 'result') {
      if (ev.is_error === true) {
        this.cb.onError?.(asStr(ev.result) || asStr(ev.error) || 'Agent turn failed')
        return
      }
      const finalText = asStr(ev.result) || asStr(ev.response) || asStr(ev.text)
      if (finalText && !this.sawDeltaText) {
        this.emitText(finalText)
      }
      return
    }

    if (type === 'error') {
      const errObj = asObj(ev.error)
      this.cb.onError?.(
        asStr(ev.message) || asStr(errObj?.message) || asStr(ev.error) || 'Agent error'
      )
      return
    }

    // 7. Single-object JSON response envelope (e.g. `agy -p --output-format json`)
    if (!type) {
      const responseText = asStr(ev.response) || asStr(ev.output) || asStr(ev.result)
      if (responseText && !this.sawDeltaText) {
        this.emitText(responseText)
      }
    }
  }

  private handleCodexEvent(ev: Record<string, unknown>): void {
    const type = asStr(ev.type)
    if (type === 'error' || type === 'turn.failed') {
      const errObj = asObj(ev.error)
      this.cb.onError?.(asStr(ev.message) || asStr(errObj?.message) || 'Codex turn failed')
      return
    }

    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = asObj(ev.item)
      if (!item) return
      const itemType = asStr(item.type)
      const itemId = asStr(item.id) || randomUUID()
      const completed = type === 'item.completed'

      if (itemType === 'agent_message' || itemType === 'message') {
        const text = asStr(item.text) || stringifyVal(item.content) || ''
        if (text) {
          const prev = this.codexItemText.get(itemId) ?? ''
          const delta = text.startsWith(prev) ? text.slice(prev.length) : prev ? '' : text
          this.codexItemText.set(itemId, text)
          if (delta) {
            this.sawDeltaText = true
            this.cb.onTextDelta(delta)
          }
        }
        return
      }

      if (itemType === 'reasoning') {
        const text = asStr(item.text) || ''
        if (text) {
          const prev = this.codexItemText.get(`r:${itemId}`) ?? ''
          const delta = text.startsWith(prev) ? text.slice(prev.length) : prev ? '' : text
          this.codexItemText.set(`r:${itemId}`, text)
          if (delta) {
            this.sawDeltaThinking = true
            this.cb.onThinkingDelta(delta)
          }
        }
        return
      }

      if (itemType === 'command_execution') {
        const cmd = asStr(item.command) || 'shell'
        const status: AgentChatToolStatus = completed
          ? typeof item.exit_code === 'number' && item.exit_code !== 0
            ? 'error'
            : 'completed'
          : 'running'
        this.cb.onToolUpsert({
          callId: itemId,
          name: 'command',
          summary: cmd.slice(0, 140),
          args: cmd,
          output: asStr(item.aggregated_output),
          status
        })
        return
      }

      if (itemType === 'file_change') {
        const changes = Array.isArray(item.changes) ? item.changes : []
        const paths = changes
          .map((c) => asStr(asObj(c)?.path))
          .filter((p): p is string => Boolean(p))
        this.cb.onToolUpsert({
          callId: itemId,
          name: 'file_change',
          summary: paths.join(', ').slice(0, 140) || 'Edit files',
          output: stringifyVal(changes),
          status: completed ? 'completed' : 'running'
        })
        return
      }

      if (itemType === 'mcp_tool_call') {
        const name = asStr(item.tool) || asStr(item.server) || 'mcp_tool'
        this.cb.onToolUpsert({
          callId: itemId,
          name,
          summary: summarizeInput(item.arguments),
          args: stringifyVal(item.arguments),
          output: stringifyVal(item.result ?? item.error),
          status: completed ? (item.error ? 'error' : 'completed') : 'running'
        })
      }
    }
  }

  private handleOpencodeEvent(ev: Record<string, unknown>): void {
    const type = asStr(ev.type)
    const part = asObj(ev.part)

    if (type === 'text') {
      const text = asStr(part?.text) || asStr(ev.text)
      if (text) {
        this.sawDeltaText = true
        this.cb.onTextDelta(text)
      }
      return
    }

    if (type === 'reasoning') {
      const text = asStr(part?.text) || asStr(ev.text)
      if (text) {
        this.sawDeltaThinking = true
        this.cb.onThinkingDelta(text)
      }
      return
    }

    if (type === 'tool_use') {
      const callId = asStr(part?.callID) || asStr(part?.id) || randomUUID()
      const name = asStr(part?.tool) || 'tool'
      const state = asObj(part?.state)
      const st = asStr(state?.status)
      this.cb.onToolUpsert({
        callId,
        name,
        summary: summarizeInput(state?.input),
        args: stringifyVal(state?.input),
        output: stringifyVal(state?.output ?? state?.error),
        status: st === 'error' ? 'error' : st === 'completed' ? 'completed' : 'running'
      })
      return
    }

    if (type === 'error') {
      const errObj = asObj(ev.error)
      this.cb.onError?.(asStr(errObj?.message) || asStr(ev.message) || 'OpenCode error')
    }
  }

  private handleKimiEvent(ev: Record<string, unknown>): void {
    const role = asStr(ev.role)
    if (role === 'assistant') {
      const content = ev.content
      if (typeof content === 'string' && content) {
        this.sawDeltaText = true
        this.cb.onTextDelta(content)
      } else if (Array.isArray(content)) {
        for (const item of content) {
          const b = asObj(item)
          if (!b) continue
          const t = asStr(b.type)
          if (t === 'think' && typeof b.think === 'string') {
            this.cb.onThinkingDelta(b.think)
          } else if (t === 'text' && typeof b.text === 'string') {
            this.sawDeltaText = true
            this.cb.onTextDelta(b.text)
          }
        }
      }
      if (Array.isArray(ev.tool_calls)) {
        for (const tc of ev.tool_calls) {
          const obj = asObj(tc)
          const fn = asObj(obj?.function)
          const callId = asStr(obj?.id) || randomUUID()
          const name = asStr(fn?.name) || 'tool'
          this.toolNames.set(callId, name)
          this.cb.onToolUpsert({
            callId,
            name,
            args: asStr(fn?.arguments),
            status: 'running'
          })
        }
      }
      return
    }
    if (role === 'tool') {
      const callId = asStr(ev.tool_call_id) || randomUUID()
      const name = this.toolNames.get(callId) || 'tool'
      this.cb.onToolUpsert({
        callId,
        name,
        output: stringifyVal(ev.content),
        status: 'completed'
      })
      return
    }
    this.handleClaudeLikeEvent(ev)
  }
}
