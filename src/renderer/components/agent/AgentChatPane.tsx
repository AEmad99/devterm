import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Folder,
  History,
  Loader2,
  Paperclip,
  RefreshCw,
  ShieldAlert,
  Slash,
  Sparkles,
  Square,
  SquarePen,
  Terminal as TerminalIcon,
  X
} from 'lucide-react'
import type {
  AgentChatCatalog,
  AgentChatEvent,
  AgentChatMention,
  AgentChatMessage,
  AgentChatModelOption,
  AgentChatPart,
  AgentChatPermissionRequest,
  AgentChatSlashCommand,
  AgentChatState,
  AgentEffort,
  AgentExecutionMode,
  AgentKind,
  AgentSurfaceMode,
  WorkspaceFileEntry
} from '@shared/types'
import { useSessions } from '../../store/sessions'
import { useSettings } from '../../store/settings'
import { toast } from '../../store/toasts'
import { AGENT_KIND_MENU, agentKindLabel } from '../../lib/agent-ui'
import { agentKindIcon } from '../../lib/agent-icons'
import { openAgentHistory } from '../../lib/agent-history-ui'
import { renderMarkdownToSafeHtmlCached } from '../../lib/markdown-preview'
import {
  extractInlineMentions,
  findActiveAtTrigger,
  insertMentionAtTrigger,
  subscribeChatMentions,
  type ActiveAtTrigger
} from '../../lib/chat-mentions'
import {
  filterSlashCommands,
  findActiveSlashTrigger,
  insertSlashCommand,
  parseSubmittedSlashCommand,
  type ActiveSlashTrigger
} from '../../lib/chat-commands'
import { ChatModelPicker } from './ChatModelPicker'

type ToolPart = Extract<AgentChatPart, { type: 'tool' }>

function closeOpenThinkingParts(parts: AgentChatPart[]): AgentChatPart[] {
  let changed = false
  const next = parts.map((p) => {
    if (p.type === 'thinking' && !p.done) {
      changed = true
      return { ...p, done: true }
    }
    return p
  })
  return changed ? next : parts
}

function applyChatEvent(prev: AgentChatState | null, ev: AgentChatEvent): AgentChatState | null {
  if (ev.type === 'state') return ev.state
  if (!prev) return prev

  if (ev.type === 'cleared') {
    return {
      ...prev,
      messages: [],
      running: false,
      pendingPermission: undefined,
      error: undefined
    }
  }

  if (ev.type === 'message') {
    const exists = prev.messages.some((m) => m.id === ev.message.id)
    const messages = exists
      ? prev.messages.map((m) => (m.id === ev.message.id ? ev.message : m))
      : [...prev.messages, ev.message]
    return { ...prev, messages }
  }

  if (ev.type === 'text_delta') {
    return {
      ...prev,
      messages: prev.messages.map((m) => {
        if (m.id !== ev.messageId) return m
        const parts = [...closeOpenThinkingParts(m.parts)]
        const last = parts[parts.length - 1]
        if (last && last.type === 'text') {
          parts[parts.length - 1] = { type: 'text', text: last.text + ev.delta }
        } else {
          parts.push({ type: 'text', text: ev.delta })
        }
        return { ...m, parts }
      })
    }
  }

  if (ev.type === 'thinking_delta') {
    return {
      ...prev,
      messages: prev.messages.map((m) => {
        if (m.id !== ev.messageId) return m
        const parts = [...m.parts]
        const last = parts[parts.length - 1]
        if (last && last.type === 'thinking' && !last.done) {
          parts[parts.length - 1] = { type: 'thinking', text: last.text + ev.delta, done: false }
        } else {
          parts.push({ type: 'thinking', text: ev.delta, done: false })
        }
        return { ...m, parts }
      })
    }
  }

  if (ev.type === 'tool_upsert') {
    return {
      ...prev,
      messages: prev.messages.map((m) => {
        if (m.id !== ev.messageId) return m
        const parts = [...closeOpenThinkingParts(m.parts)]
        const idx = parts.findIndex((p) => p.type === 'tool' && p.callId === ev.callId)
        if (idx >= 0) {
          const cur = parts[idx] as ToolPart
          parts[idx] = {
            ...cur,
            name: ev.name || cur.name,
            summary: ev.summary !== undefined ? ev.summary : cur.summary,
            args: ev.args !== undefined ? ev.args : cur.args,
            output: ev.output !== undefined ? ev.output : cur.output,
            status: ev.status
          }
        } else {
          parts.push({
            type: 'tool',
            callId: ev.callId,
            name: ev.name,
            summary: ev.summary,
            args: ev.args,
            output: ev.output,
            status: ev.status
          })
        }
        return { ...m, parts }
      })
    }
  }

  if (ev.type === 'message_done') {
    return {
      ...prev,
      running: false,
      pendingPermission: undefined,
      error: ev.error ?? prev.error,
      messages: prev.messages.map((m) => {
        if (m.id !== ev.messageId) return m
        const parts: AgentChatPart[] = m.parts.map((p) => {
          if (p.type === 'thinking') return { ...p, done: true }
          if (p.type === 'tool' && p.status === 'running') {
            return { ...p, status: ev.status === 'done' ? 'completed' : 'error' }
          }
          return p
        })
        if (ev.error && !parts.some((p) => p.type === 'error' && p.message === ev.error)) {
          parts.push({ type: 'error', message: ev.error, recoverable: true })
        }
        return { ...m, parts, status: ev.status, completedAt: Date.now() }
      })
    }
  }

  if (ev.type === 'permission_request') {
    return { ...prev, pendingPermission: ev.request }
  }

  if (ev.type === 'permission_resolved') {
    if (prev.pendingPermission?.requestId === ev.requestId) {
      return { ...prev, pendingPermission: undefined }
    }
    return prev
  }

  return prev
}

function applyChatEventBatch(
  prev: AgentChatState | null,
  events: AgentChatEvent[]
): AgentChatState | null {
  let state = prev
  for (let i = 0; i < events.length; i++) {
    state = applyChatEvent(state, events[i])
  }
  return state
}

function formatShortCwd(cwd: string | undefined): string {
  if (!cwd) return 'workspace'
  const norm = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  const parts = norm.split('/').filter(Boolean)
  if (parts.length <= 2) return norm || '/'
  return `…/${parts.slice(-2).join('/')}`
}

function protocolBadge(protocol?: string): string {
  if (protocol === 'pi-rpc') return 'RPC'
  if (protocol === 'acp') return 'ACP'
  if (protocol === 'stream-json') return 'JSON'
  return ''
}

function toStandardEffort(level: string | undefined): AgentEffort | undefined {
  if (!level) return undefined
  const v = level.toLowerCase()
  if (v === 'low' || v === 'medium' || v === 'high' || v === 'max') return v
  if (v === 'xhigh') return 'max'
  if (v === 'minimal') return 'low'
  return undefined
}

/** Deduplicate summary text defensively in case older/cached events carry repeated labels. */
function distinctToolSummary(name: string, summary?: string): string | undefined {
  if (!summary) return undefined
  const n = name.replace(/\s+/g, ' ').trim().toLowerCase()
  const s = summary.replace(/\s+/g, ' ').trim()
  if (!s || s.toLowerCase() === n) return undefined
  return s
}

/** Group consecutive tool parts into compact T3 Code WorkLog blocks. */
type GroupedPart =
  | { kind: 'part'; part: AgentChatPart; index: number }
  | { kind: 'tool-group'; tools: ToolPart[]; startIndex: number }

