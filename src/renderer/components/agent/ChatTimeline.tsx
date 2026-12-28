import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react'
import {
  AppWindow,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Eye,
  FileCode2,
  Folder,
  Globe,
  Hammer,
  Search,
  ShieldAlert,
  SquarePen,
  Terminal as TerminalIcon,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import type {
  AgentChatMessage,
  AgentChatPart,
  AgentChatPermissionRequest,
  AgentExecutionMode
} from '@shared/types'
import { renderMarkdownToSafeHtmlCached } from '../../lib/markdown-preview'
import { copyText } from '../../lib/clipboard'
import { highlightCodeElement } from '../../lib/code-highlight'
import {
  describeTool,
  foldFinishedTurn,
  formatDuration,
  groupMessageParts,
  splitMentions,
  splitStreamingMarkdown,
  summarizeWork,
  thoughtPreview,
  toolAction,
  workRows,
  type TimelineBlock,
  type ToolAction,
  type ToolPart,
  type WorkItem
} from '../../lib/chat-timeline'
import { toast } from '../../store/toasts'
import { ChatFiles } from './ChatFiles'
import { ChatImages } from './ChatImages'

const ACTION_ICONS: Record<ToolAction, LucideIcon> = {
  read: Eye,
  edit: SquarePen,
  command: TerminalIcon,
  browser: AppWindow,
  web: Globe,
  'code-search': Search,
  'file-search': Search,
  agent: Bot,
  other: Wrench
}

const clock = (ts: number) =>
  new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      className="agent-chat-meta-btn"
      title={copied ? 'Copied' : label}
      aria-label={label}
      onClick={async () => {
        if (await copyText(text)) setCopied(true)
        else toast('Copy failed', 'err')
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
}

/** Wrap each rendered `<pre>` in a frame with its language and wrap/copy actions. */
function decorateCodeBlocks(root: HTMLElement | null, highlight: boolean): void {
  if (!root) return
  for (const pre of root.querySelectorAll('pre')) {
    if (pre.parentElement?.classList.contains('agent-chat-code')) continue
    const code = pre.querySelector('code')
    const fence = /(?:^|\s)language-(\S+)/.exec(code?.className ?? '')?.[1] ?? ''
    const frame = document.createElement('div')
    frame.className = 'agent-chat-code'
    const head = document.createElement('div')
    head.className = 'agent-chat-code-head'
    const lang = document.createElement('span')
    lang.textContent = fence || 'text'
    head.append(lang)
    for (const [action, label] of [
      ['wrap', 'Wrap'],
      ['copy', 'Copy']
    ]) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'agent-chat-code-btn'
      btn.dataset.action = action
      btn.textContent = label
      head.append(btn)
    }
    pre.replaceWith(frame)
    frame.append(head, pre)
    if (highlight && code) void highlightCodeElement(code, fence).catch(() => undefined)
  }
}

function MarkdownHtml({ source, live }: { source: string; live: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderMarkdownToSafeHtmlCached(source), [source])
  useLayoutEffect(() => decorateCodeBlocks(ref.current, !live), [html, live])
  return <div ref={ref} className="agent-chat-md" dangerouslySetInnerHTML={{ __html: html }} />
}

const MarkdownBlock = memo(function MarkdownBlock({
  text,
  streaming = false
}: {
  text: string
  streaming?: boolean
}) {
  const [stable, tail] = useMemo(
    () => (streaming ? splitStreamingMarkdown(text) : [text, '']),
    [text, streaming]
  )

  const onClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const anchor = target.closest('a')
    if (anchor) {
      e.preventDefault()
      const href = anchor.getAttribute('href') ?? ''
      if (/^(https?:|mailto:)/i.test(href)) void window.devterm.openExternal(href)
      return
    }
    const btn = target.closest<HTMLButtonElement>('.agent-chat-code-btn')
    const frame = btn?.closest('.agent-chat-code')
    if (!btn || !frame) return
    if (btn.dataset.action === 'wrap') {
      btn.setAttribute('aria-pressed', String(frame.classList.toggle('is-wrapped')))
      return
    }
    void copyText(frame.querySelector('pre')?.textContent ?? '').then((ok) => {
      btn.textContent = ok ? 'Copied' : 'Copy failed'
      window.setTimeout(() => {
        btn.textContent = 'Copy'
      }, 1400)
    })
  }, [])

  return (
    <div className="agent-chat-md-wrap" onClick={onClick}>
      {/* Separate keys: each part keeps its own decorated DOM. */}
      {stable && <MarkdownHtml key="stable" source={stable} live={false} />}
      {tail && <MarkdownHtml key="tail" source={tail} live />}
    </div>
  )
})

