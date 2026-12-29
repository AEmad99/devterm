import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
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
  FileCode2,
  FileText,
  Folder,
  History,
  Laptop,
  Maximize2,
  Minimize2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Slash,
  SquarePen,
  X
} from 'lucide-react'
import { MAX_CHAT_FILES, MAX_CHAT_IMAGES } from '@shared/types'
import { quickTitle } from '@shared/chat-title'
import { runsOnlyOnHost } from '../../store/custom-agents'
import type {
  AgentChatCatalog,
  AgentChatEvent,
  AgentChatFile,
  AgentChatImage,
  AgentChatMention,
  AgentChatMessage,
  AgentChatModelOption,
  AgentChatSlashCommand,
  AgentChatState,
  AgentEffort,
  AgentExecutionMode,
  AgentHistorySession,
  AgentKind,
  AgentSurfaceMode,
  WorkspaceFileEntry
} from '@shared/types'
import {
  getDefaultCommands,
  getDefaultEfforts,
  getDefaultModels,
  mergeCommands,
  mergeModels
} from '@shared/chat-catalog'
import { useSessions } from '../../store/sessions'
import { useSettings } from '../../store/settings'
import { toast } from '../../store/toasts'
import { agentKindLabel } from '../../lib/agent-ui'
import { formatRelativeTime, openAgentHistory } from '../../lib/agent-history-ui'
import { applyChatEventBatch, splitMentions } from '../../lib/chat-timeline'
import { attachChatImage, partitionImageFiles } from '../../lib/chat-images'
import { attachChatFile, filesToPaste, folderNames } from '../../lib/chat-files'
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
import { useDismiss } from '../../lib/use-dismiss'
import { ChatComposerMenu, type ComposerMenuItem } from './ChatComposerMenu'
import { ChatFiles } from './ChatFiles'
import { ChatImages } from './ChatImages'
import { ChatModelPicker } from './ChatModelPicker'
import { ChatMessageItem, PermissionCard } from './ChatTimeline'

interface QueuedPrompt {
  id: number
  text: string
  mentions: AgentChatMention[]
  images: AgentChatImage[]
  files: AgentChatFile[]
  /** Sent by interrupting the current reply, so it goes out even after a stop. */
  urgent?: boolean
  /** Sending failed once, so wait for the operator instead of retrying. */
  failed?: boolean
}

interface ComposerDraft {
  text: string
  mentions: AgentChatMention[]
  images: AgentChatImage[]
  files: AgentChatFile[]
  queue: QueuedPrompt[]
}

/** Unsent text per session, so switching between Chat and CLI does not lose it. */
const savedDrafts = new Map<string, ComposerDraft>()
let nextQueueId = 1

/** Handled by the composer itself, so they work even while a reply is streaming. */
const INSTANT_COMMANDS = new Set(['model', 'effort', 'cli', 'history', 'help', 'mention'])
/** Commands that send nothing to the agent, so attachments stay in the composer. */
const KEEPS_ATTACHMENTS = new Set([...INSTANT_COMMANDS, 'clear', 'compact'])

function formatShortCwd(cwd: string | undefined): string {
  if (!cwd) return 'workspace'
  const norm = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  const parts = norm.split('/').filter(Boolean)
  if (parts.length <= 2) return norm || '/'
  return `…/${parts.slice(-2).join('/')}`
}

/** Label for a queued message that has no text. */
function attachmentSummary(images: number, files: readonly AgentChatFile[]): string {
  const parts: string[] = []
  if (images > 0) parts.push(images === 1 ? 'Image' : `${images} images`)
  if (files.length > 0) parts.push(files.length === 1 ? files[0].name : `${files.length} files`)
  return parts.join(', ')
}

function toStandardEffort(level: string | undefined): AgentEffort | undefined {
  if (!level) return undefined
  const v = level.toLowerCase()
  if (v === 'low' || v === 'medium' || v === 'high' || v === 'max') return v
  if (v === 'xhigh') return 'max'
  if (v === 'minimal') return 'low'
  return undefined
}

function PopoverMenu({
  label,
  title,
  className,
  align,
  trigger,
  disabled,
  children
}: {
  label: string
  title: string
  className: string
  align: 'start' | 'end'
  trigger: ReactNode
  disabled?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(ref, open, close)
  return (
    <div className="agent-chat-menu-wrap" ref={ref}>
      <button
        type="button"
        className={`${className}${open ? ' is-open' : ''}`}
        title={title}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger}
      </button>
      {open && (
        <div className={`agent-chat-menu is-${align}`} role="menu" onClick={close}>
          {children}
        </div>
      )}
    </div>
  )
}