function groupMessageParts(parts: AgentChatPart[]): GroupedPart[] {
  const out: GroupedPart[] = []
  let i = 0
  while (i < parts.length) {
    const p = parts[i]
    if (p.type === 'tool') {
      const tools: ToolPart[] = []
      const startIndex = i
      while (i < parts.length && parts[i].type === 'tool') {
        tools.push(parts[i] as ToolPart)
        i++
      }
      out.push({ kind: 'tool-group', tools, startIndex })
    } else {
      out.push({ kind: 'part', part: p, index: i })
      i++
    }
  }
  return out
}

/**
 * Split a long streaming markdown buffer at the last safe paragraph boundary
 * outside any fenced code block so `marked` + `DOMPurify` only re-parses the
 * trailing paragraph during token streaming instead of O(N^2) re-parsing the
 * entire growing response on every frame.
 */
function splitStreamingMarkdown(source: string): [string, string] {
  if (source.length < 400) return ['', source]
  let inFence: string | null = null
  let lastSafeSplit = -1
  let pos = 0
  const len = source.length
  while (pos < len) {
    const nl = source.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    const line = source.slice(pos, lineEnd)
    const trimmed = line.trimStart()
    if (!inFence) {
      if (trimmed.startsWith('```')) inFence = '```'
      else if (trimmed.startsWith('~~~')) inFence = '~~~'
      else if (trimmed.length === 0 && pos > 0) {
        lastSafeSplit = nl === -1 ? len : nl + 1
      }
    } else if (trimmed.startsWith(inFence)) {
      inFence = null
    }
    if (nl === -1) break
    pos = nl + 1
  }
  if (lastSafeSplit <= 0 || lastSafeSplit >= len) return ['', source]
  return [source.slice(0, lastSafeSplit), source.slice(lastSafeSplit)]
}

function attachCodeCopyButtons(root: HTMLElement | null): void {
  if (!root) return
  const pres = root.querySelectorAll('pre')
  for (let i = 0; i < pres.length; i++) {
    const pre = pres[i]
    if (pre.querySelector('.agent-chat-code-copy')) continue
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'agent-chat-code-copy'
    btn.textContent = 'Copy'
    btn.title = 'Copy code block'
    pre.appendChild(btn)
  }
}

const MarkdownBlock = memo(function MarkdownBlock({
  text,
  streaming = false
}: {
  text: string
  streaming?: boolean
}) {
  const [stablePart, liveTail] = useMemo(
    () => (streaming ? splitStreamingMarkdown(text) : [text, '']),
    [text, streaming]
  )
  const stableHtml = useMemo(
    () => (stablePart ? renderMarkdownToSafeHtmlCached(stablePart) : ''),
    [stablePart]
  )
  const tailHtml = useMemo(
    () => (liveTail ? renderMarkdownToSafeHtmlCached(liveTail) : ''),
    [liveTail]
  )
  const stableRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    attachCodeCopyButtons(stableRef.current)
  }, [stableHtml])

  const handleContainerClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    const btn = target?.closest<HTMLButtonElement>('.agent-chat-code-copy')
    if (!btn) return
    const pre = btn.closest('pre')
    const code = pre?.querySelector('code')?.textContent ?? pre?.textContent ?? ''
    if (!code) return
    void navigator.clipboard?.writeText(code)
    btn.textContent = 'Copied'
    btn.classList.add('is-copied')
    window.setTimeout(() => {
      btn.textContent = 'Copy'
      btn.classList.remove('is-copied')
    }, 1400)
  }, [])

  const onCopy = () => {
    void navigator.clipboard?.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="agent-chat-md-wrap" onClick={handleContainerClick}>
      {stableHtml && (
        <div
          ref={stableRef}
          className="agent-chat-md"
          dangerouslySetInnerHTML={{ __html: stableHtml }}
        />
      )}
      {tailHtml && (
        <div className="agent-chat-md" dangerouslySetInnerHTML={{ __html: tailHtml }} />
      )}
      {text.length > 32 && (
        <button
          type="button"
          className="agent-chat-copy-btn"
          title="Copy reply"
          onClick={onCopy}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      )}
    </div>
  )
})

const ThinkingBlock = memo(function ThinkingBlock({
  text,
  done
}: {
  text: string
  done?: boolean
}) {
  const [open, setOpen] = useState(!done)
  const userToggledRef = useRef(false)

  // Automatically collapse once thinking completes (text/tools started or turn ended)
  // unless the user manually expanded/collapsed it.
  useEffect(() => {
    if (done && !userToggledRef.current) {
      setOpen(false)
    }
  }, [done])

  const toggle = () => {
    userToggledRef.current = true
    setOpen((v) => !v)
  }

  return (
    <div className={`agent-chat-thinking${done ? '' : ' is-live'}${open ? ' is-open' : ''}`}>
      <button type="button" className="agent-chat-thinking-head" onClick={toggle}>
        <span className="agent-chat-thinking-icon">
          {!done ? (
            <Loader2 size={11} className="agent-chat-spin" />
          ) : open ? (
            <ChevronDown size={12} />
          ) : (
            <ChevronRight size={12} />
          )}
        </span>
        <span className="agent-chat-thinking-label">
          {done ? 'Thought process' : 'Thinking…'}
        </span>
      </button>
      {open && <div className="agent-chat-thinking-body">{text}</div>}
    </div>
  )
})

