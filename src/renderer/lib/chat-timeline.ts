import type { AgentChatEvent, AgentChatPart, AgentChatState } from '@shared/types'

export type ToolPart = Extract<AgentChatPart, { type: 'tool' }>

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

export function applyChatEvent(
  prev: AgentChatState | null,
  ev: AgentChatEvent
): AgentChatState | null {
  if (ev.type === 'state') return ev.state
  if (!prev) return prev

  if (ev.type === 'cleared') {
    return {
      ...prev,
      title: undefined,
      historyId: undefined,
      nativeSessionId: undefined,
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

export function applyChatEventBatch(
  prev: AgentChatState | null,
  events: AgentChatEvent[]
): AgentChatState | null {
  let state = prev
  for (let i = 0; i < events.length; i++) {
    state = applyChatEvent(state, events[i])
  }
  return state
}

/** Deduplicate summary text defensively in case older/cached events carry repeated labels. */
function distinctToolSummary(name: string, summary?: string): string | undefined {
  if (!summary) return undefined
  const n = name.replace(/\s+/g, ' ').trim().toLowerCase()
  const s = summary.replace(/\s+/g, ' ').trim()
  if (!s || s.toLowerCase() === n) return undefined
  return s
}

/**
 * Split a long streaming markdown buffer at the last safe paragraph boundary
 * outside any fenced code block so `marked` + `DOMPurify` only re-parses the
 * trailing paragraph during token streaming instead of O(N^2) re-parsing the
 * entire growing response on every frame.
 */
export function splitStreamingMarkdown(source: string): [string, string] {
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

export type WorkItem = ToolPart | Extract<AgentChatPart, { type: 'thinking' }>

export type TimelineBlock =
  | { kind: 'part'; part: AgentChatPart; index: number }
  | { kind: 'work'; items: WorkItem[]; index: number }

const isWork = (part: AgentChatPart): part is WorkItem =>
  part.type === 'tool' || part.type === 'thinking'

/** Collapse each run of tool calls and reasoning into one work block. */
export function groupMessageParts(parts: readonly AgentChatPart[]): TimelineBlock[] {
  const out: TimelineBlock[] = []
  parts.forEach((part, index) => {
    if (!isWork(part)) {
      out.push({ kind: 'part', part, index })
      return
    }
    const last = out[out.length - 1]
    if (last?.kind === 'work') last.items.push(part)
    else out.push({ kind: 'work', items: [part], index })
  })
  return out
}

/**
 * Once a turn ends, everything up to its last work block folds away and only
 * the answer stays. A turn that ended on work has no answer, so nothing folds.
 */
export function foldFinishedTurn(blocks: readonly TimelineBlock[]): {
  folded: TimelineBlock[]
  visible: TimelineBlock[]
} {
  let lastWork = -1
  blocks.forEach((b, i) => {
    if (b.kind === 'work') lastWork = i
  })
  const visible = blocks.slice(lastWork + 1)
  const hasAnswer = visible.some((b) => b.kind === 'part' && b.part.type === 'text')
  if (lastWork < 0 || !hasAnswer) return { folded: [], visible: [...blocks] }
  return { folded: blocks.slice(0, lastWork + 1), visible }
}

export type ToolAction =
  | 'read'
  | 'edit'
  | 'command'
  | 'browser'
  | 'web'
  | 'code-search'
  | 'file-search'
  | 'agent'
  | 'other'

/** `mcp__devterm__run_command`, `devterm_run_command` and `run_command` are one tool. */
function bareToolName(name: string): string {
  return name
    .trim()
    .replace(/^mcp__.+?__/i, '')
    .replace(/^devterm_+/i, '')
}

const ACTION_PATTERNS: readonly [ToolAction, RegExp][] = [
  ['browser', /^(browser|preview)([_ ]|$)/],
  ['web', /^(web|fetch|google)([_ ]?(search|fetch|url)|$)/],
  [
    'edit',
    /^(edit|multi_?edit|write|patch|apply_patch|create_file|str_replace|update_file|delete|notebook_?edit)/
  ],
  ['command', /^(bash|shell|sh|exec|execute|run|terminal|command|powershell|local_shell)/],
  ['code-search', /^(grep|rg|search|ripgrep|codebase_search)/],
  ['file-search', /^(glob|find|ls|list)/],
  ['read', /^(read|view|cat|open_file|get_file)/],
  ['agent', /^(task|agent|subagent|delegate)/]
]

export function toolAction(name: string): ToolAction {
  const bare = bareToolName(name).toLowerCase()
  return ACTION_PATTERNS.find(([, re]) => re.test(bare))?.[0] ?? 'other'
}

const ACTION_VERBS: Record<Exclude<ToolAction, 'other'>, [done: string, live: string]> = {
  read: ['Read', 'Reading'],
  edit: ['Edited', 'Editing'],
  command: ['Ran', 'Running'],
  browser: ['Used browser', 'Using browser'],
  web: ['Searched the web', 'Searching the web'],
  'code-search': ['Searched', 'Searching'],
  'file-search': ['Listed', 'Listing'],
  agent: ['Ran agent', 'Running agent']
}

/** Row text such as "Read deploy/route.yaml" or "Running oc get pods". */
export function describeTool(part: ToolPart): { verb: string; detail?: string } {
  const action = toolAction(part.name)
  const detail = distinctToolSummary(part.name, part.summary)
  // Without a detail the verb alone says nothing, so show the tool's own name.
  if (action === 'other' || !detail) {
    return { verb: bareToolName(part.name).replace(/_/g, ' '), detail }
  }
  return { verb: ACTION_VERBS[action][part.status === 'running' ? 1 : 0], detail }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function actionPhrase(action: ToolAction, tools: readonly ToolPart[]): string {
  const n = tools.length
  const files = new Set(tools.map((t) => t.summary || t.callId)).size
  switch (action) {
    case 'read':
      return `read ${plural(files, 'file')}`
    case 'edit':
      return `changed ${plural(files, 'file')}`
    case 'command':
      return `ran ${plural(n, 'command')}`
    case 'browser':
      return `used browser ${plural(n, 'time')}`
    case 'web':
      return `searched the web ${plural(n, 'time')}`
    case 'code-search':
      return `searched code ${plural(n, 'time')}`
    case 'file-search':
      return 'searched files'
    case 'agent':
      return `ran ${plural(n, 'agent')}`
    case 'other':
      return `used ${plural(n, 'tool')}`
  }
}

/** First sentence or heading of a thought, as one plain line. */
export function thoughtPreview(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) =>
        l
          .replace(/^\s*(?:#{1,6}|[-*+>]|\d+\.)\s+/, '')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .replace(/\*\*|__|`/g, '')
          .trim()
      )
      .find((l) => /[\p{L}\p{N}]/u.test(l)) ?? ''
  return (/^.{12,}?[.?!](?=\s)/.exec(line)?.[0] ?? line).slice(0, 240)
}

export type WorkRow = { item: WorkItem; count: number }

/**
 * Rows of an opened work block. Finished thoughts without text are dropped, and
 * calls that carry no details share one row instead of repeating the same words.
 */
export function workRows(items: readonly WorkItem[]): WorkRow[] {
  const bare = (i: WorkItem) => i.type === 'tool' && !i.summary && !i.args && !i.output
  const rows: WorkRow[] = []
  for (const item of items) {
    if (item.type === 'thinking' && item.done && !item.text.trim()) continue
    const last = rows[rows.length - 1]
    if (
      last?.item.type === 'tool' &&
      item.type === 'tool' &&
      bare(last.item) &&
      bare(item) &&
      last.item.name === item.name &&
      last.item.status === item.status
    ) {
      last.count++
    } else {
      rows.push({ item, count: 1 })
    }
  }
  return rows
}

/** Header of a collapsed work block, e.g. "Read 2 files, ran 3 commands". */
export function summarizeWork(items: readonly WorkItem[]): string {
  const byAction = new Map<ToolAction, ToolPart[]>()
  for (const item of items) {
    if (item.type !== 'tool') continue
    const action = toolAction(item.name)
    byAction.set(action, [...(byAction.get(action) ?? []), item])
  }
  if (byAction.size === 0) return 'Thought'
  const text = [...byAction].map(([action, tools]) => actionPhrase(action, tools)).join(', ')
  return text[0].toUpperCase() + text.slice(1)
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h) return `${h}h ${m}m`
  return m ? `${m}m ${s}s` : `${s}s`
}

export type TextSegment = { text: string; mention?: string }

/** Split prompt text so `@path` references can render as chips in place. */
export function splitMentions(text: string, paths: readonly string[]): TextSegment[] {
  const sorted = [...new Set(paths)].filter(Boolean).sort((a, b) => b.length - a.length)
  if (sorted.length === 0) return text ? [{ text }] : []
  const escaped = sorted.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`(?<![\\w@])@(${escaped.join('|')})(?![\\w/])`, 'g')
  const out: TextSegment[] = []
  let pos = 0
  for (const m of text.matchAll(re)) {
    if (m.index > pos) out.push({ text: text.slice(pos, m.index) })
    out.push({ text: m[0], mention: m[1] })
    pos = m.index + m[0].length
  }
  if (pos < text.length) out.push({ text: text.slice(pos) })
  return out
}
