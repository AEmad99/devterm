import { randomUUID } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { basename, join } from 'path'
import type {
  AgentHistoryDetail,
  AgentHistoryEntry,
  AgentHistoryEntryKind,
  AgentHistoryFilter,
  AgentHistorySession,
  AgentKind
} from '@shared/types'
import { stripAnsi } from '../search/ansi'

const INDEX_FILE = 'agent-history.json'
const LOG_DIR = 'agent-history-logs'
const MAX_SESSIONS = 200
const MAX_LOG_ENTRIES = 600
const MAX_ENTRY_TEXT = 2000
const MAX_BRIEF_CHARS = 2600
const MAX_NATIVE_BYTES = 4 * 1024 * 1024

interface IndexPayload {
  version: 1
  sessions: AgentHistorySession[]
}

export interface AgentHistoryStoreOptions {
  /** Directory holding `agent-history.json` and `agent-history-logs/`. */
  baseDir: string
  /** Directory holding native Pi / DevTerm Agent JSONL transcripts (`userData/agent-sessions`). */
  nativeSessionDir: string
  /** Optional callback fired (debounced by caller) whenever stored metadata changes. */
  onChanged?: () => void
}

/**
 * Redact common credential shapes before persisting prompts, tool details, or
 * terminal excerpts to disk. Not a replacement for secret hygiene, just a
 * practical guardrail matching `ipc/history-parse.ts`.
 */
