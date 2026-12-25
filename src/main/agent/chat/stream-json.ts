import { randomUUID } from 'crypto'
import type { AgentChatToolStatus, AgentKind } from '@shared/types'

export interface StreamJsonCallbacks {
  onSessionId?: (sessionId: string) => void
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
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function summarizeInput(input: unknown): string | undefined {
  const obj = asObj(input)
  if (!obj) return typeof input === 'string' ? input.slice(0, 140) : undefined
  for (const key of ['command', 'cmd', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url']) {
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
 * - Grok (`grok -p --output-format streaming-json`)
 * - Kimi (`kimi --print --output-format stream-json`)
 * - Muse (`muse exec`, JSONL or plain text fallback)
 */
export class StreamJsonTurnParser {
  private sawDeltaText = false
  private sawDeltaThinking = false
  private toolNames = new Map<string, string>()
  private codexItemText = new Map<string, string>()

  constructor(
    private kind: AgentKind,
    private cb: StreamJsonCallbacks
  ) {}

  feedLine(raw: string): void {
    const trimmed = raw.trim()
    if (!trimmed) return

    if (!trimmed.startsWith('{')) {
      // Plain-text fallback (e.g., muse exec or non-JSON CLI banners/replies)
      if (this.kind === 'muse') {
        this.sawDeltaText = true
        this.cb.onTextDelta(`${raw}\n`)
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
      if (this.kind === 'muse') {
        this.sawDeltaText = true
        this.cb.onTextDelta(`${raw}\n`)
      }
      return
    }

    // Capture session / thread identifiers across all CLIs
    const sid =
      asStr(ev.session_id) ||
      asStr(ev.sessionId) ||
      asStr(ev.sessionID) ||
      asStr(ev.thread_id) ||
      asStr(ev.chat_id) ||
      asStr(ev.chatId)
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

    this.handleClaudeLikeEvent(ev)
  }

  private handleClaudeLikeEvent(ev: Record<string, unknown>): void {
    const type = asStr(ev.type)

    // 1. Anthropic / Claude streaming deltas (`stream_event`)
    if (type === 'stream_event') {
      const inner = asObj(ev.event)
      const innerType = asStr(inner?.type)
      if (innerType === 'content_block_delta') {
        const delta = asObj(inner?.delta)
        const dType = asStr(delta?.type)
        if (dType === 'text_delta') {
          const t = asStr(delta?.text)
          if (t) {
            this.sawDeltaText = true
            this.cb.onTextDelta(t)
          }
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

    // 2. Cursor / Grok incremental delta objects
    if (type === 'thinking') {
      const subtype = asStr(ev.subtype)
      const t = asStr(ev.text) || asStr(ev.delta)
      if (subtype === 'delta' && t) {
        this.sawDeltaThinking = true
        this.cb.onThinkingDelta(t)
      }
      return
    }

    if (type === 'text' || type === 'delta' || type === 'content_delta') {
      const t = asStr(ev.delta) || asStr(ev.text) || asStr(ev.content)
      if (t) {
        this.sawDeltaText = true
        this.cb.onTextDelta(t)
      }
      return
    }

    // 3. Full assistant message (Claude / Cursor / Grok)
    if (type === 'assistant') {
      const msg = asObj(ev.message) ?? ev
      const content = msg.content
      if (typeof content === 'string' && content && !this.sawDeltaText) {
        this.sawDeltaText = true
        this.cb.onTextDelta(content)
      } else if (Array.isArray(content)) {
        for (const item of content) {
          const block = asObj(item)
          if (!block) continue
          const bType = asStr(block.type)
          if (bType === 'text' && typeof block.text === 'string' && block.text) {
            // Cursor `--stream-partial-output` emits incremental assistant text chunks
            // when no `stream_event` wrapper is used; Claude emits a final snapshot
            // after `stream_event` deltas.
            if (this.kind === 'cursor' || !this.sawDeltaText) {
              this.sawDeltaText = true
              this.cb.onTextDelta(block.text)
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
      const finalText = asStr(ev.result)
      if (finalText && !this.sawDeltaText) {
        this.sawDeltaText = true
        this.cb.onTextDelta(finalText)
      }
      return
    }

    if (type === 'error') {
      const errObj = asObj(ev.error)
      this.cb.onError?.(asStr(ev.message) || asStr(errObj?.message) || asStr(ev.error) || 'Agent error')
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