const WorkLogRow = memo(function WorkLogRow({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false)
  const hasDetail = Boolean(part.args || part.output)
  const summary = distinctToolSummary(part.name, part.summary)

  return (
    <div className={`agent-chat-wl-row agent-chat-wl-row--${part.status}`}>
      <button
        type="button"
        className="agent-chat-wl-btn"
        disabled={!hasDetail}
        onClick={() => hasDetail && setOpen((v) => !v)}
      >
        <span className="agent-chat-wl-status">
          {part.status === 'running' ? (
            <Loader2 size={12} className="agent-chat-spin" />
          ) : part.status === 'error' ? (
            <X size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <span className="agent-chat-wl-name">{part.name}</span>
        {summary && (
          <span className="agent-chat-wl-summary" title={summary}>
            {summary}
          </span>
        )}
        {hasDetail && (
          <span className="agent-chat-wl-chev">
            {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </span>
        )}
      </button>
      {open && hasDetail && (
        <div className="agent-chat-wl-detail">
          {part.args && (
            <div className="agent-chat-wl-sec">
              <div className="agent-chat-wl-sec-label">Arguments</div>
              <pre>{part.args.slice(0, 6000)}</pre>
            </div>
          )}
          {part.output && (
            <div className="agent-chat-wl-sec">
              <div className="agent-chat-wl-sec-label">Output</div>
              <pre>{part.output.slice(0, 12000)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

const WorkLogGroup = memo(function WorkLogGroup({ tools }: { tools: ToolPart[] }) {
  const anyRunning = tools.some((t) => t.status === 'running')
  const errorCount = tools.filter((t) => t.status === 'error').length
  const collapsible = tools.length >= 5 && !anyRunning
  const [expanded, setExpanded] = useState(!collapsible)

  useEffect(() => {
    if (anyRunning) setExpanded(true)
  }, [anyRunning])

  if (!collapsible) {
    return (
      <div className="agent-chat-worklog">
        {tools.map((t) => (
          <WorkLogRow key={t.callId} part={t} />
        ))}
      </div>
    )
  }

  return (
    <div className="agent-chat-worklog is-grouped">
      <button
        type="button"
        className="agent-chat-wl-group-head"
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>
          {tools.length} tool calls
          {errorCount > 0 ? ` · ${errorCount} failed` : ''}
        </span>
      </button>
      {expanded && (
        <div className="agent-chat-wl-group-body">
          {tools.map((t) => (
            <WorkLogRow key={t.callId} part={t} />
          ))}
        </div>
      )}
    </div>
  )
})

const ChatMessageItem = memo(function ChatMessageItem({
  msg,
  fallbackKind,
  isLocal,
  execMode,
  onSwitchLocalBridge,
  onSwitchCli
}: {
  msg: AgentChatMessage
  fallbackKind: AgentKind
  isLocal: boolean
  execMode: AgentExecutionMode
  onSwitchLocalBridge: () => void
  onSwitchCli: () => void
}) {
  if (msg.role === 'system') {
    return (
      <div className="agent-chat-notice">
        {msg.parts.map((part, idx) =>
          part.type === 'text' ? <MarkdownBlock key={idx} text={part.text} /> : null
        )}
      </div>
    )
  }

  if (msg.role === 'user') {
    return (
      <div className="agent-chat-user-row">
        <div className="agent-chat-user-bubble">
          {msg.mentions && msg.mentions.length > 0 && (
            <div className="agent-chat-msg-mentions">
              {msg.mentions.map((m) => (
                <button
                  key={m.path}
                  type="button"
                  className="agent-chat-chip is-static"
                  title={`Copy path: ${m.path}`}
                  onClick={() => {
                    void navigator.clipboard?.writeText(m.path)
                    toast(`Copied ${m.path}`)
                  }}
                >
                  {m.isDir ? <Folder size={10} /> : <FileCode2 size={10} />}
                  <span>@{m.path}</span>
                </button>
              ))}
            </div>
          )}
          {msg.parts.map((part, idx) =>
            part.type === 'text' ? (
              <div key={idx} className="agent-chat-user-text">
                {part.text}
              </div>
            ) : null
          )}
        </div>
      </div>
    )
  }

  const grouped = groupMessageParts(msg.parts)
  const msgKind = msg.kind ?? fallbackKind
  const mIcon = agentKindIcon(msgKind)
  const isStreaming = msg.status === 'streaming'

  return (
    <div className="agent-chat-assistant-row">
      <div className="agent-chat-assistant-head">
        {mIcon && <img className="agent-chat-assistant-icon" src={mIcon} alt="" />}
        <span className="agent-chat-assistant-author">{agentKindLabel(msgKind)}</span>
        {msg.model && <span className="agent-chat-assistant-model">{msg.model}</span>}
        {isStreaming && (
          <span className="agent-chat-msg-live">
            <Loader2 size={11} className="agent-chat-spin" />
          </span>
        )}
        {msg.status === 'aborted' && <span className="agent-chat-msg-tag">stopped</span>}
      </div>

      <div className="agent-chat-msg-parts">
        {msg.parts.length === 0 && isStreaming && (
          <div className="agent-chat-waiting">
            <Loader2 size={12} className="agent-chat-spin" />
            <span>Thinking…</span>
          </div>
        )}
        {grouped.map((item) => {
          if (item.kind === 'tool-group') {
            return <WorkLogGroup key={`wg-${item.startIndex}`} tools={item.tools} />
          }
          const part = item.part
          const idx = item.index
          if (part.type === 'text') {
            return (
              <MarkdownBlock
                key={idx}
                text={part.text}
                streaming={isStreaming && idx === msg.parts.length - 1}
              />
            )
          }
          if (part.type === 'thinking') {
            return <ThinkingBlock key={idx} text={part.text} done={part.done} />
          }
          if (part.type === 'error') {
            return (
              <div key={idx} className="agent-chat-error-card">
                <div className="agent-chat-error-text">{part.message}</div>
                <div className="agent-chat-error-actions">
                  {!isLocal && execMode === 'remote-native' && (
                    <button
                      type="button"
                      className="agent-chat-error-btn"
                      onClick={onSwitchLocalBridge}
                    >
                      Switch to Local MCP Bridge
                    </button>
                  )}
                  <button
                    type="button"
                    className="agent-chat-error-btn"
                    onClick={onSwitchCli}
                  >
                    Open in CLI Terminal
                  </button>
                </div>
              </div>
            )
          }
          return null
        })}
      </div>
    </div>
  )
})

function PermissionCard({
  req,
  onReply
}: {
  req: AgentChatPermissionRequest
  onReply: (optionId: string | null) => void
}) {
  return (
    <div className="agent-chat-perm">
      <div className="agent-chat-perm-head">
        <ShieldAlert size={14} />
        <strong>{req.title}</strong>
      </div>
      {req.detail && <pre className="agent-chat-perm-detail">{req.detail.slice(0, 2000)}</pre>}
      <div className="agent-chat-perm-actions">
        {req.options.map((opt) => {
          const isAllow = opt.kind === 'allow_once' || opt.kind === 'allow_always'
          const isReject = opt.kind === 'reject_once' || opt.kind === 'reject_always'
          return (
            <button
              key={opt.optionId}
              type="button"
              className={`agent-chat-perm-btn${isAllow ? ' is-allow' : isReject ? ' is-reject' : ''}`}
              onClick={() => onReply(opt.optionId)}
            >
              {opt.label}
            </button>
          )
        })}
        <button type="button" className="agent-chat-perm-btn" onClick={() => onReply(null)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function AgentKindDropdown({
  value,
  disabled,
  onChange
}: {
  value: AgentKind
  disabled?: boolean
  onChange: (next: AgentKind) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const icon = agentKindIcon(value)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="agent-chat-agent-dd" ref={ref}>
      <button
        type="button"
        className={`agent-chat-agent-btn${open ? ' is-open' : ''}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {icon && <img className="agent-chat-kind-icon" src={icon} alt="" />}
        <span>{agentKindLabel(value)}</span>
        <ChevronDown size={12} className="agent-chat-agent-chev" />
      </button>

      {open && (
        <div className="agent-chat-agent-menu" role="menu">
          {AGENT_KIND_MENU.map((group) => (
            <div key={group.group} className="agent-chat-agent-group">
              <div className="agent-chat-agent-group-label">{group.group}</div>
              {group.kinds.map((k) => {
                const ki = agentKindIcon(k)
                const active = k === value
                return (
                  <button
                    key={k}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`agent-chat-agent-row${active ? ' is-active' : ''}`}
                    onClick={() => {
                      onChange(k)
                      setOpen(false)
                    }}
                  >
                    {ki ? <img className="agent-chat-kind-icon" src={ki} alt="" /> : <span className="agent-chat-kind-spacer" />}
                    <span>{agentKindLabel(k)}</span>
                    {active && <Check size={12} className="agent-chat-agent-check" />}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function AgentChatPane({
  sessionId,
  kind,
  active = true,
  mirrorToStore = true,
  sessionKindOverride,
  onSwitchSurface,
  toolbar
}: {
  sessionId: string
  kind: AgentKind
  active?: boolean
  mirrorToStore?: boolean
  sessionKindOverride?: 'local' | 'remote'
  onSwitchSurface: (mode: AgentSurfaceMode) => void
  toolbar?: ReactNode
}) {
  const sessionKindFromStore = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.kind)
  const cwd = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.cwd)
  const hostClosed = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.closed ?? false)
  const sessionAgentExecMode = useSessions(
    (s) => s.sessions.find((x) => x.id === sessionId)?.agentExecutionMode
  )
  const sessionTitle = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.title)
  const isLocal = (sessionKindOverride ?? sessionKindFromStore ?? 'remote') === 'local'
  const prefs = useSettings((s) => s.agentPreferences)
  const setAgentPreferences = useSettings((s) => s.setAgentPreferences)
  const persistAgentKind = useSettings((s) => s.setAgentKind)
  const setAgentUi = useSessions((s) => s.setAgentUi)
  const setAgentTask = useSessions((s) => s.setAgentTask)

  const [selectedKind, setSelectedKind] = useState<AgentKind>(kind)
  const selectedKindRef = useRef<AgentKind>(selectedKind)
  selectedKindRef.current = selectedKind
  useEffect(() => {
    setSelectedKind(kind)
  }, [kind])

  // Remote Chat defaults to `remote-native` for external CLIs (direct SSH exec,
  // native remote files, zero MCP needed!) and `local-bridge` for bundled `devterm`.
  const resolvedExecMode: AgentExecutionMode = isLocal
    ? 'local-bridge'
    : selectedKind === 'devterm'
      ? 'local-bridge'
      : (sessionAgentExecMode ??
        (prefs.remoteExecutionMode === 'local-bridge' ? 'local-bridge' : 'remote-native'))

  const [execMode, setExecMode] = useState<AgentExecutionMode>(resolvedExecMode)
  useEffect(() => {
    if (isLocal || selectedKind === 'devterm') {
      setExecMode('local-bridge')
    } else if (sessionAgentExecMode) {
      setExecMode(sessionAgentExecMode)
    }
  }, [isLocal, selectedKind, sessionAgentExecMode])

  const [chatState, setChatState] = useState<AgentChatState | null>(null)
  const [localNotices, setLocalNotices] = useState<AgentChatMessage[]>([])
  const [catalog, setCatalog] = useState<AgentChatCatalog | null>(null)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const [selectedModel, setSelectedModel] = useState<string>('')
  const [selectedEffort, setSelectedEffort] = useState<string>('')
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [showJumpBottom, setShowJumpBottom] = useState(false)

  const [draft, setDraft] = useState('')
  const [mentions, setMentions] = useState<AgentChatMention[]>([])
  const [inlineFiles, setInlineFiles] = useState(false)
  const [promptHistory, setPromptHistory] = useState<string[]>([])
  const [historyCursor, setHistoryCursor] = useState<number>(-1)
  const [dragOver, setDragOver] = useState(false)

  // @file autocomplete state
  const [atTrigger, setAtTrigger] = useState<ActiveAtTrigger | null>(null)
  const [fileResults, setFileResults] = useState<WorkspaceFileEntry[]>([])
  const [totalIndexed, setTotalIndexed] = useState<number>(0)
  const [indexedCwd, setIndexedCwd] = useState<string | undefined>(cwd)
  const [filesLoading, setFilesLoading] = useState(false)
  const [selectedFileIdx, setSelectedFileIdx] = useState(0)

  // /slash command autocomplete state
  const [slashTrigger, setSlashTrigger] = useState<ActiveSlashTrigger | null>(null)
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0)

  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const searchReqIdRef = useRef(0)
  const catalogReqIdRef = useRef(0)
  const mentionListRef = useRef<HTMLDivElement>(null)
  const mentionPointerRef = useRef<number | null>(null)
  const cmdListRef = useRef<HTMLDivElement>(null)
  const cmdPointerRef = useRef<number | null>(null)
  const pendingEventsRef = useRef<AgentChatEvent[]>([])
  const rafRef = useRef<number | null>(null)

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++catalogReqIdRef.current
      if (forceRefresh) setRefreshingCatalog(true)
      try {
        const cat = await window.devterm.agentChat.getCatalog({
          sessionId,
          kind: selectedKind,
          sessionKind: isLocal ? 'local' : 'remote',
          executionMode: execMode,
          cwd,
          forceRefresh
        })
        if (catalogReqIdRef.current !== reqId) return
        setCatalog(cat)
        setSelectedModel((cur) => (forceRefresh && !cur ? (cat.model ?? '') : cur || cat.model || ''))
        setSelectedEffort((cur) => (forceRefresh && !cur ? (cat.effort ?? '') : cur || cat.effort || ''))
      } catch {
        /* ignore transient CLI probe failures */
      } finally {
        if (catalogReqIdRef.current === reqId) setRefreshingCatalog(false)
      }
    },
    [sessionId, selectedKind, isLocal, execMode, cwd]
  )

  // Load initial model / effort / slash-command catalog whenever session, agent, mode, or cwd changes
  useEffect(() => {
    void loadCatalog(false)
  }, [loadCatalog])

  const refreshCatalog = useCallback(() => {
    void loadCatalog(true)
  }, [loadCatalog])

  // Hydrate existing chat state and subscribe to live events with rAF delta batching
  useEffect(() => {
    let mounted = true
    const flushEvents = () => {
      rafRef.current = null
      const batch = pendingEventsRef.current
      if (batch.length === 0) return
      pendingEventsRef.current = []
      setChatState((prev) => applyChatEventBatch(prev, batch))
      for (let i = 0; i < batch.length; i++) {
        const ev = batch[i]
        if (ev.type === 'state') {
          if (ev.state.model !== undefined) setSelectedModel(ev.state.model)
          if (ev.state.effort !== undefined) setSelectedEffort(ev.state.effort)
        } else if (ev.type === 'cleared') {
          setLocalNotices([])
        }
      }
    }

    void window.devterm.agentChat
      .getState(sessionId)
      .then((st) => {
        if (!mounted || !st) return
        setChatState(st)
        if (st.model !== undefined) setSelectedModel(st.model)
        if (st.effort !== undefined) setSelectedEffort(st.effort)
      })
      .catch(() => undefined)

    const unsub = window.devterm.agentChat.onEvent(sessionId, (ev) => {
      const isDelta = ev.type === 'text_delta' || ev.type === 'thinking_delta'
      if (isDelta) {
        pendingEventsRef.current.push(ev)
        if (rafRef.current === null) {
          rafRef.current = window.requestAnimationFrame(flushEvents)
        }
      } else {
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current)
          rafRef.current = null
        }
        pendingEventsRef.current.push(ev)
        flushEvents()
      }
      if (mirrorToStore) {
        const curKind = selectedKindRef.current
        if (ev.type === 'tool_upsert') {
          setAgentTask(sessionId, ev.summary ? `${ev.name}: ${ev.summary}` : ev.name, curKind)
        } else if (ev.type === 'permission_request') {
          setAgentTask(sessionId, 'awaiting approval', curKind)
        } else if (ev.type === 'message_done') {
          setAgentTask(sessionId, undefined, curKind)
        }
      }
    })
    return () => {
      mounted = false
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      pendingEventsRef.current = []
      unsub()
    }
  }, [sessionId, mirrorToStore, setAgentTask])

  // Merged live + catalog models, efforts, and slash commands (live entries first, dedup by id/name)
  const availableModels: AgentChatModelOption[] = useMemo(() => {
    const live = chatState?.kind === selectedKind ? (chatState.availableModels ?? []) : []
    const base = catalog?.models ?? []
    if (live.length === 0) return base
    if (base.length === 0) return live
    const seen = new Set<string>()
    const out: AgentChatModelOption[] = []
    for (const m of live) {
      if (!seen.has(m.id)) {
        seen.add(m.id)
        out.push(m)
      }
    }
    for (const m of base) {
      if (!seen.has(m.id)) {
        seen.add(m.id)
        out.push(m)
      }
    }
    return out
  }, [chatState?.kind, chatState?.availableModels, selectedKind, catalog?.models])

  const availableEfforts: string[] = useMemo(() => {
    if (chatState?.kind === selectedKind && chatState.availableEfforts?.length) {
      return chatState.availableEfforts
    }
    return catalog?.efforts ?? ['low', 'medium', 'high', 'xhigh']
  }, [chatState?.kind, chatState?.availableEfforts, selectedKind, catalog?.efforts])

  const availableCommands: AgentChatSlashCommand[] = useMemo(() => {
    const live = chatState?.kind === selectedKind ? (chatState.commands ?? []) : []
    const base = catalog?.commands ?? []
    if (live.length === 0) return base
    if (base.length === 0) return live
    const seen = new Set<string>()
    const out: AgentChatSlashCommand[] = []
    for (const c of live) {
      const k = c.name.toLowerCase()
      if (!seen.has(k)) {
        seen.add(k)
        out.push(c)
      }
    }
    for (const c of base) {
      const k = c.name.toLowerCase()
      if (!seen.has(k)) {
        seen.add(k)
        out.push(c)
      }
    }
    return out
  }, [chatState?.kind, chatState?.commands, selectedKind, catalog?.commands])

  const filteredCommands = useMemo(
    () => (slashTrigger ? filterSlashCommands(availableCommands, slashTrigger.query) : []),
    [availableCommands, slashTrigger]
  )

  useEffect(() => {
    setSelectedCmdIdx(0)
  }, [slashTrigger?.query])

  // Keep keyboard-selected @file item scrolled into view (without fighting mouse hover).
  useLayoutEffect(() => {
    const pointerIdx = mentionPointerRef.current
    mentionPointerRef.current = null
    if (!atTrigger || !mentionListRef.current || pointerIdx === selectedFileIdx) return
    const el = mentionListRef.current.querySelector<HTMLElement>(`[data-idx="${selectedFileIdx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [atTrigger, selectedFileIdx, fileResults])

  // Keep keyboard-selected /command item scrolled into view.
  useLayoutEffect(() => {
    const pointerIdx = cmdPointerRef.current
    cmdPointerRef.current = null
    if (!slashTrigger || !cmdListRef.current || pointerIdx === selectedCmdIdx) return
    const el = cmdListRef.current.querySelector<HTMLElement>(`[data-idx="${selectedCmdIdx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [slashTrigger, selectedCmdIdx, filteredCommands])

  // Mirror live cwd to main
  useEffect(() => {
    if (cwd) window.devterm.agent.setCwd(sessionId, cwd)
  }, [sessionId, cwd])

  // Subscribe to external File Explorer mention pushes
  useEffect(() => {
    return subscribeChatMentions(sessionId, (m) => {
      setMentions((prev) => (prev.some((x) => x.path === m.path) ? prev : [...prev, m]))
      setDraft((prev) => {
        if (prev.includes(`@${m.path}`)) return prev
        const sep = prev.length > 0 && !/\s$/.test(prev) ? ' ' : ''
        return `${prev}${sep}@${m.path} `
      })
      textareaRef.current?.focus()
    })
  }, [sessionId])

  // Consume one-time delegated/selection launch prompt when ChatPane mounts
  useEffect(() => {
    if (!mirrorToStore) return
    const launch = useSessions.getState().consumeAgentLaunch(sessionId)
    if (!launch?.prompt) return
    if (launch.requestId) {
      window.devterm.agent.ackDelegate({
        requestId: launch.requestId,
        sessionId,
        ok: true
      })
    }
    void window.devterm.agentChat.send({
      sessionId,
      kind: selectedKind,
      sessionKind: isLocal ? 'local' : 'remote',
      executionMode: launch.executionMode ?? execMode,
      cwd,
      prompt: launch.prompt,
      preferences: useSettings.getState().agentPreferences,
      model: launch.model,
      effort: launch.effort,
      title: sessionTitle,
      browserTools: useSettings.getState().agentPreferences.browserTools !== false
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Warm the workspace file index when opened or cwd changes
  const fetchFiles = useCallback(
    async (query: string, forceRefresh = false) => {
      if (hostClosed) return
      const reqId = ++searchReqIdRef.current
      setFilesLoading(true)
      try {
        const res = await window.devterm.agentChat.searchFiles({
          sessionId,
          sessionKind: isLocal ? 'local' : 'remote',
          cwd,
          query,
          limit: 36,
          forceRefresh
        })
        if (searchReqIdRef.current !== reqId) return
        setFileResults(res.entries)
        setTotalIndexed(res.total)
        setIndexedCwd(res.cwd)
        setSelectedFileIdx(0)
      } catch {
        if (searchReqIdRef.current === reqId) setFileResults([])
      } finally {
        if (searchReqIdRef.current === reqId) setFilesLoading(false)
      }
    },
    [sessionId, isLocal, cwd, hostClosed]
  )

  useEffect(() => {
    if (!active || hostClosed) return
    void fetchFiles('', false)
  }, [active, hostClosed, cwd, fetchFiles])

  // Debounced search as user types after `@`
  useEffect(() => {
    if (!atTrigger) return
    const timer = window.setTimeout(() => {
      void fetchFiles(atTrigger.query, false)
    }, 60)
    return () => window.clearTimeout(timer)
  }, [atTrigger, fetchFiles])

  const allMessages: AgentChatMessage[] = useMemo(() => {
    const base = chatState?.messages ?? []
    if (localNotices.length === 0) return base
    return [...base, ...localNotices].sort((a, b) => a.createdAt - b.createdAt)
  }, [chatState?.messages, localNotices])

  // Auto-scroll to bottom during streaming unless user scrolled up
  useEffect(() => {
    const el = listRef.current
    if (!el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [allMessages, chatState?.pendingPermission])

  const onTimelineScroll = useCallback(() => {
    const el = listRef.current
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = gap < 70
    stickToBottomRef.current = nearBottom
    setShowJumpBottom((prev) => (prev === !nearBottom ? prev : !nearBottom))
  }, [])

  const scrollToLatest = useCallback(() => {
    const el = listRef.current
    if (!el) return
    stickToBottomRef.current = true
    setShowJumpBottom(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [])

  // Auto-size textarea cleanly
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(200, Math.max(40, el.scrollHeight))}px`
  }, [draft])

  const pushNotice = useCallback((markdown: string) => {
    setLocalNotices((prev) => [
      ...prev,
      {
        id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'system',
        createdAt: Date.now(),
        parts: [{ type: 'text', text: markdown }],
        status: 'done'
      }
    ])
    stickToBottomRef.current = true
  }, [])

  const syncTriggers = (value: string, cursor: number) => {
    const nextAt = findActiveAtTrigger(value, cursor)
    if (nextAt) {
      setAtTrigger(nextAt)
      setSlashTrigger(null)
      return
    }
    setAtTrigger(null)
    setSlashTrigger(findActiveSlashTrigger(value, cursor))
  }

  const addMentionEntry = useCallback(
    (entry: { path: string; isDir?: boolean }, replaceTrigger?: ActiveAtTrigger | null) => {
      setMentions((prev) =>
        prev.some((m) => m.path === entry.path)
          ? prev
          : [...prev, { path: entry.path, isDir: entry.isDir }]
      )
      if (replaceTrigger) {
        const { nextText, nextCursor } = insertMentionAtTrigger(draft, replaceTrigger, entry.path)
        setDraft(nextText)
        setAtTrigger(null)
        requestAnimationFrame(() => {
          const el = textareaRef.current
          if (!el) return
          el.focus()
          el.setSelectionRange(nextCursor, nextCursor)
        })
      } else {
        setDraft((prev) => {
          if (prev.includes(`@${entry.path}`)) return prev
          const sep = prev.length > 0 && !/\s$/.test(prev) ? ' ' : ''
          return `${prev}${sep}@${entry.path} `
        })
        textareaRef.current?.focus()
      }
    },
    [draft]
  )

  const handleSelectModel = useCallback(
    async (modelId: string) => {
      setSelectedModel(modelId)
      try {
        const next = await window.devterm.agentChat.setModel(sessionId, modelId, selectedKind)
        if (next) setChatState(next)
        toast(modelId ? `Model set to ${modelId}` : 'Using agent default model')
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not change model', 'err')
      }
    },
    [sessionId, selectedKind]
  )

  const handleSelectEffort = useCallback(
    async (level: string) => {
      setSelectedEffort(level)
      try {
        const next = await window.devterm.agentChat.setEffort(sessionId, level, selectedKind)
        if (next) setChatState(next)
        toast(level ? `Effort set to ${level}` : 'Using default effort')
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not change effort', 'err')
      }
    },
    [sessionId, selectedKind]
  )

  const handleOpenAtPicker = useCallback(() => {
    setModelPickerOpen(false)
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? draft.length
    const before = draft.slice(0, cursor)
    const needsSpace = before.length > 0 && !/[\s([{"'`]$/.test(before)
    const insert = needsSpace ? ' @' : '@'
    const next = `${before}${insert}${draft.slice(cursor)}`
    const nextCursor = cursor + insert.length
    setDraft(next)
    setSlashTrigger(null)
    setAtTrigger({ start: nextCursor - 1, end: nextCursor, query: '' })
    void fetchFiles('', false)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(nextCursor, nextCursor)
    })
  }, [draft, fetchFiles])

  const handleClear = useCallback(() => {
    setLocalNotices([])
    window.devterm.agentChat.clear(sessionId)
  }, [sessionId])

  const runClientSlash = useCallback(
    async (name: string, args: string): Promise<boolean> => {
      const cmd = name.toLowerCase()
      if (cmd === 'clear') {
        handleClear()
        return true
      }
      if (cmd === 'cli') {
        onSwitchSurface('terminal')
        return true
      }
      if (cmd === 'history') {
        openAgentHistory(chatState?.historyId)
        return true
      }
      if (cmd === 'mention') {
        handleOpenAtPicker()
        return true
      }
      if (cmd === 'model') {
        if (args) await handleSelectModel(args)
        else setModelPickerOpen(true)
        return true
      }
      if (cmd === 'effort') {
        if (args) await handleSelectEffort(args)
        else setModelPickerOpen(true)
        return true
      }
      if (cmd === 'compact') {
        const res = await window.devterm.agentChat.compact(sessionId)
        if (res.ok) {
          pushNotice('Context compacted.')
          return true
        }
        return false // Fall through and send `/compact` to agentChat.send (which expands workflow commands).
      }
      if (cmd === 'help') {
        const lines = availableCommands.map(
          (c) => `- \`/${c.name}${c.argsHint ? ` ${c.argsHint}` : ''}\` — ${c.description}`
        )
        pushNotice(`**Commands for ${agentKindLabel(selectedKind)}**\n\n${lines.join('\n')}`)
        return true
      }
      return false
    },
    [
      handleClear,
      onSwitchSurface,
      chatState?.historyId,
      handleOpenAtPicker,
      handleSelectModel,
      handleSelectEffort,
      sessionId,
      pushNotice,
      availableCommands,
      selectedKind
    ]
  )

  const handleDraftChange = (value: string, cursor: number) => {
    setDraft(value)
    setHistoryCursor(-1)
    syncTriggers(value, cursor)
  }

  const handleOpenSlashPicker = () => {
    setModelPickerOpen(false)
    const el = textareaRef.current
    setAtTrigger(null)
    if (!draft.startsWith('/')) {
      const next = draft.length > 0 ? `/${draft}` : '/'
      setDraft(next)
      setSlashTrigger({ start: 0, end: 1, query: '' })
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(1, 1)
      })
    } else {
      const end = Math.max(1, draft.indexOf(' ') > 0 ? draft.indexOf(' ') : draft.length)
      setSlashTrigger({ start: 0, end, query: draft.slice(1, end) })
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(end, end)
      })
    }
  }

  const handleKindChange = (next: AgentKind) => {
    setSelectedKind(next)
    persistAgentKind(next)
    if (mirrorToStore) {
      setAgentUi(sessionId, { kind: next })
    }
    if (next === 'devterm') setExecMode('local-bridge')
  }

  const handleExecModeChange = useCallback(
    (next: AgentExecutionMode) => {
      if (next === 'remote-native' && selectedKind === 'devterm') {
        toast(
          'DevTerm Agent is bundled locally; pick Claude, Codex, OpenCode, Cursor, Pi, etc. to run directly on SSH.',
          'err'
        )
        return
      }
      setExecMode(next)
      setAgentPreferences({ remoteExecutionMode: next })
      if (mirrorToStore) setAgentUi(sessionId, { executionMode: next })
    },
    [selectedKind, setAgentPreferences, mirrorToStore, setAgentUi, sessionId]
  )

  const handleSwitchLocalBridge = useCallback(
    () => handleExecModeChange('local-bridge'),
    [handleExecModeChange]
  )
  const handleSwitchCli = useCallback(() => onSwitchSurface('terminal'), [onSwitchSurface])

  const running = Boolean(chatState?.running)

  const handleSend = useCallback(
    async (overridePrompt?: string) => {
      const text = (overridePrompt ?? draft).trim()
      if (!text || running || hostClosed) return

      const submittedCmd = parseSubmittedSlashCommand(text)
      if (submittedCmd) {
        const handled = await runClientSlash(submittedCmd.name, submittedCmd.args)
        if (handled) {
          setDraft('')
          setSlashTrigger(null)
          return
        }
      }

      const inlinePaths = extractInlineMentions(text)
      const combined: AgentChatMention[] = [...mentions]
      for (const p of inlinePaths) {
        if (!combined.some((m) => m.path === p)) {
          combined.push({ path: p })
        }
      }

      setPromptHistory((prev) => [text, ...prev.filter((p) => p !== text)].slice(0, 40))
      setHistoryCursor(-1)
      setDraft('')
      setMentions([])
      setAtTrigger(null)
      setSlashTrigger(null)
      setModelPickerOpen(false)
      stickToBottomRef.current = true
      setShowJumpBottom(false)

      try {
        const nextState = await window.devterm.agentChat.send({
          sessionId,
          kind: selectedKind,
          sessionKind: isLocal ? 'local' : 'remote',
          executionMode: execMode,
          cwd,
          prompt: text,
          mentions: combined,
          preferences: prefs,
          model: selectedModel || undefined,
          effort: toStandardEffort(selectedEffort),
          reasoningEffort: selectedEffort || undefined,
          title: sessionTitle,
          browserTools: prefs.browserTools !== false,
          inlineMentions: inlineFiles
        })
        setChatState(nextState)
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to send message', 'err')
      }
    },
    [
      draft,
      running,
      hostClosed,
      runClientSlash,
      mentions,
      sessionId,
      selectedKind,
      isLocal,
      execMode,
      cwd,
      prefs,
      selectedModel,
      selectedEffort,
      sessionTitle,
      inlineFiles
    ]
  )

  const handlePickSlashCommand = useCallback(
    (cmd: AgentChatSlashCommand, opts?: { autocompleteOnly?: boolean }) => {
      const lower = cmd.name.toLowerCase()
      const requiresArgs = Boolean(cmd.argsHint?.trim().startsWith('<'))
      const immediateClient = new Set([
        'clear',
        'cli',
        'history',
        'help',
        'mention',
        'model',
        'effort'
      ])

      if (!opts?.autocompleteOnly) {
        if (lower === 'model' || lower === 'effort') {
          setDraft('')
          setSlashTrigger(null)
          setModelPickerOpen(true)
          return
        }
        if (immediateClient.has(lower)) {
          setDraft('')
          setSlashTrigger(null)
          void runClientSlash(cmd.name, '')
          return
        }
        if (!requiresArgs) {
          setSlashTrigger(null)
          void handleSend(`/${cmd.name}`)
          return
        }
      }

      const trigger = slashTrigger ?? { start: 0, end: draft.length, query: '' }
      const { nextText, nextCursor } = insertSlashCommand(draft, trigger, cmd.name)
      setDraft(nextText)
      setSlashTrigger(null)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(nextCursor, nextCursor)
      })
    },
    [draft, slashTrigger, runClientSlash, handleSend]
  )

  const handleStop = () => {
    void window.devterm.agentChat.abort(sessionId)
  }

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Active /slash command popover navigation
    if (slashTrigger && filteredCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        cmdPointerRef.current = null
        setSelectedCmdIdx((i) => (i + 1) % filteredCommands.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        cmdPointerRef.current = null
        setSelectedCmdIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        const picked = filteredCommands[selectedCmdIdx] ?? filteredCommands[0]
        if (picked) handlePickSlashCommand(picked, { autocompleteOnly: true })
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        const exact = filteredCommands.find(
          (c) => c.name.toLowerCase() === slashTrigger.query.toLowerCase()
        )
        const picked = exact ?? filteredCommands[selectedCmdIdx] ?? filteredCommands[0]
        if (picked && !slashTrigger.query.includes(' ')) {
          e.preventDefault()
          handlePickSlashCommand(picked)
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashTrigger(null)
        return
      }
    } else if (slashTrigger && e.key === 'Escape') {
      e.preventDefault()
      setSlashTrigger(null)
      return
    }

    // Active @file mention popover navigation
    if (atTrigger && fileResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        mentionPointerRef.current = null
        setSelectedFileIdx((i) => (i + 1) % fileResults.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        mentionPointerRef.current = null
        setSelectedFileIdx((i) => (i - 1 + fileResults.length) % fileResults.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const picked = fileResults[selectedFileIdx] ?? fileResults[0]
        if (picked) addMentionEntry(picked, atTrigger)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setAtTrigger(null)
        return
      }
    } else if (atTrigger && e.key === 'Escape') {
      e.preventDefault()
      setAtTrigger(null)
      return
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
      return
    }

    // Recall previous sent prompt with ArrowUp on empty composer
    if (e.key === 'ArrowUp' && !draft && promptHistory.length > 0) {
      e.preventDefault()
      const nextIdx = Math.min(historyCursor + 1, promptHistory.length - 1)
      setHistoryCursor(nextIdx)
      setDraft(promptHistory[nextIdx])
    }
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const raw =
      e.dataTransfer.getData('application/x-devterm-path') ||
      e.dataTransfer.getData('text/plain')
    if (raw) {
      const cleaned = raw.trim().replace(/^@/, '')
      if (cleaned) addMentionEntry({ path: cleaned })
    }
  }

  const label = agentKindLabel(selectedKind)
  const protoTag = protocolBadge(chatState?.protocol)

  return (
    <div
      className={`agent-pane agent-chat-pane${active ? '' : ' is-inactive'}${dragOver ? ' is-dragover' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Minimal T3 Code-style Header */}
      <header className="agent-chat-header">
        <div className="agent-chat-header-left">
          <span
            className={`agent-chat-status-dot${hostClosed ? ' is-down' : running ? ' is-busy' : ' is-ok'}`}
            title={hostClosed ? 'Disconnected' : running ? 'Working' : 'Ready'}
          />
          <AgentKindDropdown
            value={selectedKind}
            disabled={running}
            onChange={handleKindChange}
          />
          {!isLocal && selectedKind !== 'devterm' && (
            <div className="agent-chat-mode-seg" role="group" aria-label="Remote execution mode">
              <button
                type="button"
                className={`agent-chat-seg-btn${execMode === 'remote-native' ? ' active' : ''}`}
                disabled={running}
                title="Run this agent CLI directly on the remote host over SSH (direct remote files, zero MCP noise)"
                onClick={() => handleExecModeChange('remote-native')}
              >
                SSH Direct
              </button>
              <button
                type="button"
                className={`agent-chat-seg-btn${execMode === 'local-bridge' ? ' active' : ''}`}
                disabled={running}
                title="Run locally with DevTerm MCP bridge and automatic SFTP @file context"
                onClick={() => handleExecModeChange('local-bridge')}
              >
                Local MCP
              </button>
            </div>
          )}
          {protoTag && (
            <span
              className="agent-chat-proto-badge"
              title={`Structured backend protocol: ${chatState?.protocol}`}
            >
              {protoTag}
            </span>
          )}
        </div>

        <div className="agent-chat-header-right">
          <div className="agent-chat-mode-seg" role="group" aria-label="Agent surface">
            <button
              type="button"
              className="agent-chat-seg-btn active"
              title="Structured Chat pane with @file mentions and slash commands"
            >
              Chat
            </button>
            <button
              type="button"
              className="agent-chat-seg-btn"
              title="Switch to interactive terminal TUI"
              onClick={() => onSwitchSurface('terminal')}
            >
              <TerminalIcon size={11} />
              <span>CLI</span>
            </button>
          </div>

          {mirrorToStore && (
            <button
              type="button"
              className="agent-chat-hdr-btn"
              title="Agent History"
              aria-label="Open Agent History"
              onClick={() => openAgentHistory(chatState?.historyId)}
            >
              <History size={14} />
            </button>
          )}
          <button
            type="button"
            className="agent-chat-hdr-btn"
            title="New chat thread (/clear)"
            aria-label="Start a fresh chat thread"
            disabled={running || allMessages.length === 0}
            onClick={handleClear}
          >
            <SquarePen size={14} />
          </button>
          {toolbar}
        </div>
      </header>

      {/* Spacious Centered Timeline */}
      <div className="agent-chat-messages" ref={listRef} onScroll={onTimelineScroll}>
        <div className="agent-chat-column">
          {allMessages.length === 0 ? (
            <div className="agent-chat-empty">
              <div className="agent-chat-empty-icon">
                {agentKindIcon(selectedKind) ? (
                  <img src={agentKindIcon(selectedKind)} alt="" />
                ) : (
                  <Sparkles size={20} />
                )}
              </div>
              <h3>{label}</h3>
              <p>
                Ask anything in <code>{formatShortCwd(indexedCwd || cwd)}</code> — type{' '}
                <code>@</code> for files or <code>/</code> for commands.
              </p>
              <div className="agent-chat-starters">
                {[
                  'Summarize this project structure and key entry points',
                  'Check git status and review uncommitted changes',
                  'Find potential bugs or edge cases in recent files'
                ].map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="agent-chat-starter"
                    disabled={hostClosed}
                    onClick={() => void handleSend(s)}
                  >
                    <span>{s}</span>
                    <ArrowUp size={13} className="agent-chat-starter-arrow" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            allMessages.map((msg) => (
              <ChatMessageItem
                key={msg.id}
                msg={msg}
                fallbackKind={selectedKind}
                isLocal={isLocal}
                execMode={execMode}
                onSwitchLocalBridge={handleSwitchLocalBridge}
                onSwitchCli={handleSwitchCli}
              />
            ))
          )}

          {chatState?.pendingPermission && (
            <PermissionCard
              req={chatState.pendingPermission}
              onReply={(optionId) =>
                window.devterm.agentChat.replyPermission(
                  sessionId,
                  chatState.pendingPermission!.requestId,
                  optionId
                )
              }
            />
          )}
        </div>
      </div>

      {/* Floating T3 Code-style Composer Surface */}
      <div className="agent-chat-composer-outer">
        {showJumpBottom && allMessages.length > 0 && (
          <button
            type="button"
            className="agent-chat-jump-bottom"
            title="Jump to latest message"
            onClick={scrollToLatest}
          >
            <ArrowDown size={12} />
            <span>Latest</span>
          </button>
        )}
        <div className="agent-chat-composer-shell">
          {/* `/` Slash Command Popover */}
          {slashTrigger && (
            <div
              className="agent-chat-mention-pop"
              role="listbox"
              aria-label="Slash commands"
            >
              <div className="agent-chat-mention-head">
                <span>Commands for {label}</span>
                <span className="agent-chat-mention-hint">↑↓ · Enter / Tab · Esc</span>
              </div>
              {filteredCommands.length === 0 ? (
                <div className="agent-chat-mention-empty">
                  No matching commands for “/{slashTrigger.query}”
                </div>
              ) : (
                <div className="agent-chat-mention-list" ref={cmdListRef}>
                  {filteredCommands.map((cmd, idx) => (
                    <button
                      key={`${cmd.source}:${cmd.name}`}
                      type="button"
                      role="option"
                      data-idx={idx}
                      aria-selected={idx === selectedCmdIdx}
                      className={`agent-chat-mention-item agent-chat-cmd-item${idx === selectedCmdIdx ? ' is-selected' : ''}`}
                      onMouseEnter={() => {
                        cmdPointerRef.current = idx
                        setSelectedCmdIdx(idx)
                      }}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        handlePickSlashCommand(cmd)
                      }}
                    >
                      <span className="agent-chat-mention-icon">
                        <Slash size={12} />
                      </span>
                      <span className="agent-chat-cmd-name">
                        /{cmd.name}
                        {cmd.argsHint && (
                          <span className="agent-chat-cmd-args">{cmd.argsHint}</span>
                        )}
                      </span>
                      <span className="agent-chat-cmd-desc">{cmd.description}</span>
                      <span className={`agent-chat-cmd-badge is-${cmd.source}`}>
                        {cmd.source === 'builtin'
                          ? 'Built-in'
                          : cmd.source === 'skill'
                            ? 'Skill'
                            : 'Agent'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* `@` Workspace File Popover */}
          {atTrigger && (
            <div className="agent-chat-mention-pop" role="listbox" aria-label="Workspace files">
              <div className="agent-chat-mention-head">
                <span>
                  Files in <code>{formatShortCwd(indexedCwd || cwd)}</code>
                </span>
                <span className="agent-chat-mention-hint">↑↓ · Enter / Tab · Esc</span>
              </div>
              {fileResults.length === 0 ? (
                <div className="agent-chat-mention-empty">
                  {filesLoading
                    ? 'Searching workspace…'
                    : `No matching files for “${atTrigger.query}”`}
                </div>
              ) : (
                <div className="agent-chat-mention-list" ref={mentionListRef}>
                  {fileResults.map((entry, idx) => (
                    <button
                      key={`${entry.isDir ? 'd' : 'f'}:${entry.path}`}
                      type="button"
                      role="option"
                      data-idx={idx}
                      aria-selected={idx === selectedFileIdx}
                      className={`agent-chat-mention-item${idx === selectedFileIdx ? ' is-selected' : ''}`}
                      onMouseEnter={() => {
                        mentionPointerRef.current = idx
                        setSelectedFileIdx(idx)
                      }}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        addMentionEntry(entry, atTrigger)
                      }}
                    >
                      <span className="agent-chat-mention-icon">
                        {entry.isDir ? <Folder size={13} /> : <FileCode2 size={13} />}
                      </span>
                      <span className="agent-chat-mention-name">{entry.name}</span>
                      {entry.dir && <span className="agent-chat-mention-dir">{entry.dir}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Floating rounded-2xl card */}
          <div className="agent-chat-composer-card">
            {mentions.length > 0 && (
              <div className="agent-chat-chips-row">
                {mentions.map((m) => (
                  <span key={m.path} className="agent-chat-chip">
                    {m.isDir ? <Folder size={10} /> : <FileCode2 size={10} />}
                    <span title={m.path}>@{m.path}</span>
                    <button
                      type="button"
                      className="agent-chat-chip-x"
                      aria-label={`Remove ${m.path}`}
                      onClick={() => setMentions((prev) => prev.filter((x) => x.path !== m.path))}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              className="agent-chat-textarea"
              rows={1}
              disabled={hostClosed}
              placeholder={
                hostClosed
                  ? 'Host disconnected…'
                  : `Ask ${label}…  @ files  / commands`
              }
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value, e.target.selectionStart)}
              onClick={(e) => {
                const target = e.currentTarget
                syncTriggers(target.value, target.selectionStart)
              }}
              onKeyDown={handleComposerKeyDown}
            />

            <div className="agent-chat-controls-bar">
              <div className="agent-chat-controls-left">
                <ChatModelPicker
                  open={modelPickerOpen}
                  onOpenChange={setModelPickerOpen}
                  models={availableModels}
                  efforts={availableEfforts}
                  selectedModel={selectedModel || undefined}
                  selectedEffort={selectedEffort || undefined}
                  onSelectModel={(m) => void handleSelectModel(m)}
                  onSelectEffort={(e) => void handleSelectEffort(e)}
                  onRefreshModels={refreshCatalog}
                  refreshingModels={refreshingCatalog}
                  disabled={hostClosed}
                />
                <button
                  type="button"
                  className={`agent-chat-icon-btn${slashTrigger ? ' is-active' : ''}`}
                  title="Commands (/)"
                  disabled={hostClosed}
                  onClick={handleOpenSlashPicker}
                >
                  <Slash size={13} />
                </button>
                <button
                  type="button"
                  className={`agent-chat-icon-btn${atTrigger ? ' is-active' : ''}`}
                  title="Mention a workspace file (@)"
                  disabled={hostClosed}
                  onClick={handleOpenAtPicker}
                >
                  <AtSign size={13} />
                </button>
                <button
                  type="button"
                  className={`agent-chat-icon-btn${inlineFiles ? ' is-active' : ''}`}
                  title={
                    inlineFiles
                      ? 'Inline file contents ON'
                      : 'Inline file contents OFF (auto-inlines via SFTP in Local MCP mode)'
                  }
                  onClick={() => setInlineFiles((v) => !v)}
                >
                  <Paperclip size={13} />
                </button>
              </div>

              <div className="agent-chat-controls-right">
                {running ? (
                  <button
                    type="button"
                    className="agent-chat-send-circle is-stop"
                    title="Stop generation"
                    aria-label="Stop generation"
                    onClick={handleStop}
                  >
                    <Square size={11} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="agent-chat-send-circle"
                    disabled={!draft.trim() || hostClosed}
                    title="Send message (Enter)"
                    aria-label="Send message"
                    onClick={() => void handleSend()}
                  >
                    <ArrowUp size={15} strokeWidth={2.2} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* T3 Code-style Context Strip below the floating card */}
          <div className="agent-chat-context-strip">
            <div className="agent-chat-context-left">
              <span
                className="agent-chat-ctx-cwd"
                title={indexedCwd || cwd || 'Active directory'}
              >
                <Folder size={11} />
                <span>{formatShortCwd(indexedCwd || cwd)}</span>
              </span>
              <span className="agent-chat-ctx-sep">·</span>
              <span className="agent-chat-ctx-files">
                {filesLoading && totalIndexed === 0
                  ? 'Indexing…'
                  : `${totalIndexed.toLocaleString()} files`}
              </span>
              <button
                type="button"
                className="agent-chat-ctx-refresh"
                title="Refresh workspace file index"
                onClick={() => void fetchFiles(atTrigger?.query ?? '', true)}
              >
                <RefreshCw size={10} className={filesLoading ? 'agent-chat-spin' : ''} />
              </button>
            </div>
            <div className="agent-chat-context-right">
              {!isLocal && execMode === 'local-bridge' && (
                <span className="agent-chat-ctx-badge">SFTP @files</span>
              )}
              {!isLocal && execMode === 'remote-native' && (
                <span className="agent-chat-ctx-badge">Remote shell</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
