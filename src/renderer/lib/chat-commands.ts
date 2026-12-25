import type { AgentChatSlashCommand } from '@shared/types'

export interface ActiveSlashTrigger {
  /** Index of the `/` character in the input string. */
  start: number
  /** Cursor index (exclusive end of the query). */
  end: number
  /** Text after `/` up to the cursor (before whitespace). */
  query: string
}

/**
 * Detect an active `/` slash command query right before `cursor`.
 * Triggers only when `/` is at the start of the prompt (or immediately after a
 * newline) and contains no whitespace between `/` and `cursor`, matching T3 Code
 * and CLI chat UX so normal URLs/paths inside sentences never pop the menu.
 */
export function findActiveSlashTrigger(text: string, cursor: number): ActiveSlashTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length))
  const before = text.slice(0, safeCursor)
  const lineStart = before.lastIndexOf('\n') + 1
  const line = before.slice(lineStart)
  if (!line.startsWith('/')) return null
  const query = line.slice(1)
  if (/\s/.test(query)) return null
  return { start: lineStart, end: safeCursor, query }
}

/**
 * Fuzzy-filter and rank slash commands for the active `/` query.
 * Exact prefix matches appear first, followed by substring matches, keeping
 * agent-reported commands prominent alongside DevTerm built-ins.
 */
export function filterSlashCommands(
  commands: readonly AgentChatSlashCommand[],
  query: string,
  limit = 40
): AgentChatSlashCommand[] {
  const q = query.trim().toLowerCase().replace(/^\/+/, '')
  if (!q) return commands.slice(0, limit)

  const scored: Array<{ cmd: AgentChatSlashCommand; score: number }> = []
  for (const cmd of commands) {
    const name = cmd.name.toLowerCase()
    const desc = cmd.description.toLowerCase()
    let score = -1
    if (name === q) score = 1000
    else if (name.startsWith(q)) score = 700 - name.length
    else if (name.includes(q)) score = 400 - name.indexOf(q)
    else if (desc.includes(q)) score = 150
    if (score >= 0) scored.push({ cmd, score })
  }
  scored.sort((a, b) => b.score - a.score || a.cmd.name.localeCompare(b.cmd.name))
  return scored.slice(0, limit).map((s) => s.cmd)
}

/** Replace an active `/query` trigger with `/<name> ` and return new text + cursor. */
export function insertSlashCommand(
  text: string,
  trigger: ActiveSlashTrigger,
  commandName: string
): { nextText: string; nextCursor: number } {
  const inserted = `/${commandName.replace(/^\/+/, '')}`
  const after = text.slice(trigger.end)
  const needsSpace = after.length === 0 || !/^\s/.test(after)
  const spacer = needsSpace ? ' ' : ''
  const nextText = `${text.slice(0, trigger.start)}${inserted}${spacer}${after}`
  const nextCursor = trigger.start + inserted.length + spacer.length
  return { nextText, nextCursor }
}

/**
 * Parse a leading slash command submitted as a prompt (`/<cmd> [args]`).
 * Returns null for ordinary prompts or multi-line messages not starting with `/`.
 */
export function parseSubmittedSlashCommand(
  text: string
): { name: string; args: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const match = trimmed.match(/^\/([a-zA-Z0-9][a-zA-Z0-9_:-]*)(?:\s+([\s\S]*))?$/)
  if (!match) return null
  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? '').trim()
  }
}

/** Format an effort level ID for compact display in the composer pill. */
export function formatEffortShort(effort: string | undefined): string {
  if (!effort) return 'Default'
  switch (effort.toLowerCase()) {
    case 'off':
    case 'none':
      return 'Off'
    case 'minimal':
      return 'Min'
    case 'low':
      return 'Low'
    case 'medium':
      return 'Medium'
    case 'high':
      return 'High'
    case 'xhigh':
      return 'XHigh'
    case 'max':
      return 'Max'
    case 'auto':
      return 'Auto'
    default:
      return effort
  }
}
