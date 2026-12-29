import { createHash, randomUUID } from 'crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import type {
  AgentChatMessage,
  AgentChatPart,
  AgentHistoryDetail,
  AgentHistoryEntry,
  AgentHistoryEntryKind,
  AgentHistoryFilter,
  AgentHistorySearchHit,
  AgentHistorySession,
  AgentKind
} from '@shared/types'
import { isCustomAgentKind } from '@shared/types'
import { stripAnsi } from '../search/ansi'
import { customAgentName } from './agent-profiles'
import { readWorkspaceHostMeta } from './workspace-dirs'

const INDEX_FILE = 'agent-history.json'
const LOG_DIR = 'agent-history-logs'
const CHAT_DIR = 'agent-history-chats'
const MAX_SESSIONS = 250
const MAX_LOG_ENTRIES = 600
const MAX_CHAT_MESSAGES = 200
const MAX_ENTRY_TEXT = 2000
const MAX_BRIEF_CHARS = 4500
const MAX_CROSS_HOST_BRIEF_CHARS = 2400
const MAX_NATIVE_BYTES = 4 * 1024 * 1024
const MAX_FILES_PER_NATIVE_SOURCE = 80
const NATIVE_SYNC_COOLDOWN_MS = 4000

interface IndexPayload {
  version: 1
  sessions: AgentHistorySession[]
}

export interface NativeScanSource {
  dir: string
  kind: AgentKind
  maxDepth?: number
}

export interface RemoteDiscoveredSessionInput {
  kind: AgentKind
  hostKey: string
  hostLabel: string
  connectionId?: string
  remoteTranscriptPath: string
  nativeSessionId?: string
  cwd?: string
  title?: string
  preview?: string
  updatedAt: number
  createdAt?: number
  entryCount?: number
}

export interface AgentHistoryStoreOptions {
  /** Directory holding `agent-history.json` and `agent-history-logs/`. */
  baseDir: string
  /** Directory holding native Pi / DevTerm Agent JSONL transcripts (`userData/agent-sessions`). */
  nativeSessionDir: string
  /** Scan global local CLI session homes (`~/.claude/projects`, `~/.codex/sessions`, `~/.pi/agent/sessions`). */
  scanGlobalCliHomes?: boolean
  /** Optional extra local CLI transcript roots (useful for tests and custom homes). */
  extraNativeSources?: NativeScanSource[]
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
  const agent = isCustomAgentKind(meta.kind) ? customAgentName(meta.kind) : meta.kind
  if (meta.sessionKind === 'local') {
    const folder = meta.cwd ? basename(meta.cwd.replace(/[\\/]+$/, '')) : ''
    return folder ? `${folder} (${agent})` : `Local (${agent})`
  }
  return `${meta.hostLabel || 'remote'} (${agent})`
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
    if (
      (rec.type === 'text' || rec.type === 'input_text' || rec.type === 'output_text') &&
      typeof rec.text === 'string'
    ) {
      parts.push(rec.text)
    } else if (
      (rec.type === 'toolCall' || rec.type === 'tool_use') &&
      typeof rec.name === 'string'
    ) {
      const argsObj = rec.arguments ?? rec.input
      const argSummary =
        argsObj && typeof argsObj === 'object'
          ? JSON.stringify(argsObj).slice(0, 240)
          : typeof argsObj === 'string'
            ? argsObj.slice(0, 240)
            : ''
      parts.push(`[tool ${rec.name}]${argSummary ? ` ${argSummary}` : ''}`)
    } else if (rec.type === 'tool_result') {
      const inner = extractTextContent(rec.content)
      if (inner) parts.push(inner.slice(0, 400))
    }
  }
  return parts.join('\n').trim()
}

function isClaudeSystemWrapper(text: string): boolean {
  const t = text.trim()
  return (
    t.startsWith('<command-name>') ||
    t.startsWith('<local-command-stdout>') ||
    t.startsWith('<local-command-caveat>') ||
    t.startsWith('<system-reminder>')
  )
}

export interface ParsedNativeTranscript {
  sessionId?: string
  cwd?: string
  createdAt?: number
  updatedAt: number
  entries: AgentHistoryEntry[]
}

/**
 * Parse a JSONL transcript string from Pi / DevTerm Agent, Claude Code, Codex,
 * or generic `{ role, content }` formats. Reused for both local native files
 * and remote-host transcripts fetched over SSH/SFTP.
 */