/** One quiet line of the work log: icon, label, optional detail underneath. */
function WorkLine({
  icon: Icon,
  label,
  openLabel,
  detail,
  code = false,
  live = false,
  failed = false,
  children
}: {
  icon: LucideIcon
  label: string
  /** Replaces the label and detail while the row is open. */
  openLabel?: string
  detail?: string
  /** The detail is a command. */
  code?: boolean
  live?: boolean
  failed?: boolean
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const expandable = Boolean(children)
  const summary = open ? openLabel : undefined
  return (
    <div className={`agent-chat-work${failed ? ' is-failed' : ''}${live ? ' is-live' : ''}`}>
      <button
        type="button"
        className="agent-chat-work-line"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        title={detail}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="agent-chat-work-icon">
          <Icon size={15} strokeWidth={1.8} />
        </span>
        <span className="agent-chat-work-label">
          {summary ?? label}
          {detail && !summary && (
            <span className={`agent-chat-work-detail${code ? ' is-code' : ''}`}> {detail}</span>
          )}
        </span>
        {expandable && (
          <span className="agent-chat-work-chev">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        )}
      </button>
      {open && children && <div className="agent-chat-work-body">{children}</div>}
    </div>
  )
}

function WorkItemRow({ item, count = 1 }: { item: WorkItem; count?: number }) {
  if (item.type === 'thinking') {
    const text = item.text.trim()
    const preview = thoughtPreview(text)
    // Opening a thought that already fits on its row would only repeat it.
    const more = text.length > preview.length + 8 || text.length > 60
    return (
      <WorkLine
        icon={Brain}
        label={preview || (item.done ? 'Thought' : 'Thinking')}
        live={!item.done}
      >
        {text && more ? <div className="agent-chat-thought">{text}</div> : undefined}
      </WorkLine>
    )
  }
  const { verb, detail } = describeTool(item)
  const action = toolAction(item.name)
  const failed = item.status === 'error'
  // Short arguments only repeat the row's own label; long ones are cut off there.
  const args = item.args && (item.args.trim() !== detail || item.args.length > 60) ? item.args : ''
  return (
    <WorkLine
      icon={failed ? CircleAlert : ACTION_ICONS[action]}
      label={count > 1 ? `${verb} × ${count}` : verb}
      detail={detail}
      code={action === 'command'}
      live={item.status === 'running'}
      failed={failed}
    >
      {args || item.output ? (
        <pre className="agent-chat-output">
          {args && <span className="agent-chat-output-args">{args.slice(0, 6000)}</span>}
          {item.output?.slice(0, 12000)}
        </pre>
      ) : undefined}
    </WorkLine>
  )
}

/** Rows of an opened block, in a box that follows new steps while it is at the end. */
function WorkRows({ items, live }: { items: WorkItem[]; live: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const atEnd = useRef(live)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && live && atEnd.current) el.scrollTop = el.scrollHeight
  }, [items, live])
  return (
    <div
      ref={ref}
      className="agent-chat-work-rows"
      role="region"
      aria-label="Agent steps"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget
        atEnd.current = el.scrollHeight - el.clientHeight - el.scrollTop < 8
      }}
    >
      {workRows(items).map(({ item, count }, i) => (
        <WorkItemRow key={item.type === 'tool' ? item.callId : `t${i}`} item={item} count={count} />
      ))}
    </div>
  )
}

