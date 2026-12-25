import type { AgentChatMention } from '@shared/types'

export interface ActiveAtTrigger {
  /** Index of the `@` character in the input string. */
  start: number
  /** Cursor index (exclusive end of the query). */
  end: number
  /** Text after `@` up to the cursor. */
  query: string
}

/**
 * Detect an active `@file` mention query right before `cursor`.
 * Triggers when `@` is at position 0 or immediately after whitespace / opening
 * punctuation (`(`, `[`, `{`, `"`, `'`, `` ` ``) and contains no whitespace
 * between `@` and `cursor`.
 */
export function findActiveAtTrigger(text: string, cursor: number): ActiveAtTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length))
  const before = text.slice(0, safeCursor)
  const at = before.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && !/[\s([{"'`]/.test(before[at - 1])) return null
  const query = before.slice(at + 1)
  if (/\s/.test(query)) return null
  return { start: at, end: safeCursor, query }
}

/**
 * Replace an active `@query` range with `@path ` and return the new text and
 * caret position right after the trailing space.
 */
export function insertMentionAtTrigger(
  text: string,
  trigger: ActiveAtTrigger,
  entryPath: string
): { nextText: string; nextCursor: number } {
  const inserted = `@${entryPath}`
  const after = text.slice(trigger.end)
  const needsSpace = after.length === 0 || !/^\s/.test(after)
  const spacer = needsSpace ? ' ' : ''
  const nextText = `${text.slice(0, trigger.start)}${inserted}${spacer}${after}`
  const nextCursor = trigger.start + inserted.length + spacer.length
  return { nextText, nextCursor }
}

/**
 * Extract `@path` tokens that look like workspace file/folder references from
 * free-form prompt text (skips emails like `user@example.com`).
 */
export function extractInlineMentions(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const re = /(?:^|[\s([{"'`])@([A-Za-z0-9_.\-/\\]+(?:\.[A-Za-z0-9_+-]+|\/[A-Za-z0-9_.\-/]+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const raw = m[1].replace(/[.,;:!?)\]}'"]+$/, '')
    if (!raw || raw.startsWith('@')) continue
    const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '')
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    found.push(norm)
  }
  return found
}

type MentionListener = (mention: AgentChatMention) => void
const mentionListeners = new Map<string, Set<MentionListener>>()

/** Subscribe a session's Chat composer to external file-mention pushes (e.g. File Explorer). */
export function subscribeChatMentions(sessionId: string, listener: MentionListener): () => void {
  let set = mentionListeners.get(sessionId)
  if (!set) {
    set = new Set()
    mentionListeners.set(sessionId, set)
  }
  set.add(listener)
  return () => {
    const cur = mentionListeners.get(sessionId)
    if (!cur) return
    cur.delete(listener)
    if (cur.size === 0) mentionListeners.delete(sessionId)
  }
}

/** Push a file/folder mention into the session's active Chat composer. */
export function pushChatMention(sessionId: string, mention: AgentChatMention): boolean {
  const set = mentionListeners.get(sessionId)
  if (!set || set.size === 0) return false
  for (const fn of set) fn(mention)
  return true
}
