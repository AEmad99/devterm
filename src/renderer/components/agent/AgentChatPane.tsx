import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode
} from 'react'
import {
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Folder,
  Loader2,
  Paperclip,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  Wrench,
  X
} from 'lucide-react'
import type {
  AgentChatEvent,
  AgentChatMention,
  AgentChatMessage,
  AgentChatPart,
  AgentChatPermissionRequest,
  AgentChatState,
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
import { renderMarkdownToSafeHtml } from '../../lib/markdown-preview'
import {
  extractInlineMentions,
  findActiveAtTrigger,
  insertMentionAtTrigger,
  subscribeChatMentions,
  type ActiveAtTrigger
} from '../../lib/chat-mentions'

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
        const parts = [...m.parts]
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
        const parts = [...m.parts]
        const idx = parts.findIndex((p) => p.type === 'tool' && p.callId === ev.callId)
        if (idx >= 0) {
          const cur = parts[idx] as Extract<AgentChatPart, { type: 'tool' }>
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

function MarkdownBlock({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdownToSafeHtml(text), [text])
  const [copied, setCopied] = useState(false)

  const onCopy = () => {
    void navigator.clipboard?.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="agent-chat-md-wrap">
      <div
        className="agent-chat-md"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {text.length > 40 && (
        <button
          type="button"
          className="agent-chat-copy-btn"
          title="Copy reply markdown"
          onClick={onCopy}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      )}
    </div>
  )
}

function ThinkingBlock({ text, done }: { text: string; done?: boolean }) {
  const [open, setOpen] = useState(!done)
  return (
    <div className={`agent-chat-thinking${done ? '' : ' is-live'}`}>
      <button
        type="button"
        className="agent-chat-thinking-head"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {!done && <Loader2 size={12} className="agent-chat-spin" />}
        <span>{done ? 'Thought process' : 'Thinking…'}</span>
      </button>
      {open && <pre className="agent-chat-thinking-body">{text}</pre>}
    </div>
  )
}

function ToolCallCard({ part }: { part: Extract<AgentChatPart, { type: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const hasDetail = Boolean(part.args || part.output)
  return (
    <div className={`agent-chat-tool agent-chat-tool--${part.status}`}>
      <button
        type="button"
        className="agent-chat-tool-head"
        disabled={!hasDetail}
        onClick={() => hasDetail && setOpen((v) => !v)}
      >
        <span className="agent-chat-tool-icon">
          {part.status === 'running' ? (
            <Loader2 size={12} className="agent-chat-spin" />
          ) : part.status === 'error' ? (
            <X size={12} />
          ) : (
            <Check size={12} />
          )}
        </span>
        <Wrench size={11} className="agent-chat-tool-wrench" />
        <span className="agent-chat-tool-name">{part.name}</span>
        {part.summary && <span className="agent-chat-tool-summary">{part.summary}</span>}
        {hasDetail && (
          <span className="agent-chat-tool-chev">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
        )}
      </button>
      {open && hasDetail && (
        <div className="agent-chat-tool-body">
          {part.args && (
            <div className="agent-chat-tool-sec">
              <div className="agent-chat-tool-sec-label">Arguments</div>
              <pre>{part.args.slice(0, 6000)}</pre>
            </div>
          )}
          {part.output && (
            <div className="agent-chat-tool-sec">
              <div className="agent-chat-tool-sec-label">Output</div>
              <pre>{part.output.slice(0, 12000)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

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
        <button
          type="button"
          className="agent-chat-perm-btn"
          onClick={() => onReply(null)}
        >
          Cancel
        </button>
      </div>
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
  const storeSession = useSessions((s) => s.sessions.find((x) => x.id === sessionId))
  const isLocal = (sessionKindOverride ?? storeSession?.kind ?? 'remote') === 'local'
  const cwd = storeSession?.cwd
  const hostClosed = storeSession?.closed ?? false
  const prefs = useSettings((s) => s.agentPreferences)
  const setAgentPreferences = useSettings((s) => s.setAgentPreferences)
  const persistAgentKind = useSettings((s) => s.setAgentKind)
  const setAgentUi = useSessions((s) => s.setAgentUi)
  const setAgentTask = useSessions((s) => s.setAgentTask)

  const [selectedKind, setSelectedKind] = useState<AgentKind>(kind)
  useEffect(() => {
    setSelectedKind(kind)
  }, [kind])

  // Remote Chat defaults to `remote-native` for external CLIs (direct SSH exec,
  // native remote files, zero MCP needed!) and `local-bridge` for bundled `devterm`.
  const resolvedExecMode: AgentExecutionMode = isLocal
    ? 'local-bridge'
    : selectedKind === 'devterm'
      ? 'local-bridge'
      : (storeSession?.agentExecutionMode ??
        (prefs.remoteExecutionMode === 'local-bridge' ? 'local-bridge' : 'remote-native'))

  const [execMode, setExecMode] = useState<AgentExecutionMode>(resolvedExecMode)
  useEffect(() => {
    if (isLocal || selectedKind === 'devterm') {
      setExecMode('local-bridge')
    } else if (storeSession?.agentExecutionMode) {
      setExecMode(storeSession.agentExecutionMode)
    }
  }, [isLocal, selectedKind, storeSession?.agentExecutionMode])

  const [chatState, setChatState] = useState<AgentChatState | null>(null)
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

  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const searchReqIdRef = useRef(0)

  // Hydrate existing chat state and subscribe to live events
  useEffect(() => {
    let mounted = true
    void window.devterm.agentChat
      .getState(sessionId)
      .then((st) => {
        if (!mounted || !st) return
        setChatState(st)
      })
      .catch(() => undefined)

    const unsub = window.devterm.agentChat.onEvent(sessionId, (ev) => {
      setChatState((prev) => applyChatEvent(prev, ev))
      if (mirrorToStore) {
        if (ev.type === 'tool_upsert') {
          setAgentTask(
            sessionId,
            ev.summary ? `${ev.name}: ${ev.summary}` : ev.name,
            selectedKind
          )
        } else if (ev.type === 'permission_request') {
          setAgentTask(sessionId, 'awaiting approval', selectedKind)
        } else if (ev.type === 'message_done') {
          setAgentTask(sessionId, undefined, selectedKind)
        }
      }
    })
    return () => {
      mounted = false
      unsub()
    }
  }, [sessionId, mirrorToStore, selectedKind, setAgentTask])

  // Mirror live cwd to main
  useEffect(() => {
    if (cwd) window.devterm.agent.setCwd(sessionId, cwd)
  }, [sessionId, cwd])

  // Subscribe to external File Explorer mention pushes
  useEffect(() => {
    return subscribeChatMentions(sessionId, (m) => {
      setMentions((prev) =>
        prev.some((x) => x.path === m.path) ? prev : [...prev, m]
      )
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
      title: storeSession?.title,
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
          limit: 28,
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

  // Auto-scroll to bottom during streaming unless user scrolled up
  useEffect(() => {
    const el = listRef.current
    if (!el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [chatState?.messages, chatState?.pendingPermission])

  const onTimelineScroll = () => {
    const el = listRef.current
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = gap < 60
  }

  // Auto-size textarea cleanly
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(180, Math.max(40, el.scrollHeight))}px`
  }, [draft])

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

  const handleDraftChange = (value: string, cursor: number) => {
    setDraft(value)
    setHistoryCursor(-1)
    setAtTrigger(findActiveAtTrigger(value, cursor))
  }

  const handleOpenAtPicker = () => {
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? draft.length
    const before = draft.slice(0, cursor)
    const needsSpace = before.length > 0 && !/[\s([{"'`]$/.test(before)
    const insert = needsSpace ? ' @' : '@'
    const next = `${before}${insert}${draft.slice(cursor)}`
    const nextCursor = cursor + insert.length
    setDraft(next)
    setAtTrigger({ start: nextCursor - 1, end: nextCursor, query: '' })
    void fetchFiles('', false)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(nextCursor, nextCursor)
    })
  }

  const handleKindChange = (next: AgentKind) => {
    setSelectedKind(next)
    persistAgentKind(next)
    if (mirrorToStore) {
      setAgentUi(sessionId, { kind: next })
    }
    if (next === 'devterm') setExecMode('local-bridge')
  }

  const handleExecModeChange = (next: AgentExecutionMode) => {
    if (next === 'remote-native' && selectedKind === 'devterm') {
      toast('DevTerm Agent is bundled locally; pick Claude, Codex, OpenCode, Cursor, Pi, etc. to run directly on SSH.', 'err')
      return
    }
    setExecMode(next)
    setAgentPreferences({ remoteExecutionMode: next })
    if (mirrorToStore) setAgentUi(sessionId, { executionMode: next })
  }

  const running = Boolean(chatState?.running)

  const handleSend = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? draft).trim()
    if (!text || running || hostClosed) return

    // Merge chip mentions with any inline `@path/to/file` typed in the prompt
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
    stickToBottomRef.current = true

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
        title: storeSession?.title,
        browserTools: prefs.browserTools !== false,
        inlineMentions: inlineFiles
      })
      setChatState(nextState)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send message', 'err')
    }
  }

  const handleStop = () => {
    void window.devterm.agentChat.abort(sessionId)
  }

  const handleClear = () => {
    window.devterm.agentChat.clear(sessionId)
  }

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (atTrigger && fileResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedFileIdx((i) => (i + 1) % fileResults.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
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

  const messages: AgentChatMessage[] = chatState?.messages ?? []
  const kindIcon = agentKindIcon(selectedKind)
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
      {/* Top Bar */}
      <div className={`agent-status agent-status--${hostClosed ? 'down' : running ? 'busy' : 'ok'}`}>
        <span className="agent-dot" />
        <div className="agent-chat-kind-wrap">
          {kindIcon && <img className="agent-chat-kind-icon" src={kindIcon} alt="" />}
          <select
            className="agent-chat-kind-select"
            aria-label="Select agent backend"
            value={selectedKind}
            disabled={running}
            onChange={(e) => handleKindChange(e.target.value as AgentKind)}
          >
            {AGENT_KIND_MENU.map((group) => (
              <optgroup key={group.group} label={group.group}>
                {group.kinds.map((k) => (
                  <option key={k} value={k}>
                    {agentKindLabel(k)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        {!isLocal && selectedKind !== 'devterm' && (
          <div className="agent-chat-mode-seg" role="group" aria-label="Remote execution mode">
            <button
              type="button"
              className={`agent-chat-seg-btn${execMode === 'remote-native' ? ' active' : ''}`}
              disabled={running}
              title="Run this agent CLI directly on the remote host over SSH (direct remote files, no MCP bridge)"
              onClick={() => handleExecModeChange('remote-native')}
            >
              SSH Direct
            </button>
            <button
              type="button"
              className={`agent-chat-seg-btn${execMode === 'local-bridge' ? ' active' : ''}`}
              disabled={running}
              title="Run locally with DevTerm MCP bridge + automatic SFTP @file context"
              onClick={() => handleExecModeChange('local-bridge')}
            >
              Local MCP
            </button>
          </div>
        )}

        {protoTag && (
          <span className="agent-chat-proto-badge" title={`Structured backend protocol: ${chatState?.protocol}`}>
            {protoTag}
          </span>
        )}

        <div className="agent-status-toolbar">
          <div className="agent-chat-mode-seg" role="group" aria-label="Agent surface">
            <button
              type="button"
              className="agent-chat-seg-btn active"
              title="Structured Chat pane with @file mentions"
            >
              Chat
            </button>
            <button
              type="button"
              className="agent-chat-seg-btn"
              title="Switch to interactive terminal TUI (for /login or raw CLI)"
              onClick={() => onSwitchSurface('terminal')}
            >
              <TerminalIcon size={11} />
              <span>CLI</span>
            </button>
          </div>
          {mirrorToStore && (
            <button
              type="button"
              className="agent-restart"
              title="Open Agent History"
              onClick={() => openAgentHistory(chatState?.historyId)}
            >
              History
            </button>
          )}
          <button
            type="button"
            className="agent-restart"
            title="Start a fresh chat thread"
            disabled={running || messages.length === 0}
            onClick={handleClear}
          >
            <Trash2 size={11} />
          </button>
          {toolbar}
        </div>
      </div>

      {/* Workspace context strip */}
      <div className="agent-chat-ctx-bar">
        <span className="agent-chat-ctx-cwd" title={indexedCwd || cwd || 'Active directory'}>
          <Folder size={12} />
          <span>{formatShortCwd(indexedCwd || cwd)}</span>
        </span>
        <span className="agent-chat-ctx-sep">·</span>
        <span className="agent-chat-ctx-files" title="Indexed workspace files available via @">
          {filesLoading && totalIndexed === 0
            ? 'Indexing files…'
            : `${totalIndexed.toLocaleString()} files`}
        </span>
        <button
          type="button"
          className="agent-chat-ctx-refresh"
          title="Refresh workspace file index"
          onClick={() => void fetchFiles(atTrigger?.query ?? '', true)}
        >
          <RefreshCw size={11} className={filesLoading ? 'agent-chat-spin' : ''} />
        </button>
        {!isLocal && execMode === 'local-bridge' && (
          <span className="agent-chat-ctx-note" title="Mentioned files are read over SFTP and attached automatically">
            @files auto-read via SFTP
          </span>
        )}
      </div>

      {/* Message timeline */}
      <div className="agent-chat-messages" ref={listRef} onScroll={onTimelineScroll}>
        {messages.length === 0 ? (
          <div className="agent-chat-empty">
            <div className="agent-chat-empty-badge">
              <Sparkles size={16} />
              <span>{label}</span>
            </div>
            <h3>Chat directly with {label}</h3>
            <p>
              Type <code>@</code> to reference any file or folder in{' '}
              <code>{formatShortCwd(indexedCwd || cwd)}</code>.
              {!isLocal && execMode === 'remote-native'
                ? ' Runs directly over SSH with native remote file access — no MCP bridge and zero shell history noise.'
                : !isLocal
                  ? ' Mentioned remote files are read cleanly over SFTP and passed straight to the agent.'
                  : ' Your agent runs directly in this folder with native file access.'}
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
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`agent-chat-msg agent-chat-msg--${msg.role}`}>
              <div className="agent-chat-msg-meta">
                <span className="agent-chat-msg-author">
                  {msg.role === 'user' ? 'You' : agentKindLabel(msg.kind ?? selectedKind)}
                </span>
                {msg.status === 'streaming' && (
                  <span className="agent-chat-msg-live">
                    <Loader2 size={11} className="agent-chat-spin" />
                    working…
                  </span>
                )}
                {msg.status === 'aborted' && (
                  <span className="agent-chat-msg-tag">stopped</span>
                )}
              </div>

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
                      {m.isDir ? <Folder size={11} /> : <FileCode2 size={11} />}
                      <span>@{m.path}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="agent-chat-msg-parts">
                {msg.parts.length === 0 && msg.status === 'streaming' && (
                  <div className="agent-chat-waiting">
                    <Loader2 size={13} className="agent-chat-spin" />
                    <span>Waiting for {agentKindLabel(msg.kind ?? selectedKind)}…</span>
                  </div>
                )}
                {msg.parts.map((part, idx) => {
                  if (part.type === 'text') {
                    return msg.role === 'user' ? (
                      <div key={idx} className="agent-chat-user-text">
                        {part.text}
                      </div>
                    ) : (
                      <MarkdownBlock key={idx} text={part.text} />
                    )
                  }
                  if (part.type === 'thinking') {
                    return <ThinkingBlock key={idx} text={part.text} done={part.done} />
                  }
                  if (part.type === 'tool') {
                    return <ToolCallCard key={part.callId} part={part} />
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
                              onClick={() => handleExecModeChange('local-bridge')}
                            >
                              Switch to Local MCP Bridge
                            </button>
                          )}
                          <button
                            type="button"
                            className="agent-chat-error-btn"
                            onClick={() => onSwitchSurface('terminal')}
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

      {/* Composer + @file autocomplete popover */}
      <div className="agent-chat-composer-wrap">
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
                {filesLoading ? 'Searching workspace…' : `No matching files for "${atTrigger.query}"`}
              </div>
            ) : (
              <div className="agent-chat-mention-list">
                {fileResults.map((entry, idx) => (
                  <button
                    key={`${entry.isDir ? 'd' : 'f'}:${entry.path}`}
                    type="button"
                    role="option"
                    aria-selected={idx === selectedFileIdx}
                    className={`agent-chat-mention-item${idx === selectedFileIdx ? ' is-selected' : ''}`}
                    onMouseEnter={() => setSelectedFileIdx(idx)}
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

        {mentions.length > 0 && (
          <div className="agent-chat-chips-row">
            {mentions.map((m) => (
              <span key={m.path} className="agent-chat-chip">
                {m.isDir ? <Folder size={11} /> : <FileCode2 size={11} />}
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

        <div className="agent-chat-input-box">
          <textarea
            ref={textareaRef}
            className="agent-chat-textarea"
            rows={1}
            disabled={hostClosed}
            placeholder={
              hostClosed
                ? 'Host disconnected…'
                : `Ask ${label}… type @ to mention files (Enter to send, Shift+Enter for newline)`
            }
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value, e.target.selectionStart)}
            onClick={(e) => {
              const target = e.currentTarget
              setAtTrigger(findActiveAtTrigger(target.value, target.selectionStart))
            }}
            onKeyDown={handleComposerKeyDown}
          />
          <div className="agent-chat-input-actions">
            <div className="agent-chat-input-left">
              <button
                type="button"
                className="agent-chat-icon-btn"
                title="Mention a workspace file (@)"
                disabled={hostClosed}
                onClick={handleOpenAtPicker}
              >
                <AtSign size={14} />
              </button>
              <button
                type="button"
                className={`agent-chat-icon-btn${inlineFiles ? ' is-active' : ''}`}
                title={
                  inlineFiles
                    ? 'Inline mode ON: @mentioned file contents will be attached directly in the prompt'
                    : 'Inline mode OFF: pass @file path references (auto-inlines via SFTP in Local MCP mode)'
                }
                onClick={() => setInlineFiles((v) => !v)}
              >
                <Paperclip size={13} />
              </button>
            </div>
            {running ? (
              <button
                type="button"
                className="agent-chat-send-btn is-stop"
                title="Stop current turn"
                onClick={handleStop}
              >
                <Square size={12} />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                className="agent-chat-send-btn"
                disabled={!draft.trim() || hostClosed}
                title="Send message (Enter)"
                onClick={() => void handleSend()}
              >
                <Send size={13} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