function MenuItem({
  icon,
  label,
  description,
  checked,
  disabled,
  onSelect
}: {
  icon: ReactNode
  label: string
  description?: string
  checked?: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      className="agent-chat-menu-item"
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="agent-chat-menu-icon">{icon}</span>
      <span className="agent-chat-menu-text">
        <span>{label}</span>
        {description && <small>{description}</small>}
      </span>
      {checked && <Check size={14} />}
    </button>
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
  const sessionConnectionId = useSessions(
    (s) => s.sessions.find((x) => x.id === sessionId)?.connectionId
  )
  const sessionHostname = useSessions(
    (s) => s.sessions.find((x) => x.id === sessionId)?.context?.hostname
  )
  const pendingLaunch = useSessions((s) => s.sessions.find((x) => x.id === sessionId)?.agentLaunch)
  const isLocal = (sessionKindOverride ?? sessionKindFromStore ?? 'remote') === 'local'
  const prefs = useSettings((s) => s.agentPreferences)
  const setAgentPreferences = useSettings((s) => s.setAgentPreferences)
  const persistAgentKind = useSettings((s) => s.setAgentKind)
  const setAgentUi = useSessions((s) => s.setAgentUi)
  const setAgentTask = useSessions((s) => s.setAgentTask)
  const setAgentHistoryId = useSessions((s) => s.setAgentHistoryId)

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
      : runsOnlyOnHost(selectedKind)
        ? 'remote-native'
        : (sessionAgentExecMode ??
          (prefs.remoteExecutionMode === 'local-bridge' ? 'local-bridge' : 'remote-native'))

  const [execMode, setExecMode] = useState<AgentExecutionMode>(resolvedExecMode)
  useEffect(() => {
    if (isLocal || selectedKind === 'devterm') {
      setExecMode('local-bridge')
    } else if (runsOnlyOnHost(selectedKind)) {
      setExecMode('remote-native')
    } else if (sessionAgentExecMode) {
      setExecMode(sessionAgentExecMode)
    }
  }, [isLocal, selectedKind, sessionAgentExecMode])

  const [chatState, setChatState] = useState<AgentChatState | null>(null)
  const [localNotices, setLocalNotices] = useState<AgentChatMessage[]>([])
  const [catalog, setCatalog] = useState<AgentChatCatalog | null>(null)
  const [commandsLoading, setCommandsLoading] = useState(true)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const [selectedModel, setSelectedModel] = useState('')
  const [selectedEffort, setSelectedEffort] = useState('')
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [threadMenuOpen, setThreadMenuOpen] = useState(false)
  const [threadQuery, setThreadQuery] = useState('')
  const [recentThreads, setRecentThreads] = useState<AgentHistorySession[]>([])
  const [loadingThreads, setLoadingThreads] = useState(false)
  const [showJumpBottom, setShowJumpBottom] = useState(false)

  const [draft, setDraft] = useState(() => savedDrafts.get(sessionId)?.text ?? '')
  const [mentions, setMentions] = useState<AgentChatMention[]>(
    () => savedDrafts.get(sessionId)?.mentions ?? []
  )
  const [images, setImages] = useState<AgentChatImage[]>(
    () => savedDrafts.get(sessionId)?.images ?? []
  )
  const [files, setFiles] = useState<AgentChatFile[]>(() => savedDrafts.get(sessionId)?.files ?? [])
  const [pendingImages, setPendingImages] = useState(0)
  const [pendingFiles, setPendingFiles] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [queue, setQueue] = useState<QueuedPrompt[]>(() => savedDrafts.get(sessionId)?.queue ?? [])
  const [flushing, setFlushing] = useState(false)
  const [inlineFiles, setInlineFiles] = useState(false)
  const [promptHistory, setPromptHistory] = useState<string[]>([])
  const [historyCursor, setHistoryCursor] = useState(-1)
  const [dragOver, setDragOver] = useState(false)

  // Active `@` or `/` query under the caret, and the highlighted menu row
  const [atTrigger, setAtTrigger] = useState<ActiveAtTrigger | null>(null)
  const [slashTrigger, setSlashTrigger] = useState<ActiveSlashTrigger | null>(null)
  const [menuIndex, setMenuIndex] = useState(0)
  const [fileResults, setFileResults] = useState<WorkspaceFileEntry[]>([])
  const [totalIndexed, setTotalIndexed] = useState(0)
  const [indexedCwd, setIndexedCwd] = useState<string | undefined>(cwd)
  const [filesLoading, setFilesLoading] = useState(false)

  const menuId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const paneRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const searchReqIdRef = useRef(0)
  const catalogReqIdRef = useRef(0)
  const pendingEventsRef = useRef<AgentChatEvent[]>([])
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    const attachments = mentions.length + images.length + files.length
    if (draft || attachments > 0 || queue.length > 0) {
      savedDrafts.set(sessionId, { text: draft, mentions, images, files, queue })
    } else {
      savedDrafts.delete(sessionId)
    }
  }, [sessionId, draft, mentions, images, files, queue])

  // Commands come from a quick file scan and models from slower CLI probes, so
  // each is applied as soon as it answers. Built-in commands never wait.
  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++catalogReqIdRef.current
      const isCurrent = () => catalogReqIdRef.current === reqId
      const opts = {
        sessionId,
        kind: selectedKind,
        sessionKind: isLocal ? ('local' as const) : ('remote' as const),
        executionMode: execMode,
        cwd,
        forceRefresh
      }
      if (forceRefresh) setRefreshingCatalog(true)
      setCommandsLoading(true)
      let modelsArrived = false
      const commands = window.devterm.agentChat
        // The full request below does any forced rescan.
        .getCatalog({ ...opts, commandsOnly: true, forceRefresh: false })
        .then((cat) => {
          if (isCurrent() && !modelsArrived) setCatalog(cat)
        })
        .catch(() => undefined)
        .finally(() => {
          if (isCurrent()) setCommandsLoading(false)
        })
      const models = window.devterm.agentChat
        .getCatalog(opts)
        .then((cat) => {
          if (!isCurrent()) return
          modelsArrived = true
          setCatalog(cat)
          setSelectedModel((cur) => cur || cat.model || '')
          setSelectedEffort((cur) => cur || cat.effort || '')
        })
        .catch((err: unknown) => {
          if (!isCurrent() || !forceRefresh) return
          toast(err instanceof Error ? err.message : 'Could not refresh models', 'err')
        })
      await Promise.all([commands, models])
      if (isCurrent()) setRefreshingCatalog(false)
    },
    [sessionId, selectedKind, isLocal, execMode, cwd]
  )

  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])

  // A catalog for the previous agent must not leak into the new one.
  const kindCatalog = catalog?.kind === selectedKind ? catalog : null

  const stateSeqRef = useRef(0)

  // Hydrate existing chat state and subscribe to live events with rAF delta batching
  useEffect(() => {
    let mounted = true
    const reqSeq = ++stateSeqRef.current
    const flushEvents = () => {
      rafRef.current = null
      const batch = pendingEventsRef.current
      if (batch.length === 0) return
      pendingEventsRef.current = []
      stateSeqRef.current += 1
      setChatState((prev) => applyChatEventBatch(prev, batch))
      for (let i = 0; i < batch.length; i++) {
        const ev = batch[i]
        if (ev.type === 'state' && ev.state.kind === selectedKindRef.current) {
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
        if (!mounted || !st || stateSeqRef.current !== reqSeq) return
        setChatState(st)
        if (st.kind !== selectedKindRef.current) return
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
    const base = kindCatalog?.models ?? getDefaultModels(selectedKind)
    return mergeModels(live, base)
  }, [chatState?.kind, chatState?.availableModels, selectedKind, kindCatalog?.models])

  const availableEfforts: string[] = useMemo(() => {
    if (chatState?.kind === selectedKind && chatState.availableEfforts?.length) {
      return chatState.availableEfforts
    }
    return kindCatalog?.efforts ?? getDefaultEfforts(selectedKind)
  }, [chatState?.kind, chatState?.availableEfforts, selectedKind, kindCatalog?.efforts])

  const availableCommands: AgentChatSlashCommand[] = useMemo(() => {
    const live = chatState?.kind === selectedKind ? (chatState.commands ?? []) : []
    const found = kindCatalog?.commands ?? []
    // File entries win: they carry the real description and scope.
    return mergeCommands(
      [...found.filter((c) => c.scope), ...live, ...found],
      getDefaultCommands(selectedKind)
    )
  }, [chatState?.kind, chatState?.commands, selectedKind, kindCatalog?.commands])

  const filteredCommands = useMemo(
    () => (slashTrigger ? filterSlashCommands(availableCommands, slashTrigger.query) : []),
    [availableCommands, slashTrigger]
  )

  useEffect(() => {
    setMenuIndex(0)
  }, [slashTrigger?.query, atTrigger?.query, fileResults])

  const menuItems: ComposerMenuItem[] = useMemo(() => {
    if (slashTrigger) {
      return filteredCommands.map((c) => ({
        id: c.name,
        label: `/${c.name}`,
        hint: c.argsHint,
        description: c.description,
        badge: c.scope
          ? `${c.scope === 'project' ? 'Project' : 'Personal'}${c.source === 'skill' ? ' skill' : ''}`
          : c.source === 'skill'
            ? 'Skill'
            : undefined
      }))
    }
    if (!atTrigger) return []
    return fileResults.map((f) => ({
      id: `${f.isDir ? 'd' : 'f'}:${f.path}`,
      label: f.name,
      icon: f.isDir ? <Folder size={14} /> : <FileCode2 size={14} />,
      description: f.dir
    }))
  }, [slashTrigger, atTrigger, filteredCommands, fileResults])
  const menuOpen = Boolean(slashTrigger || atTrigger)

  const closeMenu = useCallback(() => {
    setSlashTrigger(null)
    setAtTrigger(null)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!composerRef.current?.contains(e.target as Node)) closeMenu()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [menuOpen, closeMenu])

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

  const threadMenuRef = useRef<HTMLDivElement>(null)
  const closeThreadMenu = useCallback(() => setThreadMenuOpen(false), [])
  useDismiss(threadMenuRef, threadMenuOpen, closeThreadMenu)

  // Mirror active chat history id to the session store for session-restore.
  useEffect(() => {
    if (!mirrorToStore) return
    setAgentHistoryId(sessionId, chatState?.historyId)
  }, [mirrorToStore, sessionId, chatState?.historyId, setAgentHistoryId])

  const resumeChatById = useCallback(
    async (
      historyId: string,
      opts?: { kind?: AgentKind; executionMode?: AgentExecutionMode }
    ) => {
      try {
        const nextKind = opts?.kind ?? selectedKindRef.current
        const nextMode = opts?.executionMode ?? execMode
        stateSeqRef.current += 1
        const resumed = await window.devterm.agentChat.resume({
          sessionId,
          historyId,
          sessionKind: isLocal ? 'local' : 'remote',
          kind: nextKind,
          executionMode: nextMode,
          cwd,
          preferences: useSettings.getState().agentPreferences
        })
        setLocalNotices([])
        setQueue([])
        setChatState(resumed)
        selectedKindRef.current = resumed.kind
        setSelectedKind(resumed.kind)
        setExecMode(resumed.executionMode)
        if (resumed.model !== undefined) setSelectedModel(resumed.model)
        if (resumed.effort !== undefined) setSelectedEffort(resumed.effort)
        if (mirrorToStore) {
          setAgentUi(sessionId, {
            kind: resumed.kind,
            executionMode: runsOnlyOnHost(resumed.kind) ? undefined : resumed.executionMode
          })
          setAgentHistoryId(sessionId, resumed.historyId)
        }
        stickToBottomRef.current = true
        setShowJumpBottom(false)
        setThreadMenuOpen(false)
        textareaRef.current?.focus()
        return resumed
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not resume saved chat', 'err')
        return null
      }
    },
    [sessionId, isLocal, execMode, cwd, mirrorToStore, setAgentUi, setAgentHistoryId]
  )

  const refreshRecentThreads = useCallback(async (showLoading = false) => {
    if (showLoading) setLoadingThreads(true)
    try {
      const list = await window.devterm.agentHistory.list()
      setRecentThreads(list.slice(0, 60))
    } catch {
      setRecentThreads([])
    } finally {
      if (showLoading) setLoadingThreads(false)
    }
  }, [])

  const toggleThreadMenu = useCallback(() => {
    setThreadMenuOpen((open) => {
      const next = !open
      if (next) {
        setThreadQuery('')
        void refreshRecentThreads(true)
      }
      return next
    })
  }, [refreshRecentThreads])

  useEffect(() => {
    if (!threadMenuOpen) return
    return window.devterm.agentHistory.onChanged(() => {
      void refreshRecentThreads(false)
    })
  }, [threadMenuOpen, refreshRecentThreads])

  const { thisHostThreads, otherHostThreads } = useMemo(() => {
    const q = threadQuery.trim().toLowerCase()
    const filtered = q
      ? recentThreads.filter((s) =>
          [s.title, s.hostLabel, s.cwd ?? '', s.kind, s.preview ?? '']
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : recentThreads
    const isSameHost = (s: AgentHistorySession): boolean => {
      if (isLocal) return s.sessionKind === 'local'
      if (s.sessionKind !== 'remote') return false
      if (sessionConnectionId && s.connectionId === sessionConnectionId) return true
      if (
        sessionHostname &&
        (s.hostLabel === sessionHostname || s.hostLabel.endsWith(`@${sessionHostname}`))
      ) {
        return true
      }
      if (sessionTitle && s.hostLabel === sessionTitle) return true
      return false
    }
    const localOrSame: AgentHistorySession[] = []
    const others: AgentHistorySession[] = []
    for (const s of filtered) {
      if (isSameHost(s)) localOrSame.push(s)
      else others.push(s)
    }
    return {
      thisHostThreads: localOrSame.slice(0, 20),
      otherHostThreads: others.slice(0, 20)
    }
  }, [recentThreads, threadQuery, isLocal, sessionConnectionId, sessionHostname, sessionTitle])

  // Consume one-time resume / fresh / delegated / selection launch payloads
  // both on initial mount and whenever Agent History clicks Resume on a live pane.
  useEffect(() => {
    if (!mirrorToStore || !pendingLaunch) return
    const launch = useSessions.getState().consumeAgentLaunch(sessionId)
    if (!launch) return

    if (launch.requestId) {
      window.devterm.agent.ackDelegate({
        requestId: launch.requestId,
        sessionId,
        ok: true
      })
    }

    if (launch.freshSession) {
      setLocalNotices([])
      setQueue([])
      window.devterm.agentChat.clear(sessionId)
      setAgentHistoryId(sessionId, undefined)
      return
    }

    void (async () => {
      if (launch.resumeHistoryId) {
        const live = useSessions.getState().sessions.find((x) => x.id === sessionId)
        const targetKind = live?.agentKind ?? selectedKindRef.current
        const resumed = await resumeChatById(launch.resumeHistoryId, {
          kind: targetKind,
          executionMode: launch.executionMode
        })
        if (!resumed) return
      }
      if (!launch.prompt) return
      const nextState = await window.devterm.agentChat.send({
        sessionId,
        kind: selectedKindRef.current,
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
      setChatState(nextState)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, pendingLaunch])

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

  // A growing composer shrinks the timeline; keep its end in view.
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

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

  // Grow with the text; the CSS max-height caps it and starts scrolling.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    if (mirrorRef.current) mirrorRef.current.scrollTop = el.scrollTop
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

  /** Set the draft and put the caret back once React has rendered it. */
  const placeDraft = useCallback((text: string, cursor: number) => {
    setDraft(text)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(cursor, cursor)
    })
  }, [])

  const syncTriggers = (value: string, cursor: number) => {
    const nextAt = findActiveAtTrigger(value, cursor)
    setAtTrigger(nextAt)
    setSlashTrigger(nextAt ? null : findActiveSlashTrigger(value, cursor))
  }

  const addMentionEntry = useCallback(
    (entry: { path: string; isDir?: boolean }, trigger?: ActiveAtTrigger | null) => {
      setMentions((prev) =>
        prev.some((m) => m.path === entry.path)
          ? prev
          : [...prev, { path: entry.path, isDir: entry.isDir }]
      )
      setAtTrigger(null)
      if (trigger) {
        const { nextText, nextCursor } = insertMentionAtTrigger(draft, trigger, entry.path)
        placeDraft(nextText, nextCursor)
      } else if (!draft.includes(`@${entry.path}`)) {
        const sep = draft.length > 0 && !/\s$/.test(draft) ? ' ' : ''
        const next = `${draft}${sep}@${entry.path} `
        placeDraft(next, next.length)
      }
    },
    [draft, placeDraft]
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

  /** Type `/` or `@` for the operator, from the + menu. */
  const openPicker = useCallback(
    (kindOfPicker: '/' | '@') => {
      setModelPickerOpen(false)
      if (kindOfPicker === '/') {
        const end = draft.startsWith('/') ? (draft.match(/^\/\S*/)?.[0].length ?? 1) : 1
        const next = draft.startsWith('/') ? draft : `/${draft}`
        setAtTrigger(null)
        setSlashTrigger({ start: 0, end, query: next.slice(1, end) })
        placeDraft(next, end)
        return
      }
      const cursor = textareaRef.current?.selectionStart ?? draft.length
      const before = draft.slice(0, cursor)
      const insert = before.length > 0 && !/[\s([{"'`]$/.test(before) ? ' @' : '@'
      const nextCursor = cursor + insert.length
      setSlashTrigger(null)
      setAtTrigger({ start: nextCursor - 1, end: nextCursor, query: '' })
      placeDraft(`${before}${insert}${draft.slice(cursor)}`, nextCursor)
    },
    [draft, placeDraft]
  )

  const handleClear = useCallback(() => {
    setLocalNotices([])
    setQueue([])
    window.devterm.agentChat.clear(sessionId)
  }, [sessionId])

  /** Run a command the composer owns. Returns false when the agent should get it. */
  const runClientSlash = useCallback(
    async (name: string, args: string): Promise<boolean> => {
      switch (name) {
        case 'clear':
          handleClear()
          return true
        case 'cli':
          onSwitchSurface('terminal')
          return true
        case 'history':
          openAgentHistory(chatState?.historyId)
          return true
        case 'mention':
          setSlashTrigger(null)
          setAtTrigger({ start: 0, end: 1, query: '' })
          placeDraft('@', 1)
          return true
        case 'model':
          if (args) await handleSelectModel(args)
          else setModelPickerOpen(true)
          return true
        case 'effort':
          if (args) await handleSelectEffort(args)
          else setModelPickerOpen(true)
          return true
        case 'compact': {
          const res = await window.devterm.agentChat.compact(sessionId)
          // Only Pi compacts directly; for the rest the agent gets a prompt.
          if (res.ok) pushNotice('Context compacted.')
          return res.ok
        }
        case 'help': {
          const lines = availableCommands.map(
            (c) => `- \`/${c.name}${c.argsHint ? ` ${c.argsHint}` : ''}\` — ${c.description}`
          )
          pushNotice(`**Commands for ${agentKindLabel(selectedKind)}**\n\n${lines.join('\n')}`)
          return true
        }
        default:
          return false
      }
    },
    [
      handleClear,
      onSwitchSurface,
      chatState?.historyId,
      placeDraft,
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
    // Deleting `@path` from the text also detaches the file.
    setMentions((prev) => {
      const kept = prev.filter((m) => value.includes(`@${m.path}`) || !draft.includes(`@${m.path}`))
      return kept.length === prev.length ? prev : kept
    })
    syncTriggers(value, cursor)
  }

  const handleKindChange = (next: AgentKind) => {
    // Models and effort levels belong to one agent, so start from its defaults.
    setSelectedModel('')
    setSelectedEffort('')
    void window.devterm.agentChat.setModel(sessionId, '', next).catch(() => undefined)
    void window.devterm.agentChat.setEffort(sessionId, '', next).catch(() => undefined)
    selectedKindRef.current = next
    setSelectedKind(next)
    persistAgentKind(next)
    if (mirrorToStore) setAgentUi(sessionId, { kind: next })
    if (next === 'devterm') setExecMode('local-bridge')
    else if (!isLocal && runsOnlyOnHost(selectedKind) && !runsOnlyOnHost(next)) {
      setExecMode(
        sessionAgentExecMode ??
          (prefs.remoteExecutionMode === 'local-bridge' ? 'local-bridge' : 'remote-native')
      )
    }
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

  const stopReply = useCallback(() => {
    void window.devterm.agentChat.abort(sessionId).catch((err: unknown) => {
      toast(err instanceof Error ? err.message : 'Could not stop the agent', 'err')
    })
  }, [sessionId])

  // Escape stops the reply from anywhere in this pane, not only the text box.
  // Clicking plain text focuses nothing, so remember where the last click was.
  const menuOpenRef = useRef(menuOpen)
  menuOpenRef.current = menuOpen
  const lastUsedRef = useRef(false)
  useEffect(() => {
    const track = (e: Event) => {
      lastUsedRef.current = Boolean(paneRef.current?.contains(e.target as Node))
    }
    document.addEventListener('pointerdown', track, true)
    document.addEventListener('focusin', track, true)
    return () => {
      document.removeEventListener('pointerdown', track, true)
      document.removeEventListener('focusin', track, true)
    }
  }, [])
  useEffect(() => {
    if (!active || !running) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || e.isComposing) return
      const pane = paneRef.current
      const inPane =
        pane?.contains(e.target as Node) || (e.target === document.body && lastUsedRef.current)
      if (!pane || !inPane) return
      // An open menu takes the first Escape.
      if (menuOpenRef.current || pane.querySelector('[aria-haspopup][aria-expanded="true"]')) return
      e.preventDefault()
      e.stopPropagation()
      stopReply()
    }
    // Capture, so it runs before the app uses Escape to leave focus or zen mode.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, running, stopReply])

  const addImages = useCallback(
    async (picked: File[]) => {
      if (hostClosed || picked.length === 0) return
      const room = Math.max(0, MAX_CHAT_IMAGES - images.length - pendingImages)
      if (picked.length > room) toast(`A message can have up to ${MAX_CHAT_IMAGES} images`, 'err')
      const batch = picked.slice(0, room)
      setPendingImages((n) => n + batch.length)
      textareaRef.current?.focus()
      // One at a time: decoding several large screenshots at once uses a lot of memory.
      for (const file of batch) {
        try {
          const image = await attachChatImage(file)
          setImages((prev) => [...prev, image])
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Could not attach the image', 'err')
        } finally {
          setPendingImages((n) => n - 1)
        }
      }
    },
    [hostClosed, images.length, pendingImages]
  )

  const addFiles = useCallback(
    async (picked: File[], folders: ReadonlySet<string>) => {
      if (hostClosed || picked.length === 0) return
      const room = Math.max(0, MAX_CHAT_FILES - files.length - pendingFiles)
      if (picked.length > room) toast(`A message can have up to ${MAX_CHAT_FILES} files`, 'err')
      const batch = picked.slice(0, room)
      setPendingFiles((n) => n + batch.length)
      textareaRef.current?.focus()
      for (const file of batch) {
        try {
          const added = await attachChatFile(file, {
            inPlace: isLocal,
            isDir: folders.has(file.name)
          })
          setFiles((prev) => (prev.some((f) => f.id === added.id) ? prev : [...prev, added]))
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Could not attach the file', 'err')
        } finally {
          setPendingFiles((n) => n - 1)
        }
      }
    },
    [hostClosed, files.length, pendingFiles, isLocal]
  )

  /** Attach whatever was picked, dropped, or pasted. */
  const attach = useCallback(
    (picked: File[], folders: ReadonlySet<string> = new Set()) => {
      const { images: pictures, others } = partitionImageFiles(picked)
      void addImages(pictures)
      void addFiles(others, folders)
    },
    [addImages, addFiles]
  )

  /** Run or send one prompt now. Returns false when it could not be sent. */
  const dispatch = useCallback(
    async (
      text: string,
      attached: AgentChatMention[],
      attachedImages: AgentChatImage[],
      attachedFiles: AgentChatFile[]
    ): Promise<boolean> => {
      const command = parseSubmittedSlashCommand(text)
      if (command && (await runClientSlash(command.name, command.args))) return true

      const combined = [...attached]
      for (const path of extractInlineMentions(text)) {
        if (!combined.some((m) => m.path === path)) combined.push({ path })
      }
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
          images: attachedImages,
          files: attachedFiles,
          preferences: prefs,
          model: selectedModel || undefined,
          effort: toStandardEffort(selectedEffort),
          reasoningEffort: selectedEffort || undefined,
          title: sessionTitle,
          browserTools: prefs.browserTools !== false,
          inlineMentions: inlineFiles
        })
        setChatState(nextState)
        return true
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to send message', 'err')
        return false
      }
    },
    [
      runClientSlash,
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

  const handleSend = useCallback(
    async (override?: string, interrupt = false) => {
      const text = (override ?? draft).trim()
      const command = parseSubmittedSlashCommand(text)
      const keepAttachments = Boolean(command && KEEPS_ATTACHMENTS.has(command.name))
      const attachedImages = keepAttachments ? [] : images
      const attachedFiles = keepAttachments ? [] : files
      if ((!text && attachedImages.length + attachedFiles.length === 0) || hostClosed) return
      if (pendingImages + pendingFiles > 0 && !keepAttachments) return
      const attached = mentions
      if (text) setPromptHistory((prev) => [text, ...prev.filter((p) => p !== text)].slice(0, 40))
      setHistoryCursor(-1)
      setDraft('')
      setMentions([])
      if (!keepAttachments) {
        setImages([])
        setFiles([])
      }
      setExpanded(false)
      closeMenu()
      setModelPickerOpen(false)
      // The send button may be about to disable itself and drop focus.
      textareaRef.current?.focus()

      if ((running || flushing) && !(command && INSTANT_COMMANDS.has(command.name))) {
        const item: QueuedPrompt = {
          id: nextQueueId++,
          text,
          mentions: attached,
          images: attachedImages,
          files: attachedFiles,
          urgent: interrupt
        }
        setQueue((prev) => (interrupt ? [item, ...prev] : [...prev, item]))
        if (interrupt) stopReply()
        return
      }
      if (!(await dispatch(text, attached, attachedImages, attachedFiles))) {
        // Give the text back unless something new was typed meanwhile.
        setDraft((cur) => cur || text)
        setMentions((cur) => (cur.length > 0 ? cur : attached))
        setImages((cur) => (cur.length > 0 || keepAttachments ? cur : attachedImages))
        setFiles((cur) => (cur.length > 0 || keepAttachments ? cur : attachedFiles))
      }
    },
    [
      draft,
      hostClosed,
      mentions,
      images,
      files,
      pendingImages,
      pendingFiles,
      closeMenu,
      running,
      flushing,
      dispatch,
      stopReply
    ]
  )

  const sendQueued = useCallback(
    async (item: QueuedPrompt) => {
      setFlushing(true)
      setQueue((prev) => prev.filter((q) => q.id !== item.id))
      const ok = await dispatch(item.text, item.mentions, item.images, item.files)
      if (!ok) setQueue((prev) => [{ ...item, failed: true }, ...prev])
      setFlushing(false)
    },
    [dispatch]
  )

  /** Send a queued prompt ahead of the rest, stopping the current reply if there is one. */
  const sendQueuedNow = useCallback(
    (item: QueuedPrompt) => {
      if (!running) {
        void sendQueued(item)
        return
      }
      setQueue((prev) => [
        { ...item, urgent: true, failed: false },
        ...prev.filter((q) => q.id !== item.id)
      ])
      stopReply()
      textareaRef.current?.focus()
    },
    [running, sendQueued, stopReply]
  )

  // Send the next queued prompt once a turn finishes cleanly. After Stop or an
  // error the queue waits for the operator.
  const lastStatus = chatState?.messages[chatState.messages.length - 1]?.status
  useEffect(() => {
    const next = queue[0]
    if (!next || next.failed || running || flushing || hostClosed) return
    if (!next.urgent && (lastStatus === 'aborted' || lastStatus === 'error')) return
    void sendQueued(next)
  }, [queue, running, flushing, hostClosed, lastStatus, sendQueued])

  const pickCommand = useCallback(
    (cmd: AgentChatSlashCommand, run: boolean) => {
      const trigger = slashTrigger
      if (!trigger) return
      const isWholeDraft = !draft.slice(0, trigger.start).trim() && !draft.slice(trigger.end).trim()
      const typedInFull = trigger.query.toLowerCase() === cmd.name.toLowerCase()
      const needsArgs = Boolean(cmd.argsHint?.trim().startsWith('<'))
      // Composer commands run at once. Prompts for the agent are filled in
      // first, so a stray Enter cannot start a turn.
      if (run && isWholeDraft && !needsArgs && (cmd.source === 'builtin' || typedInFull)) {
        void handleSend(`/${cmd.name}`)
        return
      }
      const { nextText, nextCursor } = insertSlashCommand(draft, trigger, cmd.name)
      setSlashTrigger(null)
      placeDraft(nextText, nextCursor)
    },
    [draft, slashTrigger, handleSend, placeDraft]
  )

  const pickMenuItem = (index: number, run = true) => {
    if (slashTrigger) {
      const cmd = filteredCommands[index]
      if (cmd) pickCommand(cmd, run)
    } else if (atTrigger) {
      const file = fileResults[index]
      if (file) addMentionEntry(file, atTrigger)
    }
  }

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter confirms an IME candidate; it must not send.
    if (e.nativeEvent.isComposing) return

    if (menuOpen && e.key === 'Escape') {
      e.preventDefault()
      closeMenu()
      return
    }
    if (menuOpen && menuItems.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const step = e.key === 'ArrowDown' ? 1 : -1
        setMenuIndex((i) => (i + step + menuItems.length) % menuItems.length)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        pickMenuItem(menuIndex, e.key === 'Enter')
        return
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend(undefined, e.ctrlKey || e.metaKey)
      return
    }

    // Walk back through sent prompts while the composer holds nothing new.
    const recalling = historyCursor >= 0 && draft === promptHistory[historyCursor]
    if (e.key === 'ArrowUp' && (!draft || recalling) && promptHistory.length > 0) {
      e.preventDefault()
      const idx = Math.min(historyCursor + 1, promptHistory.length - 1)
      setHistoryCursor(idx)
      placeDraft(promptHistory[idx], promptHistory[idx].length)
    } else if (e.key === 'ArrowDown' && recalling) {
      e.preventDefault()
      const idx = historyCursor - 1
      const text = idx >= 0 ? promptHistory[idx] : ''
      setHistoryCursor(idx)
      placeDraft(text, text.length)
    }
  }

  const handlePaste = useCallback(
    (e: Pick<ClipboardEvent, 'clipboardData' | 'preventDefault'>) => {
      if (!e.clipboardData) return
      const pasted = filesToPaste(
        [...e.clipboardData.files],
        e.clipboardData.getData('text/plain'),
        window.devterm.agentChat.pathForFile
      )
      if (pasted.length === 0) return
      e.preventDefault()
      attach(pasted, folderNames(e.clipboardData))
    },
    [attach]
  )

  // A click on plain text in the pane focuses nothing, so a paste after it
  // reaches only the document.
  useEffect(() => {
    if (!active) return
    const onPaste = (e: globalThis.ClipboardEvent) => {
      if (e.target === document.body && lastUsedRef.current) handlePaste(e)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [active, handlePaste])

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    if (hostClosed) return
    if (e.dataTransfer.files.length > 0) {
      attach([...e.dataTransfer.files], folderNames(e.dataTransfer))
      return
    }
    const raw =
      e.dataTransfer.getData('application/x-devterm-path') || e.dataTransfer.getData('text/plain')
    const cleaned = raw.trim().replace(/^@/, '')
    if (cleaned) addMentionEntry({ path: cleaned })
  }

  const label = agentKindLabel(selectedKind)
  const folder = formatShortCwd(indexedCwd || cwd)
  const firstUser = allMessages.find((m) => m.role === 'user')
  const firstPrompt = firstUser?.parts[0]
  const title =
    chatState?.title ??
    (firstPrompt?.type === 'text'
      ? quickTitle(firstPrompt.text, firstUser?.files?.[0]?.name)
      : 'New chat')
  const isEmpty = allMessages.length === 0
  const attaching = pendingImages + pendingFiles > 0
  const hasContent = Boolean(draft.trim()) || images.length + files.length > 0
  const canSend = hasContent && !attaching && !hostClosed
  const segments = splitMentions(
    draft,
    mentions.map((m) => m.path)
  )

  return (
    <div
      ref={paneRef}
      className={`agent-pane agent-chat-pane${active ? '' : ' is-inactive'}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(!hostClosed)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
      }}
      onDrop={handleDrop}
      onPaste={handlePaste}
    >
      <header className="agent-chat-header">
        <div className="agent-chat-title">
          {hostClosed && <span className="agent-chat-down">Disconnected</span>}
          <span className="agent-chat-crumb">{folder}</span>
          <span className="agent-chat-crumb-sep">/</span>
          <div className="agent-chat-thread-wrap" ref={threadMenuRef}>
            <button
              type="button"
              className={`agent-chat-thread-btn${threadMenuOpen ? ' is-open' : ''}`}
              title={`${title} — click to switch or continue a previous chat`}
              aria-haspopup="menu"
              aria-expanded={threadMenuOpen}
              disabled={running}
              onClick={toggleThreadMenu}
            >
              <span className="agent-chat-thread">{title}</span>
              <ChevronDown size={13} className="agent-chat-thread-caret" />
            </button>
            {threadMenuOpen && (
              <div className="agent-chat-thread-menu" role="menu">
                <div className="agent-chat-thread-menu-head">
                  <span>Previous chats</span>
                  <div className="agent-chat-thread-menu-actions">
                    {!isEmpty && (
                      <button
                        type="button"
                        className="agent-chat-thread-menu-all"
                        onClick={() => {
                          setThreadMenuOpen(false)
                          handleClear()
                        }}
                      >
                        New chat
                      </button>
                    )}
                    <button
                      type="button"
                      className="agent-chat-thread-menu-all"
                      onClick={() => {
                        setThreadMenuOpen(false)
                        openAgentHistory()
                      }}
                    >
                      All history
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  autoFocus
                  className="agent-chat-thread-search"
                  placeholder="Filter by title, host, folder, or agent…"
                  value={threadQuery}
                  onChange={(e) => setThreadQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      setThreadMenuOpen(false)
                    }
                  }}
                />
                {loadingThreads ? (
                  <div className="agent-chat-thread-menu-empty">Loading chats…</div>
                ) : thisHostThreads.length === 0 && otherHostThreads.length === 0 ? (
                  <div className="agent-chat-thread-menu-empty">
                    {threadQuery.trim()
                      ? 'No matching chats.'
                      : 'No saved chats yet. Start chatting and your history will appear here.'}
                  </div>
                ) : (
                  <div className="agent-chat-thread-menu-list">
                    {[
                      {
                        label: isLocal ? 'This computer' : 'This host',
                        items: thisHostThreads
                      },
                      {
                        label: 'Other hosts',
                        items: otherHostThreads
                      }
                    ]
                      .filter((g) => g.items.length > 0)
                      .map((group) => (
                        <div key={group.label}>
                          {(thisHostThreads.length > 0 && otherHostThreads.length > 0) && (
                            <div className="agent-chat-thread-group-label">{group.label}</div>
                          )}
                          {group.items.map((s) => {
                            const isCurrent = chatState?.historyId === s.id
                            return (
                              <button
                                key={s.id}
                                type="button"
                                role="menuitem"
                                className={`agent-chat-thread-row${isCurrent ? ' is-active' : ''}`}
                                onClick={() => void resumeChatById(s.id, { kind: s.kind })}
                              >
                                <span className="agent-chat-thread-row-icon">
                                  {s.sessionKind === 'local' ? (
                                    <Laptop size={13} />
                                  ) : (
                                    <Server size={13} />
                                  )}
                                </span>
                                <span className="agent-chat-thread-row-body">
                                  <span className="agent-chat-thread-row-title">{s.title}</span>
                                  <span className="agent-chat-thread-row-meta">
                                    <span>{s.sessionKind === 'local' ? 'local' : s.hostLabel}</span>
                                    <span>·</span>
                                    <span>{s.kind}</span>
                                    <span>·</span>
                                    <span>{formatRelativeTime(s.updatedAt)}</span>
                                  </span>
                                  {s.preview && (
                                    <span className="agent-chat-thread-row-preview">
                                      {s.preview}
                                    </span>
                                  )}
                                </span>
                                {isCurrent && (
                                  <Check size={13} className="agent-chat-thread-row-check" />
                                )}
                              </button>
                            )
                          })}
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="agent-chat-header-actions">
          <div className="agent-chat-mode-seg" role="group" aria-label="Agent surface">
            <button type="button" className="agent-chat-seg-btn active" aria-pressed="true">
              Chat
            </button>
            <button
              type="button"
              className="agent-chat-seg-btn"
              aria-pressed="false"
              title="Switch to the agent's own terminal interface"
              onClick={handleSwitchCli}
            >
              CLI
            </button>
          </div>
          {mirrorToStore && (
            <button
              type="button"
              className="agent-chat-icon-btn"
              title="Agent History"
              aria-label="Open Agent History"
              onClick={() => openAgentHistory()}
            >
              <History size={15} />
            </button>
          )}
          <button
            type="button"
            className="agent-chat-icon-btn"
            title="New chat (/clear)"
            aria-label="New chat"
            disabled={running || isEmpty}
            onClick={handleClear}
          >
            <SquarePen size={15} />
          </button>
          {toolbar}
        </div>
      </header>

      <div className="agent-chat-messages" ref={listRef} onScroll={onTimelineScroll}>
        <div className="agent-chat-column">
          {allMessages.map((msg) => (
            <ChatMessageItem
              key={msg.id}
              msg={msg}
              isLocal={isLocal}
              execMode={execMode}
              onSwitchLocalBridge={handleSwitchLocalBridge}
              onSwitchCli={handleSwitchCli}
            />
          ))}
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

      <div className="agent-chat-composer-outer">
        {showJumpBottom && !isEmpty && (
          <button type="button" className="agent-chat-jump" onClick={scrollToLatest}>
            <ChevronDown size={14} />
            Scroll to end
          </button>
        )}
        <div className="agent-chat-composer" ref={composerRef}>
          {queue.length > 0 && (
            <ul className="agent-chat-queue" aria-label="Queued messages">
              {queue.map((item) => (
                <li key={item.id}>
                  {item.images.length > 0 && (
                    <img className="agent-chat-queue-thumb" src={item.images[0].thumb} alt="" />
                  )}
                  <span title={item.text}>
                    {item.text || attachmentSummary(item.images.length, item.files)}
                  </span>
                  <button
                    type="button"
                    className="agent-chat-btn is-ghost"
                    title={running ? 'Stop the reply and send this message now' : undefined}
                    disabled={hostClosed || flushing}
                    onClick={() => sendQueuedNow(item)}
                  >
                    Send now
                  </button>
                  <button
                    type="button"
                    className="agent-chat-icon-btn"
                    title="Edit"
                    aria-label="Edit queued message"
                    disabled={hasContent || attaching}
                    onClick={() => {
                      setQueue((prev) => prev.filter((q) => q.id !== item.id))
                      setMentions(item.mentions)
                      setImages(item.images)
                      setFiles(item.files)
                      placeDraft(item.text, item.text.length)
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="agent-chat-icon-btn"
                    title="Remove"
                    aria-label="Remove queued message"
                    onClick={() => setQueue((prev) => prev.filter((q) => q.id !== item.id))}
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="agent-chat-composer-stack">
            {menuOpen && (
              <ChatComposerMenu
                listId={menuId}
                label={slashTrigger ? 'Slash commands' : 'Workspace files'}
                items={menuItems}
                activeIndex={menuIndex}
                loadingText={
                  slashTrigger
                    ? commandsLoading
                      ? 'Looking for your own commands and skills...'
                      : undefined
                    : filesLoading && menuItems.length === 0
                      ? 'Searching files...'
                      : undefined
                }
                emptyText={slashTrigger ? 'No matching command.' : 'No matching files or folders.'}
                onHighlight={setMenuIndex}
                onSelect={pickMenuItem}
              />
            )}

            <div className={`agent-chat-composer-card${expanded ? ' is-expanded' : ''}`}>
              <ChatImages
                images={images}
                pending={pendingImages}
                onRemove={(id) => {
                  setImages((prev) => prev.filter((i) => i.id !== id))
                  textareaRef.current?.focus()
                }}
              />
              <ChatFiles
                files={files}
                pending={pendingFiles}
                onRemove={(id) => {
                  setFiles((prev) => prev.filter((f) => f.id !== id))
                  textareaRef.current?.focus()
                }}
              />
              <div className="agent-chat-editor">
                {/* Paints chips behind the transparent textarea; same text, same wrapping. */}
                <div ref={mirrorRef} className="agent-chat-mirror" aria-hidden="true">
                  {segments.map((s, i) =>
                    s.mention ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>
                  )}
                </div>
                <textarea
                  ref={textareaRef}
                  className="agent-chat-textarea"
                  rows={2}
                  disabled={hostClosed}
                  aria-label={`Message ${label}`}
                  aria-autocomplete="list"
                  aria-controls={menuOpen ? menuId : undefined}
                  aria-activedescendant={
                    menuOpen && menuItems.length > 0 ? `${menuId}-${menuIndex}` : undefined
                  }
                  placeholder={hostClosed ? 'Host disconnected' : 'Ask anything'}
                  value={draft}
                  onChange={(e) => handleDraftChange(e.target.value, e.target.selectionStart)}
                  onClick={(e) => syncTriggers(draft, e.currentTarget.selectionStart)}
                  onScroll={(e) => {
                    if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop
                  }}
                  onKeyDown={handleComposerKeyDown}
                />
              </div>

              <div className="agent-chat-controls">
                <div className="agent-chat-controls-start">
                  <PopoverMenu
                    label="Add to message"
                    title="Add files, images, or commands"
                    className="agent-chat-icon-btn"
                    align="start"
                    disabled={hostClosed}
                    trigger={<Plus size={17} />}
                  >
                    <MenuItem
                      icon={<Paperclip size={15} />}
                      label="Upload files or images"
                      description="Or paste them, or drop them in the chat"
                      onSelect={() => fileInputRef.current?.click()}
                    />
                    <MenuItem
                      icon={<AtSign size={15} />}
                      label={isLocal ? 'Mention a project file' : 'Mention a file on the host'}
                      onSelect={() => openPicker('@')}
                    />
                    <MenuItem
                      icon={<Slash size={15} />}
                      label="Use a command"
                      onSelect={() => openPicker('/')}
                    />
                    <MenuItem
                      icon={<FileText size={15} />}
                      label="Send contents of mentioned files"
                      description="Adds the text of each @ file"
                      checked={inlineFiles}
                      onSelect={() => setInlineFiles((v) => !v)}
                    />
                  </PopoverMenu>
                  <button
                    type="button"
                    className="agent-chat-icon-btn"
                    title={expanded ? 'Smaller text box' : 'Larger text box'}
                    aria-label="Larger text box"
                    aria-pressed={expanded}
                    disabled={hostClosed}
                    onClick={() => {
                      setExpanded((v) => !v)
                      textareaRef.current?.focus()
                    }}
                  >
                    {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      attach([...(e.target.files ?? [])])
                      // Lets the same file be picked again after removing it.
                      e.target.value = ''
                    }}
                  />
                </div>

                <div className="agent-chat-controls-end">
                  <ChatModelPicker
                    open={modelPickerOpen}
                    onOpenChange={setModelPickerOpen}
                    kind={selectedKind}
                    onSelectKind={handleKindChange}
                    kindLocked={running}
                    models={availableModels}
                    efforts={availableEfforts}
                    selectedModel={selectedModel}
                    selectedEffort={selectedEffort}
                    onSelectModel={(m) => void handleSelectModel(m)}
                    onSelectEffort={(e) => void handleSelectEffort(e)}
                    onRefreshModels={() => void loadCatalog(true)}
                    refreshingModels={refreshingCatalog}
                    disabled={hostClosed}
                  />
                  {running && (
                    <button
                      type="button"
                      className="agent-chat-send is-stop"
                      title="Stop (Esc)"
                      aria-label="Stop"
                      onClick={stopReply}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <rect x="2" y="2" width="8" height="8" rx="1.5" fill="currentColor" />
                      </svg>
                    </button>
                  )}
                  {running && hasContent && (
                    <button
                      type="button"
                      className="agent-chat-btn is-ghost"
                      title="Stop the reply and send now (Ctrl+Enter)"
                      disabled={!canSend}
                      onClick={() => void handleSend(undefined, true)}
                    >
                      Send now
                    </button>
                  )}
                  {(!running || hasContent) && (
                    <button
                      type="button"
                      className="agent-chat-send"
                      disabled={!canSend}
                      title={running ? 'Queue message (Enter)' : 'Send (Enter)'}
                      aria-label={running ? 'Queue message' : 'Send message'}
                      onClick={() => void handleSend()}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 14 14"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="agent-chat-strip">
            {!isLocal && (
              <PopoverMenu
                label="Where the agent runs"
                title="Where the agent runs"
                className="agent-chat-strip-btn"
                align="start"
                disabled={running}
                trigger={
                  <>
                    {execMode === 'remote-native' ? <Server size={13} /> : <Laptop size={13} />}
                    <span>{execMode === 'remote-native' ? 'On the host' : 'This computer'}</span>
                    <ChevronDown size={12} />
                  </>
                }
              >
                <MenuItem
                  icon={<Server size={15} />}
                  label="On the host"
                  description={
                    selectedKind === 'devterm'
                      ? 'Not available for DevTerm Agent'
                      : `Uses the ${label} CLI installed there`
                  }
                  checked={execMode === 'remote-native'}
                  disabled={selectedKind === 'devterm'}
                  onSelect={() => handleExecModeChange('remote-native')}
                />
                <MenuItem
                  icon={<Laptop size={15} />}
                  label="This computer"
                  description={
                    runsOnlyOnHost(selectedKind)
                      ? 'Needs DevTerm tools arguments in Settings'
                      : 'Reaches the host through DevTerm'
                  }
                  checked={execMode === 'local-bridge'}
                  disabled={runsOnlyOnHost(selectedKind)}
                  onSelect={() => handleExecModeChange('local-bridge')}
                />
              </PopoverMenu>
            )}
            <button
              type="button"
              className="agent-chat-strip-btn is-folder"
              title={`${indexedCwd || cwd || 'Active folder'}\nClick to refresh the file list`}
              onClick={() => void fetchFiles(atTrigger?.query ?? '', true)}
            >
              {filesLoading ? (
                <RefreshCw size={13} className="agent-chat-spin" />
              ) : (
                <Folder size={13} />
              )}
              <span>{folder}</span>
            </button>
            <span className={`agent-chat-strip-count${running ? ' is-hint' : ''}`}>
              {running
                ? 'Esc to stop'
                : totalIndexed > 0 && `${totalIndexed.toLocaleString()} files`}
            </span>
          </div>
        </div>
      </div>

      {dragOver && (
        <div className="agent-chat-dropzone">
          <span>Drop to add to your message</span>
        </div>
      )}
    </div>
  )
}