export function redactSecrets(input: string): string {
  return input
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, '[REDACTED_KEY]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(AKIA[0-9A-Z]{16})\b/g, '[REDACTED_AWS_KEY]')
    .replace(/((?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?)[^\s"']{6,}/gi, '$1[REDACTED]')
}

function clampText(text: string, max = MAX_ENTRY_TEXT): string {
  const clean = redactSecrets(text).replace(/\r\n/g, '\n').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(0, max - 1))}…`
}

function safeFileId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140)
  return cleaned || 'session'
}

function deriveTitleFromPrompt(prompt: string): string {
  const firstLine = prompt
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!firstLine) return 'Untitled session'
  return firstLine.length > 64 ? `${firstLine.slice(0, 61)}…` : firstLine
}

function defaultTitle(meta: {
  sessionKind: 'local' | 'remote'
  hostLabel: string
  cwd?: string
  kind: AgentKind
}): string {
  if (meta.sessionKind === 'local') {
    const folder = meta.cwd ? basename(meta.cwd.replace(/[\\/]+$/, '')) : ''
    return folder ? `${folder} (${meta.kind})` : `Local (${meta.kind})`
  }
  return `${meta.hostLabel || 'remote'} (${meta.kind})`
}

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return ms
  }
  return fallback
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part)
      continue
    }
    if (!part || typeof part !== 'object') continue
    const rec = part as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string') {
      parts.push(rec.text)
    } else if (rec.type === 'toolCall' && typeof rec.name === 'string') {
      const argSummary =
        rec.arguments && typeof rec.arguments === 'object'
          ? JSON.stringify(rec.arguments).slice(0, 240)
          : ''
      parts.push(`[tool ${rec.name}]${argSummary ? ` ${argSummary}` : ''}`)
    }
  }
  return parts.join('\n').trim()
}

export interface ParsedNativeTranscript {
  sessionId?: string
  cwd?: string
  createdAt?: number
  updatedAt: number
  entries: AgentHistoryEntry[]
}

/**
 * Parse a Pi / DevTerm Agent JSONL transcript defensively. Handles session
 * headers, `type: 'message'` envelopes (string or content-part arrays),
 * compaction/branch summaries, and plain `{ role, content }` lines.
 */
export function parseNativeTranscript(
  filePath: string,
  fallbackMtimeMs = Date.now()
): ParsedNativeTranscript {
  const entries: AgentHistoryEntry[] = []
  let sessionId: string | undefined
  let cwd: string | undefined
  let createdAt: number | undefined
  let updatedAt = fallbackMtimeMs

  let raw: string
  try {
    const st = statSync(filePath)
    updatedAt = st.mtimeMs
    if (!st.isFile() || st.size === 0) return { updatedAt, entries }
    const full = readFileSync(filePath, 'utf8')
    raw = full.length > MAX_NATIVE_BYTES ? full.slice(full.length - MAX_NATIVE_BYTES) : full
  } catch {
    return { updatedAt, entries }
  }

  const lines = raw.split(/\r?\n/)
  let idx = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let obj: Record<string, unknown>
    try {
      const parsed = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object') continue
      obj = parsed as Record<string, unknown>
    } catch {
      continue
    }
    idx += 1
    const ts = parseTimestamp(obj.timestamp ?? obj.ts, fallbackMtimeMs)
    if (createdAt === undefined || ts < createdAt) createdAt = ts
    if (ts > updatedAt) updatedAt = ts

    const type = typeof obj.type === 'string' ? obj.type : undefined
    if (type === 'session') {
      if (typeof obj.id === 'string' && obj.id) sessionId = obj.id
      if (typeof obj.cwd === 'string' && obj.cwd) cwd = obj.cwd
      continue
    }

    if ((type === 'compaction' || type === 'branch_summary') && typeof obj.summary === 'string') {
      const text = clampText(obj.summary, MAX_ENTRY_TEXT)
      if (text) {
        entries.push({
          id: typeof obj.id === 'string' ? `native-${obj.id}` : `native-${idx}`,
          ts,
          kind: 'summary',
          role: 'system',
          text,
          source: 'native'
        })
      }
      continue
    }

    if (type === 'message' && obj.message && typeof obj.message === 'object') {
      const msg = obj.message as Record<string, unknown>
      const role = typeof msg.role === 'string' ? msg.role : undefined
      const msgTs = parseTimestamp(msg.timestamp ?? obj.timestamp, ts)
      const text = clampText(extractTextContent(msg.content), MAX_ENTRY_TEXT)
      if (!text) continue
      if (role === 'user') {
        entries.push({
          id: typeof obj.id === 'string' ? `native-${obj.id}` : `native-${idx}`,
          ts: msgTs,
          kind: 'user_prompt',
          role: 'user',
          text,
          source: 'native'
        })
      } else if (role === 'assistant') {
        entries.push({
          id: typeof obj.id === 'string' ? `native-${obj.id}` : `native-${idx}`,
          ts: msgTs,
          kind: 'assistant_message',
          role: 'assistant',
          text,
          source: 'native'
        })
      } else if (role === 'toolResult' || role === 'tool') {
        entries.push({
          id: typeof obj.id === 'string' ? `native-${obj.id}` : `native-${idx}`,
          ts: msgTs,
          kind: 'tool_call',
          role: 'tool',
          tool: typeof msg.toolName === 'string' ? msg.toolName : undefined,
          ok: msg.isError === true ? false : true,
          text,
          source: 'native'
        })
      }
      continue
    }

    // Generic fallback `{ role, content }` format.
    if (typeof obj.role === 'string') {
      const text = clampText(extractTextContent(obj.content), MAX_ENTRY_TEXT)
      if (!text) continue
      const kind: AgentHistoryEntryKind =
        obj.role === 'user'
          ? 'user_prompt'
          : obj.role === 'assistant'
            ? 'assistant_message'
            : obj.role === 'tool'
              ? 'tool_call'
              : 'system'
      entries.push({
        id: typeof obj.id === 'string' ? `native-${obj.id}` : `native-${idx}`,
        ts,
        kind,
        role:
          obj.role === 'user' || obj.role === 'assistant' || obj.role === 'tool'
            ? obj.role
            : 'system',
        text,
        source: 'native'
      })
    }
  }

  return {
    sessionId,
    cwd,
    createdAt,
    updatedAt,
    entries: entries.slice(-MAX_LOG_ENTRIES)
  }
}

/**
 * Scan `nativeSessionDir` (up to depth 2) for JSONL transcript files.
 * Pi can place `<sessionId>.jsonl` directly or inside nested folders.
 */
function listNativeTranscriptFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const found: string[] = []
  const walk = (cur: string, depth: number) => {
    let items: string[]
    try {
      items = readdirSync(cur)
    } catch {
      return
    }
    for (const name of items) {
      const full = join(cur, name)
      try {
        const st = statSync(full)
        if (st.isFile() && name.endsWith('.jsonl')) {
          found.push(full)
        } else if (st.isDirectory() && depth < 2) {
          walk(full, depth + 1)
        }
      } catch {
        /* ignore unreadable entries */
      }
    }
  }
  walk(dir, 0)
  return found
}

/**
 * Build a concise, bounded markdown continuity brief injected into the agent's
 * system instructions on resume so EVERY agent kind (even external CLIs with
 * isolated temp homes) remembers prior prompts, tool actions, and findings.
 */
export function buildContinuityBrief(
  session: AgentHistorySession,
  entries: AgentHistoryEntry[]
): string {
  const meaningful = entries.filter(
    (e) =>
      e.kind === 'user_prompt' ||
      e.kind === 'assistant_message' ||
      e.kind === 'summary' ||
      e.kind === 'tool_call' ||
      e.kind === 'output_excerpt'
  )
  if (meaningful.length === 0 && !session.summary) return ''

  const when = new Date(session.updatedAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  const header = [
    '## Previous Session Memory (DevTerm)',
    `You are resuming a saved session: **${session.title}**`,
    `- Last active: ${when}`,
    `- Surface: ${session.sessionKind === 'local' ? `local (${session.cwd || 'unknown cwd'})` : `remote (${session.hostLabel}${session.cwd ? `, ${session.cwd}` : ''})`}`,
    `- Previous agent: ${session.kind}`,
    'Use the notes below to recall what was already done. Do not repeat completed steps unnecessarily unless verifying them.'
  ]
  if (session.summary) {
    header.push('', `**Summary:** ${clampText(session.summary, 400)}`)
  }

  const lines: string[] = [...header, '', '### Recent activity']
  let used = lines.join('\n').length
  const recent = meaningful.slice(-14)
  const kept: string[] = []
  for (let i = recent.length - 1; i >= 0; i--) {
    const e = recent[i]
    const label =
      e.kind === 'user_prompt'
        ? 'User'
        : e.kind === 'assistant_message'
          ? 'Assistant'
          : e.kind === 'summary'
            ? 'Summary'
            : e.kind === 'tool_call'
              ? `Tool ${e.tool || 'call'}${e.ok === false ? ' (failed)' : ''}`
              : 'Output'
    const snippet = clampText(e.text.replace(/\s+/g, ' '), 240)
    const row = `- **${label}:** ${snippet}`
    if (used + row.length + 1 > MAX_BRIEF_CHARS && kept.length > 0) break
    kept.unshift(row)
    used += row.length + 1
  }
  lines.push(...kept)
  return lines.join('\n')
}

function summarizeSession(entries: AgentHistoryEntry[]): { preview?: string; summary?: string } {
  const reversed = [...entries].reverse()
  const latestSummary = reversed.find((e) => e.kind === 'summary')
  const latestMeaningful = reversed.find(
    (e) =>
      e.kind === 'user_prompt' ||
      e.kind === 'assistant_message' ||
      e.kind === 'tool_call' ||
      e.kind === 'output_excerpt'
  )
  const preview = latestMeaningful
    ? clampText(
        (latestMeaningful.tool ? `${latestMeaningful.tool}: ` : '') +
          latestMeaningful.text.replace(/\s+/g, ' '),
        120
      )
    : undefined
  if (latestSummary) {
    return { preview, summary: clampText(latestSummary.text, 360) }
  }
  const userPrompts = entries.filter((e) => e.kind === 'user_prompt').slice(-2)
  const assistant = entries.filter((e) => e.kind === 'assistant_message').slice(-1)
  const parts: string[] = []
  if (userPrompts.length > 0) {
    parts.push(`Asked: ${clampText(userPrompts[userPrompts.length - 1].text.replace(/\s+/g, ' '), 160)}`)
  }
  if (assistant.length > 0) {
    parts.push(`Last reply: ${clampText(assistant[0].text.replace(/\s+/g, ' '), 180)}`)
  }
  return { preview, summary: parts.length > 0 ? parts.join(' · ') : undefined }
}

export class AgentHistoryStore {
  private readonly indexPath: string
  private readonly logDir: string
  private readonly nativeSessionDir: string
  private readonly onChanged?: () => void
  private loaded = false
  private sessions: AgentHistorySession[] = []

  constructor(opts: AgentHistoryStoreOptions) {
    this.indexPath = join(opts.baseDir, INDEX_FILE)
    this.logDir = join(opts.baseDir, LOG_DIR)
    this.nativeSessionDir = opts.nativeSessionDir
    this.onChanged = opts.onChanged
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = readFileSync(this.indexPath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<IndexPayload>
      this.sessions = Array.isArray(parsed?.sessions)
        ? parsed.sessions.filter((s) => s && typeof s.id === 'string').map((s) => ({ ...s, active: false }))
        : []
    } catch {
      this.sessions = []
    }
  }

  private saveIndex(): void {
    try {
      mkdirSync(join(this.indexPath, '..'), { recursive: true })
      if (this.sessions.length > MAX_SESSIONS) {
        this.sessions.sort((a, b) => b.updatedAt - a.updatedAt)
        const dropped = this.sessions.splice(MAX_SESSIONS)
        for (const s of dropped) {
          this.removeLogFile(s.id)
        }
      }
      const payload: IndexPayload = { version: 1, sessions: this.sessions }
      const tmp = `${this.indexPath}.tmp`
      writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      renameSync(tmp, this.indexPath)
    } catch {
      /* best-effort persistence */
    }
    this.onChanged?.()
  }

  private logPath(id: string): string {
    return join(this.logDir, `${safeFileId(id)}.jsonl`)
  }

  private removeLogFile(id: string): void {
    try {
      const path = this.logPath(id)
      if (existsSync(path)) unlinkSync(path)
    } catch {
      /* ignore */
    }
  }

  private readLog(id: string): AgentHistoryEntry[] {
    const path = this.logPath(id)
    if (!existsSync(path)) return []
    try {
      const raw = readFileSync(path, 'utf8')
      const out: AgentHistoryEntry[] = []
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          const parsed = JSON.parse(line) as AgentHistoryEntry
          if (parsed && typeof parsed.id === 'string' && typeof parsed.text === 'string') {
            out.push(parsed)
          }
        } catch {
          /* skip corrupt line */
        }
      }
      return out
    } catch {
      return []
    }
  }

  private writeLog(id: string, entries: AgentHistoryEntry[]): void {
    try {
      mkdirSync(this.logDir, { recursive: true })
      const trimmed = entries.length > MAX_LOG_ENTRIES ? entries.slice(-MAX_LOG_ENTRIES) : entries
      const body = trimmed.map((e) => JSON.stringify(e)).join('\n') + (trimmed.length ? '\n' : '')
      writeFileSync(this.logPath(id), body, 'utf8')
    } catch {
      /* best-effort persistence */
    }
  }

  private findNativeTranscriptPath(nativeSessionId?: string): string | undefined {
    if (!nativeSessionId) return undefined
    const files = listNativeTranscriptFiles(this.nativeSessionDir)
    const needle = safeFileId(nativeSessionId).toLowerCase()
    const exact = files.find((f) => {
      const base = basename(f, '.jsonl').toLowerCase()
      return base === needle || base.endsWith(`_${needle}`) || base.includes(needle)
    })
    if (exact) return exact
    // Fall back to peeking at the header id inside each file.
    for (const f of files) {
      try {
        const head = readFileSync(f, 'utf8').slice(0, 1024)
        const firstLine = head.split(/\r?\n/, 1)[0]
        if (!firstLine) continue
        const obj = JSON.parse(firstLine) as { type?: string; id?: string }
        if (obj.type === 'session' && obj.id === nativeSessionId) return f
      } catch {
        /* ignore */
      }
    }
    return undefined
  }

  /** Ensure any pre-existing native Pi/DevTerm JSONL transcripts are indexed. */
  syncNativeTranscripts(): void {
    this.ensureLoaded()
    const files = listNativeTranscriptFiles(this.nativeSessionDir)
    let dirty = false
    for (const file of files) {
      const parsed = parseNativeTranscript(file)
      const baseId = basename(file, '.jsonl')
      const nativeId = parsed.sessionId || baseId
      const existing = this.sessions.find(
        (s) =>
          s.nativeTranscriptPath === file ||
          s.nativeSessionId === nativeId ||
          s.id === nativeId
      )
      if (existing) {
        if (!existing.nativeTranscriptPath || !existing.hasNativeTranscript) {
          existing.nativeTranscriptPath = file
          existing.hasNativeTranscript = true
          dirty = true
        }
        if (parsed.entries.length > 0) {
          const mergedCount = Math.max(existing.entryCount, parsed.entries.length)
          if (mergedCount !== existing.entryCount) {
            existing.entryCount = mergedCount
            dirty = true
          }
          if (!existing.summary) {
            const sum = summarizeSession(parsed.entries)
            if (sum.summary) {
              existing.summary = sum.summary
              dirty = true
            }
            if (!existing.preview && sum.preview) {
              existing.preview = sum.preview
              dirty = true
            }
          }
        }
        continue
      }

      const isLocal = nativeId.startsWith('local')
      const sum = summarizeSession(parsed.entries)
      const firstPrompt = parsed.entries.find((e) => e.kind === 'user_prompt')?.text
      const hostLabel = isLocal ? 'local' : nativeId.replace(/^remote-/, '')
      this.sessions.push({
        id: nativeId,
        title: firstPrompt
          ? deriveTitleFromPrompt(firstPrompt)
          : defaultTitle({
              sessionKind: isLocal ? 'local' : 'remote',
              hostLabel,
              cwd: parsed.cwd,
              kind: 'devterm'
            }),
        kind: 'devterm',
        sessionKind: isLocal ? 'local' : 'remote',
        memoryKey: nativeId,
        nativeSessionId: nativeId,
        nativeTranscriptPath: file,
        hostLabel,
        cwd: parsed.cwd,
        createdAt: parsed.createdAt ?? parsed.updatedAt,
        updatedAt: parsed.updatedAt,
        active: false,
        entryCount: parsed.entries.length,
        preview: sum.preview,
        summary: sum.summary,
        hasNativeTranscript: true
      })
      dirty = true
    }
    if (dirty) this.saveIndex()
  }

  /**
   * Resolve (or create) the `AgentHistorySession` for an agent launch.
   * Returns both the session record and any continuity brief from prior runs.
   */
  prepareLaunch(input: {
    liveSessionId: string
    kind: AgentKind
    sessionKind: 'local' | 'remote'
    defaultMemoryKey: string
    hostLabel: string
    connectionId?: string
    cwd?: string
    model?: string
    initialPrompt?: string
    resumeSessions: boolean
    resumeHistoryId?: string
    freshSession?: boolean
  }): {
    session: AgentHistorySession
    nativeSessionId: string
    resumedFromHistory: boolean
    continuityBrief: string
    memoryHint: string
  } {
    this.syncNativeTranscripts()
    const now = Date.now()

    let target: AgentHistorySession | undefined
    if (input.resumeHistoryId) {
      target = this.sessions.find((s) => s.id === input.resumeHistoryId)
    }
    if (!target && !input.freshSession && input.resumeSessions) {
      // Prefer the most recently updated record sharing this host/folder memoryKey.
      target = this.sessions
        .filter((s) => s.memoryKey === input.defaultMemoryKey && s.sessionKind === input.sessionKind)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    }

    if (target) {
      const nativeSessionId = target.nativeSessionId || target.memoryKey || input.defaultMemoryKey
      target.nativeSessionId = nativeSessionId
      target.nativeTranscriptPath =
        target.nativeTranscriptPath || this.findNativeTranscriptPath(nativeSessionId)
      target.hasNativeTranscript = Boolean(
        target.nativeTranscriptPath && existsSync(target.nativeTranscriptPath)
      )
      const detail = this.buildDetail(target)
      const continuityBrief =
        input.freshSession || !input.resumeSessions
          ? ''
          : buildContinuityBrief(target, detail.entries)
      const priorCount = detail.entries.filter((e) => e.kind !== 'system').length

      target.kind = input.kind
      target.lastLiveSessionId = input.liveSessionId
      if (input.cwd) target.cwd = input.cwd
      if (input.connectionId) target.connectionId = input.connectionId
      if (input.model) target.model = input.model
      target.active = true
      target.updatedAt = now
      this.saveIndex()

      const resumed = Boolean(
        (input.resumeHistoryId || input.resumeSessions) &&
          !input.freshSession &&
          (priorCount > 0 || target.hasNativeTranscript)
      )
      const memoryHint = resumed
        ? `Resumed memory: ${priorCount || target.entryCount} saved entr${
            (priorCount || target.entryCount) === 1 ? 'y' : 'ies'
          } from "${target.title}"${
            target.hasNativeTranscript && (input.kind === 'devterm' || input.kind === 'pi')
              ? ' (native transcript + continuity brief)'
              : ' (continuity brief injected)'
          }`
        : `Session "${target.title}" ready — DevTerm will record history for resume.`

      return {
        session: { ...target },
        nativeSessionId,
        resumedFromHistory: resumed,
        continuityBrief,
        memoryHint
      }
    }

    // Create a brand-new history session.
    const uniqueSuffix = randomUUID().slice(0, 8)
    const id = input.freshSession
      ? `${input.defaultMemoryKey}-${uniqueSuffix}`
      : !this.sessions.some((s) => s.id === input.defaultMemoryKey)
        ? input.defaultMemoryKey
        : `${input.defaultMemoryKey}-${uniqueSuffix}`
    const nativeSessionId = id
    const promptTitle = input.initialPrompt ? deriveTitleFromPrompt(input.initialPrompt) : undefined
    const session: AgentHistorySession = {
      id,
      title:
        promptTitle ||
        defaultTitle({
          sessionKind: input.sessionKind,
          hostLabel: input.hostLabel,
          cwd: input.cwd,
          kind: input.kind
        }),
      kind: input.kind,
      sessionKind: input.sessionKind,
      memoryKey: input.freshSession ? id : input.defaultMemoryKey,
      nativeSessionId,
      connectionId: input.connectionId,
      hostLabel: input.hostLabel,
      cwd: input.cwd,
      lastLiveSessionId: input.liveSessionId,
      model: input.model,
      createdAt: now,
      updatedAt: now,
      active: true,
      entryCount: 0,
      hasNativeTranscript: false
    }
    this.sessions.unshift(session)
    this.saveIndex()
    return {
      session: { ...session },
      nativeSessionId,
      resumedFromHistory: false,
      continuityBrief: '',
      memoryHint: input.freshSession
        ? `Started fresh session "${session.title}". Previous history was preserved.`
        : `Started new session "${session.title}" — history is being saved.`
    }
  }

  /** Append one event to a session's log and update metadata/summary. */
  appendEntry(
    historyId: string,
    entry: Omit<AgentHistoryEntry, 'id' | 'ts' | 'source'> & { ts?: number }
  ): AgentHistoryEntry | null {
    this.ensureLoaded()
    const session = this.sessions.find((s) => s.id === historyId)
    if (!session) return null
    const text = clampText(entry.text)
    if (!text) return null

    const full: AgentHistoryEntry = {
      id: randomUUID(),
      ts: entry.ts ?? Date.now(),
      kind: entry.kind,
      role: entry.role,
      tool: entry.tool,
      ok: entry.ok,
      durationMs: entry.durationMs,
      text,
      source: 'devterm'
    }

    const log = this.readLog(historyId)
    // Skip exact duplicate consecutive excerpts (e.g. terminal repaint of identical text).
    const last = log[log.length - 1]
    if (last && last.kind === full.kind && last.text === full.text && full.kind === 'output_excerpt') {
      return last
    }
    log.push(full)
    this.writeLog(historyId, log)

    session.updatedAt = Math.max(session.updatedAt, full.ts)
    session.entryCount = Math.max(session.entryCount, log.length)
    if (full.kind === 'user_prompt' && !session.customTitle) {
      const hasEarlierPrompt = log.some((e) => e.id !== full.id && e.kind === 'user_prompt')
      if (!hasEarlierPrompt) {
        session.title = deriveTitleFromPrompt(full.text)
      }
    }
    const sum = summarizeSession(log)
    if (sum.preview) session.preview = sum.preview
    if (sum.summary) session.summary = sum.summary
    this.saveIndex()
    return full
  }

  markInactive(historyId: string): void {
    this.ensureLoaded()
    const session = this.sessions.find((s) => s.id === historyId)
    if (!session || !session.active) return
    session.active = false
    // Re-check native transcript so entry count / summary reflects the run that just ended.
    const nativePath =
      session.nativeTranscriptPath || this.findNativeTranscriptPath(session.nativeSessionId)
    if (nativePath && existsSync(nativePath)) {
      session.nativeTranscriptPath = nativePath
      session.hasNativeTranscript = true
      const parsed = parseNativeTranscript(nativePath)
      const log = this.readLog(historyId)
      const mergedCount = Math.max(session.entryCount, log.length + parsed.entries.length)
      session.entryCount = mergedCount
      const sum = summarizeSession([...log, ...parsed.entries].sort((a, b) => a.ts - b.ts))
      if (sum.preview) session.preview = sum.preview
      if (sum.summary) session.summary = sum.summary
    }
    this.saveIndex()
  }

  list(filter?: AgentHistoryFilter): AgentHistorySession[] {
    this.syncNativeTranscripts()
    const q = filter?.query?.trim().toLowerCase()
    return this.sessions
      .filter((s) => {
        if (filter?.kind && s.kind !== filter.kind) return false
        if (filter?.sessionKind && s.sessionKind !== filter.sessionKind) return false
        if (filter?.connectionId && s.connectionId !== filter.connectionId) return false
        if (filter?.cwd && s.cwd && s.cwd.toLowerCase() !== filter.cwd.toLowerCase()) return false
        if (q) {
          const hay = [s.title, s.hostLabel, s.cwd ?? '', s.preview ?? '', s.summary ?? '', s.kind]
            .join(' ')
            .toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      .sort((a, b) => {
        if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1
        return b.updatedAt - a.updatedAt
      })
      .map((s) => ({ ...s }))
  }

  private buildDetail(session: AgentHistorySession): AgentHistoryDetail {
    const devtermEntries = this.readLog(session.id)
    const nativePath =
      session.nativeTranscriptPath || this.findNativeTranscriptPath(session.nativeSessionId)
    const nativeEntries =
      nativePath && existsSync(nativePath) ? parseNativeTranscript(nativePath).entries : []
    if (nativePath && existsSync(nativePath)) {
      session.nativeTranscriptPath = nativePath
      session.hasNativeTranscript = true
    }

    // Combine DevTerm log + native transcript entries, deduping identical prompt/text overlaps.
    const merged: AgentHistoryEntry[] = [...devtermEntries]
    const seenPrompt = new Set(
      devtermEntries
        .filter((e) => e.kind === 'user_prompt')
        .map((e) => e.text.replace(/\s+/g, ' ').trim().toLowerCase())
    )
    for (const ne of nativeEntries) {
      if (ne.kind === 'user_prompt') {
        const key = ne.text.replace(/\s+/g, ' ').trim().toLowerCase()
        if (seenPrompt.has(key)) continue
        seenPrompt.add(key)
      }
      merged.push(ne)
    }
    merged.sort((a, b) => a.ts - b.ts)

    const continuityBrief = buildContinuityBrief(session, merged)
    return {
      session: { ...session, entryCount: Math.max(session.entryCount, merged.length) },
      entries: merged,
      continuityBrief
    }
  }

  get(id: string): AgentHistoryDetail | null {
    this.syncNativeTranscripts()
    const session = this.sessions.find((s) => s.id === id)
    if (!session) return null
    return this.buildDetail(session)
  }

  rename(id: string, title: string): AgentHistorySession | null {
    this.ensureLoaded()
    const clean = title.replace(/[\r\n]+/g, ' ').trim().slice(0, 120)
    if (!clean) return null
    const session = this.sessions.find((s) => s.id === id)
    if (!session) return null
    session.title = clean
    session.customTitle = true
    session.updatedAt = Date.now()
    this.saveIndex()
    return { ...session }
  }

  delete(id: string, opts?: { deleteNative?: boolean }): boolean {
    this.ensureLoaded()
    const idx = this.sessions.findIndex((s) => s.id === id)
    if (idx === -1) return false
    const [removed] = this.sessions.splice(idx, 1)
    this.removeLogFile(id)
    if (opts?.deleteNative && removed.nativeTranscriptPath) {
      try {
        if (existsSync(removed.nativeTranscriptPath)) unlinkSync(removed.nativeTranscriptPath)
      } catch {
        /* ignore */
      }
    }
    this.saveIndex()
    return true
  }

  /**
   * Create a lightweight ANSI-stripped output capture buffer for one live agent
   * run. Flushes concise excerpts after output goes quiet (or on dispose) so
   * even external CLIs that don't use MCP leave a readable history record.
   */
  createOutputRecorder(historyId: string): {
    push: (chunk: string) => void
    flush: () => void
    dispose: () => void
  } {
    let buffer = ''
    let timer: NodeJS.Timeout | undefined
    const flush = () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (!buffer) return
      const text = stripAnsi(buffer.replace(/\r/g, '\n'))
        .split('\n')
        .map((line) => line.replace(/[─━═╭╮╰╯│┃┌┐└┘├┤┬┴┼▀▄█░▒▓]+/g, ' ').trim())
        .filter((line) => line.length >= 4 && !/^[›❯>$%#]+$/.test(line))
        .slice(-24)
        .join('\n')
      buffer = ''
      if (text.length >= 16) {
        this.appendEntry(historyId, {
          kind: 'output_excerpt',
          role: 'assistant',
          text: clampText(text, 1200)
        })
      }
    }
    return {
      push: (chunk: string) => {
        if (!chunk) return
        buffer += chunk
        if (buffer.length > 16_000) buffer = buffer.slice(-16_000)
        if (timer) clearTimeout(timer)
        timer = setTimeout(flush, 3500)
      },
      flush,
      dispose: () => {
        flush()
      }
    }
  }
}