function WorkBlock({
  items,
  live,
  stopped
}: {
  items: WorkItem[]
  live: boolean
  stopped: boolean
}) {
  if (items.length === 1) return <WorkItemRow item={items[0]} />
  const tools = items.filter((i): i is ToolPart => i.type === 'tool')
  // Stop marks the interrupted call as an error, which is not a failure.
  const failed = stopped ? 0 : tools.filter((t) => t.status === 'error').length
  const actions = new Set(tools.map((t) => toolAction(t.name)))
  const summary = `${summarizeWork(items)}${failed ? ` · ${failed} failed` : ''}`
  const rows = <WorkRows items={items} live={live} />

  if (live) {
    const current = [...items]
      .reverse()
      .find((i) => (i.type === 'tool' ? i.status === 'running' : !i.done))
    const shown = current ?? items[items.length - 1]
    if (shown.type === 'thinking') {
      return (
        <WorkLine
          icon={Brain}
          label={thoughtPreview(shown.text) || (shown.done ? 'Thought' : 'Thinking')}
          openLabel={summary}
          live
        >
          {rows}
        </WorkLine>
      )
    }
    const { verb, detail } = describeTool(shown)
    const action = toolAction(shown.name)
    return (
      <WorkLine
        icon={ACTION_ICONS[action]}
        label={verb}
        openLabel={summary}
        detail={detail}
        code={action === 'command'}
        live
      >
        {rows}
      </WorkLine>
    )
  }

  const icon =
    actions.size === 0 ? Brain : actions.size === 1 ? ACTION_ICONS[[...actions][0]] : Hammer
  return (
    <WorkLine icon={icon} label={summary}>
      {rows}
    </WorkLine>
  )
}

function WorkingRow({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <div className="agent-chat-turn-row" role="status" aria-live="off">
      Working for {formatDuration(now - since)}
    </div>
  )
}

function MentionChip({ path, isDir }: { path: string; isDir?: boolean }) {
  const Icon = isDir ? Folder : FileCode2
  return (
    <button
      type="button"
      className="agent-chat-chip"
      title={`Copy path: ${path}`}
      onClick={async () => {
        if (await copyText(path)) toast(`Copied ${path}`)
        else toast('Copy failed', 'err')
      }}
    >
      <Icon size={12} />
      <span>{path.split(/[/\\]/).filter(Boolean).pop() ?? path}</span>
    </button>
  )
}