export function parseTranscriptContent(
  raw: string,
  fallbackMtimeMs = Date.now()
): ParsedNativeTranscript {
  const entries: AgentHistoryEntry[] = []
  let sessionId: string | undefined
  let cwd: string | undefined
  let createdAt: number | undefined
  let updatedAt = fallbackMtimeMs

  const bounded = raw.length > MAX_NATIVE_BYTES ? raw.slice(raw.length - MAX_NATIVE_BYTES) : raw
  const lines = bounded.split(/\r?\n/)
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

    if (!sessionId && typeof obj.sessionId === 'string' && obj.sessionId) {
      sessionId = obj.sessionId
    }
    if (!cwd && typeof obj.cwd === 'string' && obj.cwd) {
      cwd = obj.cwd
    }

    const type = typeof obj.type === 'string' ? obj.type : undefined

    // Pi / DevTerm session header
    if (type === 'session') {
      if (typeof obj.id === 'string' && obj.id) sessionId = obj.id
      if (typeof obj.cwd === 'string' && obj.cwd) cwd = obj.cwd
      continue
    }

    // Codex session metadata header
    if (type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
      const p = obj.payload as Record<string, unknown>
      if (typeof p.id === 'string' && p.id) sessionId = p.id
      if (typeof p.cwd === 'string' && p.cwd) cwd = p.cwd
      const pts = parseTimestamp(p.timestamp, ts)
      if (createdAt === undefined || pts < createdAt) createdAt = pts
      continue
    }

    // Pi compaction / branch summary or Claude summary
    if (
      (type === 'compaction' || type === 'branch_summary' || type === 'summary') &&
      typeof obj.summary === 'string'
    ) {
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

    // Pi `type: 'message'` OR Claude Code `type: 'user' | 'assistant'` with `message`
    if (
      (type === 'message' || type === 'user' || type === 'assistant') &&
      obj.message &&
      typeof obj.message === 'object'
    ) {
      if (obj.isMeta === true || obj.isSidechain === true) continue
      const msg = obj.message as Record<string, unknown>
      const role = typeof msg.role === 'string' ? msg.role : type !== 'message' ? type : undefined
      const msgTs = parseTimestamp(msg.timestamp ?? obj.timestamp, ts)
      const text = clampText(extractTextContent(msg.content), MAX_ENTRY_TEXT)
      if (!text) continue
      if (role === 'user') {
        if (isClaudeSystemWrapper(text)) continue
        entries.push({
          id:
            typeof obj.uuid === 'string'
              ? `native-${obj.uuid}`
              : typeof obj.id === 'string'
                ? `native-${obj.id}`
                : `native-${idx}`,
          ts: msgTs,
          kind: 'user_prompt',
          role: 'user',
          text,
          source: 'native'
        })
      } else if (role === 'assistant') {
        entries.push({
          id:
            typeof obj.uuid === 'string'
              ? `native-${obj.uuid}`
              : typeof obj.id === 'string'
                ? `native-${obj.id}`
                : `native-${idx}`,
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

    // Codex `response_item`
    if (type === 'response_item' && obj.payload && typeof obj.payload === 'object') {
      const p = obj.payload as Record<string, unknown>
      if (p.type === 'message' && typeof p.role === 'string') {
        const text = clampText(extractTextContent(p.content), MAX_ENTRY_TEXT)
        if (!text) continue
        if (p.role === 'user') {
          entries.push({
            id: `native-${idx}`,
            ts,
            kind: 'user_prompt',
            role: 'user',
            text,
            source: 'native'
          })
        } else if (p.role === 'assistant') {
          entries.push({
            id: `native-${idx}`,
            ts,
            kind: 'assistant_message',
            role: 'assistant',
            text,
            source: 'native'
          })
        }
      } else if (p.type === 'function_call' && typeof p.name === 'string') {
        const argText = typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.arguments ?? '')
        const text = clampText(argText || p.name, 600)
        if (text) {
          entries.push({
            id: `native-${idx}`,
            ts,
            kind: 'tool_call',
            role: 'tool',
            tool: p.name,
            ok: true,
            text,
            source: 'native'
          })
        }
      }
      continue
    }

    // Codex `event_msg` (`user_message` / `agent_message`)
    if (type === 'event_msg' && obj.payload && typeof obj.payload === 'object') {
      const p = obj.payload as Record<string, unknown>
      if (p.type === 'user_message' && typeof p.message === 'string') {
        const text = clampText(p.message, MAX_ENTRY_TEXT)
        if (text) {
          entries.push({
            id: `native-${idx}`,
            ts,
            kind: 'user_prompt',
            role: 'user',
            text,
            source: 'native'
          })
        }
      } else if (p.type === 'agent_message' && typeof p.message === 'string') {
        const text = clampText(p.message, MAX_ENTRY_TEXT)
        if (text) {
          entries.push({
            id: `native-${idx}`,
            ts,
            kind: 'assistant_message',
            role: 'assistant',
            text,
            source: 'native'
          })
        }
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
 * Parse a local JSONL transcript file defensively (Pi / DevTerm / Claude / Codex).
 */
export function parseNativeTranscript(
  filePath: string,
  fallbackMtimeMs = Date.now()
): ParsedNativeTranscript {
  let updatedAt = fallbackMtimeMs
  let raw: string
  try {
    const st = statSync(filePath)
    updatedAt = st.mtimeMs
    if (!st.isFile() || st.size === 0) return { updatedAt, entries: [] }
    const full = readFileSync(filePath, 'utf8')
    raw = full.length > MAX_NATIVE_BYTES ? full.slice(full.length - MAX_NATIVE_BYTES) : full
  } catch {
    return { updatedAt, entries: [] }
  }
  return parseTranscriptContent(raw, updatedAt)
}

/**
 * Scan a transcript directory up to `maxDepth` for JSONL files, returning the
 * most recently modified files capped at `MAX_FILES_PER_NATIVE_SOURCE`.
 */
function listNativeTranscriptFiles(dir: string, maxDepth = 2): string[] {
  if (!existsSync(dir)) return []
  const found: Array<{ path: string; mtimeMs: number }> = []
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
        if (st.isFile() && name.endsWith('.jsonl') && st.size > 0) {
          found.push({ path: full, mtimeMs: st.mtimeMs })
        } else if (st.isDirectory() && depth < maxDepth) {
          walk(full, depth + 1)
        }
      } catch {
        /* ignore unreadable entries */
      }
    }
  }
  walk(dir, 0)
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found.slice(0, MAX_FILES_PER_NATIVE_SOURCE).map((f) => f.path)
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
  const recent = meaningful.slice(-24)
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
    const limit = e.kind === 'user_prompt' || e.kind === 'assistant_message' ? 400 : 240
    const snippet = clampText(e.text.replace(/\s+/g, ' '), limit)
    const row = `- **${label}:** ${snippet}`
    if (used + row.length + 1 > MAX_BRIEF_CHARS && kept.length > 0) break
    kept.unshift(row)
    used += row.length + 1
  }
  lines.push(...kept)
  return lines.join('\n')
}

/**
 * Build a concise continuity brief directly from in-memory `AgentChatMessage[]`
 * (used when switching agent kinds mid-conversation so the new CLI inherits
 * what was already discussed).
 */
export function buildMessagesContinuityBrief(
  messages: readonly AgentChatMessage[],
  title?: string
): string {
  const rows: string[] = []
  for (const m of messages.slice(-20)) {
    if (m.role === 'system') continue
    const text = m.parts
      .map((p) => {
        if (p.type === 'text') return p.text
        if (p.type === 'tool') {
          return `[tool ${p.name}${p.summary ? `: ${p.summary}` : ''}${p.status === 'error' ? ' (failed)' : ''}]`
        }
        return ''
      })
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text) continue
    const label = m.role === 'user' ? 'User' : 'Assistant'
    rows.push(`- **${label}:** ${clampText(text, 380)}`)
  }
  if (rows.length === 0) return ''
  const header = [
    '## Conversation Context (DevTerm)',
    title ? `Continuing conversation: **${title}**` : 'Continuing the active conversation.',
    'The messages below happened earlier in this chat before switching agents or resuming. Continue seamlessly without repeating completed work.',
    ''
  ]
  const lines = [...header]
  let used = lines.join('\n').length
  const kept: string[] = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    if (used + row.length + 1 > MAX_BRIEF_CHARS && kept.length > 0) break
    kept.unshift(row)
    used += row.length + 1
  }
  return [...lines, ...kept].join('\n')
}

function sanitizeChatPart(part: AgentChatPart): AgentChatPart {
  if (part.type === 'text') {
    return { type: 'text', text: redactSecrets(part.text).slice(0, 24_000) }
  }
  if (part.type === 'thinking') {
    return { type: 'thinking', text: redactSecrets(part.text).slice(0, 8_000), done: true }
  }
  if (part.type === 'tool') {
    return {
      type: 'tool',
      callId: part.callId,
      name: part.name,
      ...(part.summary ? { summary: redactSecrets(part.summary).slice(0, 400) } : {}),
      ...(part.args ? { args: redactSecrets(part.args).slice(0, 2_000) } : {}),
      ...(part.output ? { output: redactSecrets(part.output).slice(0, 4_000) } : {}),
      status: part.status === 'running' ? 'completed' : part.status
    }
  }
  return {
    type: 'error',
    message: redactSecrets(part.message).slice(0, 2_000),
    recoverable: part.recoverable
  }
}

function sanitizeChatMessages(messages: readonly AgentChatMessage[]): AgentChatMessage[] {
  return messages
    .filter((m) => m && typeof m.id === 'string' && Array.isArray(m.parts))
    .slice(-MAX_CHAT_MESSAGES)
    .map((m) => ({
      id: m.id,
      role: m.role,
      createdAt: m.createdAt,
      ...(m.completedAt !== undefined ? { completedAt: m.completedAt } : {}),
      ...(m.kind ? { kind: m.kind } : {}),
      ...(m.model ? { model: m.model } : {}),
      ...(m.mentions?.length ? { mentions: m.mentions } : {}),
      ...(m.images?.length ? { images: m.images } : {}),
      ...(m.files?.length ? { files: m.files } : {}),
      parts: m.parts.map(sanitizeChatPart),
      status: m.status === 'streaming' ? 'done' : m.status
    }))
}

/**
 * Reconstruct structured `AgentChatMessage[]` from generic `AgentHistoryEntry[]`
 * so CLI-mode transcripts and external native sessions (`~/.claude`, `~/.codex`,
 * `~/.pi`, remote-host sessions) render cleanly when resumed in `AgentChatPane`.
 */
export function historyEntriesToChatMessages(
  session: AgentHistorySession,
  entries: readonly AgentHistoryEntry[]
): AgentChatMessage[] {
  const messages: AgentChatMessage[] = []
  let pendingAssistant: AgentChatMessage | null = null

  const flushAssistant = () => {
    if (pendingAssistant && pendingAssistant.parts.length > 0) {
      messages.push(pendingAssistant)
    }
    pendingAssistant = null
  }

  const ensureAssistant = (ts: number, id: string): AgentChatMessage => {
    if (!pendingAssistant) {
      pendingAssistant = {
        id: `hist-${id}`,
        role: 'assistant',
        createdAt: ts,
        completedAt: ts,
        kind: session.kind,
        model: session.model,
        parts: [],
        status: 'done'
      }
    }
    pendingAssistant.completedAt = Math.max(pendingAssistant.completedAt ?? ts, ts)
    return pendingAssistant
  }

  for (const e of entries) {
    if (e.kind === 'user_prompt') {
      flushAssistant()
      messages.push({
        id: `hist-${e.id}`,
        role: 'user',
        createdAt: e.ts,
        kind: session.kind,
        parts: [{ type: 'text', text: e.text }],
        status: 'done'
      })
    } else if (e.kind === 'assistant_message' || e.kind === 'output_excerpt') {
      const msg = ensureAssistant(e.ts, e.id)
      const last = msg.parts[msg.parts.length - 1]
      if (last && last.type === 'text') {
        last.text += `\n\n${e.text}`
      } else {
        msg.parts.push({ type: 'text', text: e.text })
      }
    } else if (e.kind === 'tool_call') {
      const msg = ensureAssistant(e.ts, e.id)
      msg.parts.push({
        type: 'tool',
        callId: `hist-${e.id}`,
        name: e.tool || 'tool',
        summary: e.text.replace(/\s+/g, ' ').slice(0, 160),
        output: e.text.length > 160 ? e.text : undefined,
        status: e.ok === false ? 'error' : 'completed'
      })
    } else if (e.kind === 'summary') {
      flushAssistant()
      messages.push({
        id: `hist-${e.id}`,
        role: 'system',
        createdAt: e.ts,
        parts: [{ type: 'text', text: `**Session summary:** ${e.text}` }],
        status: 'done'
      })
    }
  }
  flushAssistant()
  return messages.slice(-MAX_CHAT_MESSAGES)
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
  private readonly baseDir: string
  private readonly indexPath: string
  private readonly logDir: string
  private readonly chatDir: string
  private readonly nativeSessionDir: string
  private readonly scanGlobalCliHomes: boolean
  private readonly extraNativeSources: NativeScanSource[]
  private readonly onChanged?: () => void
  private loaded = false
  private lastNativeSyncAt = 0
  private sessions: AgentHistorySession[] = []

  constructor(opts: AgentHistoryStoreOptions) {
    this.baseDir = opts.baseDir
    this.indexPath = join(opts.baseDir, INDEX_FILE)
    this.logDir = join(opts.baseDir, LOG_DIR)
    this.chatDir = join(opts.baseDir, CHAT_DIR)
    this.nativeSessionDir = opts.nativeSessionDir
    this.scanGlobalCliHomes = opts.scanGlobalCliHomes === true
    this.extraNativeSources = opts.extraNativeSources ?? []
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
          this.removeChatFile(s.id)
        }
      }
      const payload: IndexPayload = { version: 1, sessions: this.sessions }
      const serialized = JSON.stringify(payload, null, 2)
      const tmp = `${this.indexPath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`
      writeFileSync(tmp, serialized, 'utf8')
      try {
        renameSync(tmp, this.indexPath)
      } catch {
        // Windows renameSync over an open/indexed file can throw EPERM/EBUSY.
        // Fall back to direct overwrite so history saves are never silently lost.
        writeFileSync(this.indexPath, serialized, 'utf8')
        try {
          if (existsSync(tmp)) unlinkSync(tmp)
        } catch {
          /* ignore temp cleanup */
        }
      }
    } catch (err) {
      console.warn('[agent-history] failed to save index:', err)
    }
    this.onChanged?.()
  }

  private logPath(id: string): string {
    return join(this.logDir, `${safeFileId(id)}.jsonl`)
  }

  private chatPath(id: string): string {
    return join(this.chatDir, `${safeFileId(id)}.json`)
  }

  private removeLogFile(id: string): void {
    try {
      const path = this.logPath(id)
      if (existsSync(path)) unlinkSync(path)
    } catch {
      /* ignore */
    }
  }

  private removeChatFile(id: string): void {
    try {
      const path = this.chatPath(id)
      if (existsSync(path)) unlinkSync(path)
    } catch {
      /* ignore */
    }
  }

  /** Persist structured chat messages for seamless continuation in `AgentChatPane`. */
  saveChatMessages(historyId: string, messages: readonly AgentChatMessage[]): void {
    this.ensureLoaded()
    const session = this.sessions.find((s) => s.id === historyId)
    if (!session) return
    try {
      mkdirSync(this.chatDir, { recursive: true })
      const clean = sanitizeChatMessages(messages)
      const serialized = JSON.stringify({ version: 1, messages: clean })
      const target = this.chatPath(historyId)
      const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`
      writeFileSync(tmp, serialized, 'utf8')
      try {
        renameSync(tmp, target)
      } catch {
        writeFileSync(target, serialized, 'utf8')
        try {
          if (existsSync(tmp)) unlinkSync(tmp)
        } catch {
          /* ignore */
        }
      }
    } catch (err) {
      console.warn('[agent-history] failed to save chat messages:', err)
    }
  }

  /**
   * Load structured chat messages for a saved history session.
   * Prefers the persisted Chat snapshot when present; otherwise reconstructs
   * messages cleanly from the session's DevTerm/native JSONL entries.
   */
  loadChatMessages(historyId: string): AgentChatMessage[] {
    this.syncNativeTranscripts()
    const session = this.sessions.find((s) => s.id === historyId)
    if (!session) return []
    const path = this.chatPath(historyId)
    if (existsSync(path)) {
      try {
        const raw = readFileSync(path, 'utf8')
        const parsed = JSON.parse(raw) as { messages?: unknown }
        if (Array.isArray(parsed?.messages) && parsed.messages.length > 0) {
          return sanitizeChatMessages(parsed.messages as AgentChatMessage[])
        }
      } catch {
        /* fall back to reconstructing from entries */
      }
    }
    const detail = this.buildDetail(session)
    return historyEntriesToChatMessages(detail.session, detail.entries)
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
    } catch (err) {
      console.warn('[agent-history] failed to write log:', err)
    }
  }

  private appendLogLine(id: string, entry: AgentHistoryEntry): void {
    try {
      mkdirSync(this.logDir, { recursive: true })
      appendFileSync(this.logPath(id), JSON.stringify(entry) + '\n', 'utf8')
    } catch (err) {
      console.warn('[agent-history] failed to append log:', err)
    }
  }

  private nativeSources(): NativeScanSource[] {
    const sources: NativeScanSource[] = []
    const seen = new Set<string>()
    const add = (src: NativeScanSource) => {
      const key = `${src.kind}:${src.dir.toLowerCase()}`
      if (seen.has(key)) return
      seen.add(key)
      sources.push(src)
    }

    add({ dir: this.nativeSessionDir, kind: 'devterm', maxDepth: 2 })
    // Persistent DevTerm-managed CLI homes.
    add({ dir: join(this.baseDir, 'agent-homes', 'codex', 'sessions'), kind: 'codex', maxDepth: 4 })
    add({ dir: join(this.baseDir, 'agent-homes', 'kimi', 'sessions'), kind: 'kimi', maxDepth: 4 })
    for (const extra of this.extraNativeSources) add(extra)

    if (this.scanGlobalCliHomes) {
      const home = homedir()
      const piDir = process.env.PI_CODING_AGENT_DIR?.trim()
      if (piDir) add({ dir: join(piDir, 'sessions'), kind: 'pi', maxDepth: 2 })
      add({ dir: join(home, '.pi', 'agent', 'sessions'), kind: 'pi', maxDepth: 2 })

      const claudeDir = process.env.CLAUDE_CONFIG_DIR?.trim()
      if (claudeDir) add({ dir: join(claudeDir, 'projects'), kind: 'claude', maxDepth: 2 })
      add({ dir: join(home, '.claude', 'projects'), kind: 'claude', maxDepth: 2 })

      const codexHome = process.env.CODEX_HOME?.trim()
      if (codexHome) add({ dir: join(codexHome, 'sessions'), kind: 'codex', maxDepth: 4 })
      add({ dir: join(home, '.codex', 'sessions'), kind: 'codex', maxDepth: 4 })

      const kimiHome = process.env.KIMI_CODE_HOME?.trim()
      if (kimiHome) add({ dir: join(kimiHome, 'sessions'), kind: 'kimi', maxDepth: 4 })
      add({ dir: join(home, '.kimi-code', 'sessions'), kind: 'kimi', maxDepth: 4 })
      add({ dir: join(home, '.kimi', 'sessions'), kind: 'kimi', maxDepth: 4 })
    }
    return sources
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

  /** Ensure any pre-existing native CLI JSONL transcripts are indexed. */
  syncNativeTranscripts(force = false): void {
    this.ensureLoaded()
    const now = Date.now()
    if (!force && now - this.lastNativeSyncAt < NATIVE_SYNC_COOLDOWN_MS) return
    this.lastNativeSyncAt = now

    let dirty = false
    const seenPaths = new Set<string>()
    for (const src of this.nativeSources()) {
      const files = listNativeTranscriptFiles(src.dir, src.maxDepth ?? 2)
      for (const file of files) {
        if (seenPaths.has(file)) continue
        seenPaths.add(file)

        const existingByPath = this.sessions.find((s) => s.nativeTranscriptPath === file)
        if (existingByPath) {
          try {
            const st = statSync(file)
            if (st.mtimeMs <= existingByPath.updatedAt && existingByPath.entryCount > 0) {
              continue
            }
          } catch {
            continue
          }
        }

        const parsed = parseNativeTranscript(file)
        if (parsed.entries.length === 0 && !existingByPath && src.dir !== this.nativeSessionDir) {
          // Skip empty/metadata-only external CLI files.
          continue
        }
        const baseId = basename(file, '.jsonl')
        const nativeId = parsed.sessionId || baseId
        const existing =
          existingByPath ||
          this.sessions.find(
            (s) =>
              s.nativeTranscriptPath === file ||
              (s.nativeSessionId === nativeId &&
                (src.dir === this.nativeSessionDir || s.kind === src.kind)) ||
              s.id === nativeId
          )

        if (existing) {
          if (!existing.nativeTranscriptPath || !existing.hasNativeTranscript) {
            existing.nativeTranscriptPath = file
            existing.hasNativeTranscript = true
            dirty = true
          }
          if (parsed.updatedAt > existing.updatedAt) {
            existing.updatedAt = parsed.updatedAt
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

        const hostMeta = parsed.cwd ? readWorkspaceHostMeta(parsed.cwd) : null
        const isRemote = Boolean(hostMeta) || nativeId.startsWith('remote-')
        const sessionKind: 'local' | 'remote' = isRemote ? 'remote' : 'local'
        const hostLabel = hostMeta?.hostLabel
          ? hostMeta.hostLabel
          : isRemote
            ? (hostMeta?.hostKey ?? nativeId).replace(/^remote-/, '')
            : 'local'
        const sum = summarizeSession(parsed.entries)
        const firstPrompt = parsed.entries.find((e) => e.kind === 'user_prompt')?.text
        const recordId =
          src.dir === this.nativeSessionDir
            ? nativeId
            : `${src.kind}-${safeFileId(nativeId).slice(0, 80)}`
        if (this.sessions.some((s) => s.id === recordId)) continue

        this.sessions.push({
          id: recordId,
          title: firstPrompt
            ? deriveTitleFromPrompt(firstPrompt)
            : defaultTitle({
                sessionKind,
                hostLabel,
                cwd: parsed.cwd,
                kind: src.kind
              }),
          kind: src.kind,
          sessionKind,
          memoryKey: hostMeta?.hostKey ?? nativeId,
          nativeSessionId: nativeId,
          nativeTranscriptPath: file,
          origin: src.dir === this.nativeSessionDir ? 'devterm' : 'local-native',
          connectionId: hostMeta?.connectionId,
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
    }
    if (dirty) this.saveIndex()
  }

  /**
   * Merge sessions discovered directly on a connected remote SSH host into the
   * history index (preserving user renames and already-fetched transcripts).
   */
  upsertRemoteDiscoveredSessions(items: RemoteDiscoveredSessionInput[]): AgentHistorySession[] {
    this.ensureLoaded()
    let dirty = false
    const touched: AgentHistorySession[] = []

    for (const item of items) {
      const digest = createHash('sha256')
        .update(`${item.hostKey}:${item.remoteTranscriptPath}`)
        .digest('hex')
        .slice(0, 16)
      const id = `remote-host-${item.kind}-${digest}`
      const existing = this.sessions.find(
        (s) =>
          s.id === id ||
          (s.origin === 'remote-host' &&
            s.remoteTranscriptPath === item.remoteTranscriptPath &&
            s.hostLabel === item.hostLabel)
      )
      if (existing) {
        existing.updatedAt = Math.max(existing.updatedAt, item.updatedAt)
        if (item.cwd && !existing.cwd) existing.cwd = item.cwd
        if (item.connectionId && !existing.connectionId) existing.connectionId = item.connectionId
        if (item.nativeSessionId && !existing.nativeSessionId) {
          existing.nativeSessionId = item.nativeSessionId
        }
        if (item.preview && !existing.preview) existing.preview = clampText(item.preview, 120)
        if (item.title && !existing.customTitle && existing.entryCount === 0) {
          existing.title = deriveTitleFromPrompt(item.title)
        }
        if (item.entryCount && item.entryCount > existing.entryCount) {
          existing.entryCount = item.entryCount
        }
        dirty = true
        touched.push({ ...existing })
        continue
      }

      const rec: AgentHistorySession = {
        id,
        title: item.title
          ? deriveTitleFromPrompt(item.title)
          : defaultTitle({
              sessionKind: 'remote',
              hostLabel: item.hostLabel,
              cwd: item.cwd,
              kind: item.kind
            }),
        kind: item.kind,
        sessionKind: 'remote',
        memoryKey: item.hostKey,
        nativeSessionId: item.nativeSessionId,
        remoteTranscriptPath: item.remoteTranscriptPath,
        origin: 'remote-host',
        connectionId: item.connectionId,
        hostLabel: item.hostLabel,
        cwd: item.cwd,
        createdAt: item.createdAt ?? item.updatedAt,
        updatedAt: item.updatedAt,
        active: false,
        entryCount: item.entryCount ?? 0,
        preview: item.preview ? clampText(item.preview, 120) : undefined,
        hasNativeTranscript: true
      }
      this.sessions.push(rec)
      dirty = true
      touched.push({ ...rec })
    }

    if (dirty) this.saveIndex()
    return touched
  }

  /**
   * Hydrate a remote-host session record with raw JSONL transcript content
   * fetched over SSH/SFTP, caching parsed entries locally for inspection and
   * continuity-brief injection on resume.
   */
  hydrateRemoteTranscript(
    historyId: string,
    rawContent: string,
    mtimeMs?: number
  ): AgentHistoryDetail | null {
    this.ensureLoaded()
    const session = this.sessions.find((s) => s.id === historyId)
    if (!session) return null
    const parsed = parseTranscriptContent(rawContent, mtimeMs ?? session.updatedAt)
    if (parsed.sessionId && !session.nativeSessionId) session.nativeSessionId = parsed.sessionId
    if (parsed.cwd && !session.cwd) session.cwd = parsed.cwd
    if (parsed.createdAt) session.createdAt = Math.min(session.createdAt, parsed.createdAt)
    if (parsed.updatedAt > session.updatedAt) session.updatedAt = parsed.updatedAt

    if (parsed.entries.length > 0) {
      this.writeLog(session.id, parsed.entries)
      session.entryCount = Math.max(session.entryCount, parsed.entries.length)
      const firstPrompt = parsed.entries.find((e) => e.kind === 'user_prompt')?.text
      if (firstPrompt && !session.customTitle) {
        session.title = deriveTitleFromPrompt(firstPrompt)
      }
      const sum = summarizeSession(parsed.entries)
      if (sum.preview) session.preview = sum.preview
      if (sum.summary) session.summary = sum.summary
      session.hasNativeTranscript = true
      this.saveIndex()
    }
    return this.buildDetail(session)
  }

  /** Remove a newly created empty record if agent launch failed before spawn. */
  discardIfEmpty(historyId: string): void {
    this.ensureLoaded()
    const idx = this.sessions.findIndex((s) => s.id === historyId)
    if (idx === -1) return
    const s = this.sessions[idx]
    if (s.entryCount > 0 || s.hasNativeTranscript) return
    this.sessions.splice(idx, 1)
    this.removeLogFile(historyId)
    this.removeChatFile(historyId)
    this.saveIndex()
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
    isNewRecord: boolean
  } {
    this.syncNativeTranscripts(true)
    const now = Date.now()

    let target: AgentHistorySession | undefined
    if (input.resumeHistoryId) {
      target = this.sessions.find((s) => s.id === input.resumeHistoryId)
    }
    if (!target && !input.freshSession && input.resumeSessions) {
      // Prefer the most recently updated inactive (or same-pane) record sharing
      // this host/folder memoryKey; never hijack a live record owned by another pane.
      const candidates = this.sessions
        .filter(
          (s) =>
            s.memoryKey === input.defaultMemoryKey &&
            s.sessionKind === input.sessionKind &&
            !(s.active && s.lastLiveSessionId && s.lastLiveSessionId !== input.liveSessionId)
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
      // Prefer same agent kind first, then fall back to cross-agent continuity.
      // A custom CLI gets no continuity brief, so it must not take over another
      // agent's record.
      target =
        candidates.find((s) => s.kind === input.kind) ??
        (isCustomAgentKind(input.kind) ? undefined : candidates[0])
    }

    if (target) {
      const nativeSessionId = target.nativeSessionId || target.memoryKey || input.defaultMemoryKey
      target.nativeSessionId = nativeSessionId
      target.nativeTranscriptPath =
        target.nativeTranscriptPath || this.findNativeTranscriptPath(nativeSessionId)
      target.hasNativeTranscript = Boolean(
        (target.nativeTranscriptPath && existsSync(target.nativeTranscriptPath)) ||
          target.remoteTranscriptPath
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
        memoryHint,
        isNewRecord: false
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
      memoryKey: input.defaultMemoryKey,
      nativeSessionId,
      origin: 'devterm',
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
        : `Started new session "${session.title}" — history is being saved.`,
      isNewRecord: true
    }
  }

  /** Update session metadata (e.g. nativeSessionId learned mid-chat, model, cwd). */
  updateSessionMeta(
    historyId: string,
    patch: {
      nativeSessionId?: string
      kind?: AgentKind
      model?: string
      cwd?: string
      hostLabel?: string
      connectionId?: string
      lastLiveSessionId?: string
      active?: boolean
    }
  ): AgentHistorySession | null {
    this.ensureLoaded()
    const session = this.sessions.find((s) => s.id === historyId)
    if (!session) return null
    let changed = false
    if (patch.nativeSessionId && session.nativeSessionId !== patch.nativeSessionId) {
      session.nativeSessionId = patch.nativeSessionId
      changed = true
    }
    if (patch.kind && session.kind !== patch.kind) {
      session.kind = patch.kind
      changed = true
    }
    if (patch.model && session.model !== patch.model) {
      session.model = patch.model
      changed = true
    }
    if (patch.cwd && session.cwd !== patch.cwd) {
      session.cwd = patch.cwd
      changed = true
    }
    if (patch.hostLabel && session.hostLabel !== patch.hostLabel) {
      session.hostLabel = patch.hostLabel
      changed = true
    }
    if (patch.connectionId && session.connectionId !== patch.connectionId) {
      session.connectionId = patch.connectionId
      changed = true
    }
    if (patch.lastLiveSessionId && session.lastLiveSessionId !== patch.lastLiveSessionId) {
      session.lastLiveSessionId = patch.lastLiveSessionId
      changed = true
    }
    if (patch.active !== undefined && Boolean(session.active) !== patch.active) {
      session.active = patch.active
      changed = true
    }
    if (changed) {
      session.updatedAt = Math.max(session.updatedAt, Date.now())
      this.saveIndex()
    }
    return { ...session }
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
    const last = log[log.length - 1]
    if (last && last.kind === full.kind && last.text === full.text && full.kind === 'output_excerpt') {
      return last
    }
    log.push(full)
    if (log.length > MAX_LOG_ENTRIES) {
      this.writeLog(historyId, log)
    } else {
      this.appendLogLine(historyId, full)
    }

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
    const hostQ = filter?.host?.trim().toLowerCase()
    return this.sessions
      .filter((s) => {
        if (filter?.kind && s.kind !== filter.kind) return false
        if (filter?.sessionKind && s.sessionKind !== filter.sessionKind) return false
        if (filter?.connectionId && s.connectionId !== filter.connectionId) return false
        if (filter?.cwd && s.cwd && s.cwd.toLowerCase() !== filter.cwd.toLowerCase()) return false
        if (hostQ) {
          const hostHay = [s.hostLabel, s.memoryKey, s.connectionId ?? '', s.sessionKind]
            .join(' ')
            .toLowerCase()
          if (!hostHay.includes(hostQ)) return false
        }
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

  /**
   * Full-text search across saved agent session transcripts across ALL hosts
   * (local workstation and every SSH host in history).
   */
  searchHistory(opts: {
    query: string
    host?: string
    sessionKind?: 'local' | 'remote'
    kind?: AgentKind
    limit?: number
  }): AgentHistorySearchHit[] {
    const rawQ = opts.query.trim().toLowerCase()
    if (!rawQ) return []
    const terms = rawQ.split(/\s+/).filter(Boolean)
    const maxHits = Math.max(1, Math.min(opts.limit ?? 20, 50))
    const candidates = this.list({
      host: opts.host,
      sessionKind: opts.sessionKind,
      kind: opts.kind
    })
    const hits: AgentHistorySearchHit[] = []

    const matchesAll = (text: string): boolean => {
      const lower = text.toLowerCase()
      return terms.every((t) => lower.includes(t))
    }

    for (const s of candidates) {
      if (hits.length >= maxHits) break
      const detail = this.buildDetail(s)
      let sessionMatched = 0
      // Scan entries most-recent first so fresh findings rank ahead of stale ones.
      for (let i = detail.entries.length - 1; i >= 0; i--) {
        const e = detail.entries[i]
        if (e.kind === 'system') continue
        const hay = `${e.tool ?? ''} ${e.text}`
        if (!matchesAll(hay)) continue
        const normalized = e.text.replace(/\s+/g, ' ').trim()
        const firstIdx = normalized.toLowerCase().indexOf(terms[0])
        const start = Math.max(0, firstIdx - 80)
        const slice = normalized.slice(start, start + 260)
        const excerpt = `${start > 0 ? '…' : ''}${slice}${start + 260 < normalized.length ? '…' : ''}`
        hits.push({
          sessionId: s.id,
          title: s.title,
          hostLabel: s.hostLabel,
          sessionKind: s.sessionKind,
          cwd: s.cwd,
          kind: s.kind,
          updatedAt: s.updatedAt,
          entryKind: e.kind,
          tool: e.tool,
          ts: e.ts,
          excerpt
        })
        sessionMatched += 1
        if (sessionMatched >= 3 || hits.length >= maxHits) break
      }

      if (sessionMatched === 0 && hits.length < maxHits) {
        const metaHay = `${s.title} ${s.hostLabel} ${s.cwd ?? ''} ${s.summary ?? ''} ${s.preview ?? ''}`
        if (matchesAll(metaHay)) {
          hits.push({
            sessionId: s.id,
            title: s.title,
            hostLabel: s.hostLabel,
            sessionKind: s.sessionKind,
            cwd: s.cwd,
            kind: s.kind,
            updatedAt: s.updatedAt,
            entryKind: 'summary',
            ts: s.updatedAt,
            excerpt: clampText(s.summary || s.preview || s.title, 260)
          })
        }
      }
    }

    return hits
  }

  /**
   * Build a bounded cross-host digest of recent previous agent sessions across
   * the current host AND all other hosts in DevTerm so every agent has
   * immediate awareness of prior work done anywhere in the operator's fleet.
   */
  buildCrossHostContextBrief(opts?: {
    excludeHistoryId?: string
    currentHostKey?: string
    currentHostLabel?: string
    hasMcpHistoryTools?: boolean
    toolPrefix?: string
    maxChars?: number
  }): string {
    const all = this.list().filter(
      (s) =>
        s.id !== opts?.excludeHistoryId &&
        (s.entryCount > 0 || Boolean(s.summary) || Boolean(s.preview) || Boolean(s.hasNativeTranscript))
    )
    if (all.length === 0) return ''

    const maxChars = opts?.maxChars ?? MAX_CROSS_HOST_BRIEF_CHARS
    const isSameHost = (s: AgentHistorySession): boolean => {
      if (opts?.currentHostKey && s.memoryKey === opts.currentHostKey) return true
      if (
        opts?.currentHostLabel &&
        s.hostLabel.toLowerCase() === opts.currentHostLabel.toLowerCase()
      ) {
        return true
      }
      return false
    }

    const sameHost = all.filter(isSameHost).slice(0, 6)
    const otherHosts = all.filter((s) => !isSameHost(s)).slice(0, 12)
    const prioritized = [...sameHost, ...otherHosts]
    if (prioritized.length === 0) return ''

    const prefix = opts?.toolPrefix ?? ''
    const t = (name: string) => `\`${prefix}${name}\``
    const lines: string[] = [
      '## Previous Sessions Across All Hosts (DevTerm Memory)',
      'Recent agent sessions recorded in DevTerm across this host and other hosts in the workspace.'
    ]
    if (opts?.hasMcpHistoryTools) {
      lines.push(
        `Use ${t('list_agent_sessions')}, ${t('search_agent_history')}, and ${t('read_agent_session')} to inspect full transcripts from any host whenever prior work, configs, or fixes may be relevant.`
      )
    }

    let used = lines.join('\n').length
    const formatRow = (s: AgentHistorySession): string => {
      const when = new Date(s.updatedAt).toISOString().replace('T', ' ').slice(0, 16) + 'Z'
      const where =
        s.sessionKind === 'local'
          ? `local${s.cwd ? ` (${s.cwd})` : ''}`
          : `${s.hostLabel}${s.cwd ? ` (${s.cwd})` : ''}`
      const note = clampText((s.summary || s.preview || '').replace(/\s+/g, ' '), 150)
      return `- [\`${s.id}\`] **${where}** · ${s.kind} · ${when} — **${s.title}**${note ? `: ${note}` : ''}`
    }

    const appendGroup = (heading: string, items: AgentHistorySession[]) => {
      if (items.length === 0) return
      const groupRows: string[] = []
      const headingBlock = `\n### ${heading}`
      if (used + headingBlock.length + 1 > maxChars) return
      used += headingBlock.length + 1
      for (const s of items) {
        const row = formatRow(s)
        if (used + row.length + 1 > maxChars) break
        groupRows.push(row)
        used += row.length + 1
      }
      if (groupRows.length > 0) {
        lines.push('', `### ${heading}`, ...groupRows)
      }
    }

    if (sameHost.length > 0) {
      appendGroup('Earlier on this host', sameHost)
    }
    if (otherHosts.length > 0) {
      appendGroup('Sessions on other hosts', otherHosts)
    }

    return lines.length > 3 ? lines.join('\n') : ''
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

  /** Title written by the agent. Never replaces one the operator typed. */
  setGeneratedTitle(id: string, title: string): void {
    this.ensureLoaded()
    const session = this.sessions.find((s) => s.id === id)
    if (!session || session.customTitle || session.title === title) return
    session.title = title
    this.saveIndex()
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
    this.removeChatFile(id)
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