const messageText = (msg: AgentChatMessage) =>
  msg.parts
    .filter((p): p is Extract<AgentChatPart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')

const UserMessage = memo(function UserMessage({ msg }: { msg: AgentChatMessage }) {
  const text = messageText(msg)
  const mentions = msg.mentions ?? []
  const segments = splitMentions(
    text,
    mentions.map((m) => m.path)
  )
  const inline = new Set(segments.map((s) => s.mention))
  const loose = mentions.filter((m) => !inline.has(m.path))
  const isDir = (path: string) => mentions.find((m) => m.path === path)?.isDir
  return (
    <div className="agent-chat-user">
      {msg.images && <ChatImages images={msg.images} />}
      {msg.files && <ChatFiles files={msg.files} />}
      {(text || loose.length > 0) && (
        <div className="agent-chat-bubble">
          {loose.length > 0 && (
            <div className="agent-chat-loose-mentions">
              {loose.map((m) => (
                <MentionChip key={m.path} path={m.path} isDir={m.isDir} />
              ))}
            </div>
          )}
          {segments.map((s, i) =>
            s.mention ? <MentionChip key={i} path={s.mention} isDir={isDir(s.mention)} /> : s.text
          )}
        </div>
      )}
      <div className="agent-chat-meta">
        {text && <CopyButton text={text} label="Copy message" />}
        <span>{clock(msg.createdAt)}</span>
      </div>
    </div>
  )
})

interface RecoveryProps {
  isLocal: boolean
  execMode: AgentExecutionMode
  onSwitchLocalBridge: () => void
  onSwitchCli: () => void
}

function ErrorCard({ message, ...recovery }: { message: string } & RecoveryProps) {
  return (
    <div className="agent-chat-card is-error" role="alert">
      <div className="agent-chat-card-head">
        <CircleAlert size={16} />
        <span>The agent could not finish</span>
      </div>
      <div className="agent-chat-card-text">{message}</div>
      <div className="agent-chat-card-actions">
        {!recovery.isLocal && recovery.execMode === 'remote-native' && (
          <button type="button" className="agent-chat-btn" onClick={recovery.onSwitchLocalBridge}>
            Run from this computer
          </button>
        )}
        <button type="button" className="agent-chat-btn" onClick={recovery.onSwitchCli}>
          Open in CLI
        </button>
      </div>
    </div>
  )
}

const AssistantMessage = memo(function AssistantMessage({
  msg,
  ...recovery
}: { msg: AgentChatMessage } & RecoveryProps) {
  const [unfolded, setUnfolded] = useState(false)
  const streaming = msg.status === 'streaming'
  const blocks = groupMessageParts(msg.parts)
  const { folded, visible } = streaming ? { folded: [], visible: blocks } : foldFinishedTurn(blocks)
  const text = messageText(msg)
  const took = msg.completedAt ? formatDuration(msg.completedAt - msg.createdAt) : ''
  const stopped = msg.status === 'aborted'

  const renderBlock = (block: TimelineBlock) => {
    const last = block === blocks[blocks.length - 1]
    if (block.kind === 'work') {
      return (
        <WorkBlock
          key={block.index}
          items={block.items}
          live={streaming && last}
          stopped={stopped}
        />
      )
    }
    if (block.part.type === 'text') {
      return (
        <MarkdownBlock key={block.index} text={block.part.text} streaming={streaming && last} />
      )
    }
    if (block.part.type === 'error') {
      return <ErrorCard key={block.index} message={block.part.message} {...recovery} />
    }
    return null
  }

  return (
    <div className="agent-chat-assistant">
      {streaming && <WorkingRow since={msg.createdAt} />}
      {folded.length > 0 ? (
        <button
          type="button"
          className="agent-chat-turn-row"
          aria-expanded={unfolded}
          onClick={() => setUnfolded((v) => !v)}
        >
          {stopped ? 'Stopped' : 'Worked'}
          {took && ` ${stopped ? 'after' : 'for'} ${took}`}
          {unfolded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
      ) : (
        stopped && (
          <div className="agent-chat-turn-row">You stopped{took ? ` after ${took}` : ' this'}</div>
        )
      )}
      {unfolded && folded.map(renderBlock)}
      {visible.map(renderBlock)}
      {!streaming && text && (
        <div className="agent-chat-meta">
          <CopyButton text={text} label="Copy reply" />
          <span title={msg.model}>{clock(msg.completedAt ?? msg.createdAt)}</span>
        </div>
      )}
    </div>
  )
})

export const ChatMessageItem = memo(function ChatMessageItem({
  msg,
  ...recovery
}: { msg: AgentChatMessage } & RecoveryProps) {
  if (msg.role === 'user') return <UserMessage msg={msg} />
  if (msg.role === 'assistant') return <AssistantMessage msg={msg} {...recovery} />
  return (
    <div className="agent-chat-notice">
      <MarkdownBlock text={messageText(msg)} />
    </div>
  )
})

export function PermissionCard({
  req,
  onReply
}: {
  req: AgentChatPermissionRequest
  onReply: (optionId: string | null) => void
}) {
  return (
    <div className="agent-chat-card is-permission" role="group" aria-label={req.title}>
      <div className="agent-chat-card-head">
        <ShieldAlert size={16} />
        <span>{req.title}</span>
      </div>
      {req.detail && <pre className="agent-chat-card-detail">{req.detail.slice(0, 2000)}</pre>}
      <div className="agent-chat-card-actions">
        <button type="button" className="agent-chat-btn is-ghost" onClick={() => onReply(null)}>
          Cancel
        </button>
        {/* Safest first, so the primary action sits at the right edge. */}
        {[...req.options]
          .sort((a, b) => rank(a.kind) - rank(b.kind))
          .map((opt) => (
            <button
              key={opt.optionId}
              type="button"
              className={`agent-chat-btn${opt.kind === 'allow_once' ? ' is-primary' : ''}`}
              onClick={() => onReply(opt.optionId)}
            >
              {opt.label}
            </button>
          ))}
      </div>
    </div>
  )
}

function rank(kind: AgentChatPermissionRequest['options'][number]['kind']): number {
  return ['reject_always', 'reject_once', undefined, 'allow_always', 'allow_once'].indexOf(kind)
}
