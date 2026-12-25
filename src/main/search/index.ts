/**
 * Global Terminal Search Index (MVP)
 * Stores the most recent N lines from each session and supports simple
 * string search. Lines carry lightweight metadata for rendering results.
 *
 * The in-memory ring is the hot path. When `search.persist` is on,
 * `pushLine` also appends each line to the optional JSONL tail
 * (`./persist.ts`) so the index survives a restart. The tail is
 * rehydrated by callers via `rehydrateSession` (which then calls
 * `seedLines`).
 *
 * All ingest paths (`pushLine`, `seedLines`) run lines through `stripAnsi`
 * (`./ansi.ts`) so stored text — and therefore search results — is plain
 * text, free of the raw ANSI/VT sequences terminal output carries.
 */

import * as persist from './persist'
import { stripAnsi } from './ansi'

export interface SearchResult {
  sessionId: string
  sessionTitle: string
  lineNumber: number
  text: string
  kind: 'live' | 'history' | 'detached'
  /** Total lines ever ingested for the session (maps to a live buffer line). */
  totalLines?: number
}

interface StoredLine {
  text: string
  lower?: string
  lineNumber: number
}

interface SessionRecord {
  title: string
  /** Fixed-size circular buffer; avoids O(N) shift/renumber work per chunk. */
  lines: Array<StoredLine | undefined>
  capacity: number
  start: number
  size: number
  nextLineNumber: number
  /** Incomplete terminal line carried across PTY/SSH chunks. */
  pending: string
}

export const DEFAULT_SEARCH_INDEX_LINES = 2000
export const MIN_SEARCH_INDEX_LINES = 200
export const MAX_SEARCH_INDEX_LINES = 10_000

export function normalizeSearchIndexLines(
  value: unknown,
  fallback = DEFAULT_SEARCH_INDEX_LINES
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(MIN_SEARCH_INDEX_LINES, Math.min(MAX_SEARCH_INDEX_LINES, Math.floor(value)))
}

export class SearchIndex {
  private index = new Map<string, SessionRecord>()
  private maxLines: number

  constructor(maxLines = DEFAULT_SEARCH_INDEX_LINES) {
    this.maxLines = normalizeSearchIndexLines(maxLines)
  }

  getMaxLines(): number {
    return this.maxLines
  }

  setMaxLines(value: unknown): void {
    const next = normalizeSearchIndexLines(value, this.maxLines)
    if (next === this.maxLines) return
    this.maxLines = next
    for (const rec of this.index.values()) this.rebuildRecord(rec, next)
  }

  private rebuildRecord(rec: SessionRecord, capacity: number): void {
    const cap = rec.lines.length
    const kept: StoredLine[] = []
    for (let i = 0; i < rec.size; i++) {
      const ln = rec.lines[(rec.start + i) % cap]
      if (ln) kept.push(ln)
    }
    const slice = kept.slice(-capacity)
    rec.lines = slice
    rec.capacity = capacity
    rec.start = 0
    rec.size = slice.length
  }

  private createRecord(title: string): SessionRecord {
    return {
      title,
      lines: [],
      capacity: this.maxLines,
      start: 0,
      size: 0,
      nextLineNumber: 1,
      pending: ''
    }
  }

  private append(rec: SessionRecord, text: string): void {
    if (!text) return
    const stored: StoredLine = { text, lineNumber: rec.nextLineNumber++ }
    if (rec.size < rec.capacity) {
      if (rec.lines.length < rec.capacity && rec.start === 0) {
        rec.lines.push(stored)
      } else {
        rec.lines[(rec.start + rec.size) % rec.lines.length] = stored
      }
      rec.size++
      return
    }
    rec.lines[rec.start] = stored
    rec.start = (rec.start + 1) % rec.capacity
  }

  setSessionTitle(sessionId: string, title: string) {
    const rec = this.index.get(sessionId)
    if (rec) {
      rec.title = title
    } else {
      this.index.set(sessionId, this.createRecord(title))
    }
  }

  /** Record a new live line (called from PTY data handler). */
  pushLine(sessionId: string, text: string, titleFallback?: string) {
    if (!text) return
    let rec = this.index.get(sessionId)
    if (!rec) {
      rec = this.createRecord(titleFallback ?? sessionId)
      this.index.set(sessionId, rec)
    }
    // IPC chunks are transport batches, not terminal lines. Carry the partial
    // tail between chunks and commit only complete LF-delimited lines. Within
    // a line, a carriage return means "rewrite this line" (progress bars/TUIs),
    // so only the final visible segment is indexed.
    let start = 0
    const len = text.length
    while (start < len) {
      const nl = text.indexOf('\n', start)
      if (nl < 0) break
      // Strip a preceding '\r' from CRLF line endings without copying the whole chunk.
      const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
      let logical: string
      if (rec.pending) {
        // Handle a CR at the very end of rec.pending followed by LF at start of this chunk.
        const pend =
          nl === start && rec.pending.charCodeAt(rec.pending.length - 1) === 13
            ? rec.pending.slice(0, -1)
            : rec.pending
        logical = end > start ? pend + text.slice(start, end) : pend
        rec.pending = ''
      } else {
        logical = end > start ? text.slice(start, end) : ''
      }
      if (logical) {
        const lastCr = logical.lastIndexOf('\r')
        const visible = lastCr >= 0 ? logical.slice(lastCr + 1) : logical
        const clean = stripAnsi(visible)
        if (clean) {
          this.append(rec, clean)
          try {
            persist.push(sessionId, clean)
          } catch {
            /* persistence must never break terminal output */
          }
        }
      }
      start = nl + 1
    }

    if (start < len) {
      const tail = start === 0 ? text : text.slice(start)
      const lastCrInTail = tail.lastIndexOf('\r')
      if (lastCrInTail >= 0) {
        // Keep trailing '\r' when it's the very last character so a CRLF split
        // across chunks (`...\r` then `\n`) still discards the CR cleanly, while
        // discarding any pre-CR redraw content.
        if (lastCrInTail === tail.length - 1) {
          const prevCr = tail.lastIndexOf('\r', lastCrInTail - 1)
          const seg = prevCr >= 0 ? tail.slice(prevCr + 1) : rec.pending + tail
          rec.pending = seg
        } else {
          rec.pending = tail.slice(lastCrInTail + 1)
        }
      } else {
        rec.pending = rec.pending ? rec.pending + tail : tail
      }
      // Bound a command that streams forever without LF so search ingestion can
      // never retain an unbounded string.
      if (rec.pending.length > 16_384) rec.pending = rec.pending.slice(-16_384)
    }
  }

  /** Remove all lines for a session (on kill). */
  clearSession(sessionId: string) {
    this.index.delete(sessionId)
    void persist.clearSession(sessionId)
  }

  /**
   * Seed the index from an array of already-rendered lines (e.g. read from
   * xterm's buffer on first open). Replaces any existing lines for the session
   * so live output can append from the correct line number.
   */
  seedLines(sessionId: string, lines: string[], title: string) {
    const rec = this.createRecord(title)
    for (const text of lines.slice(-this.maxLines)) {
      const clean = stripAnsi(text)
      if (clean) this.append(rec, clean)
    }
    this.index.set(sessionId, rec)
  }

  query(q: string, limit = 50): SearchResult[] {
    if (!q.trim()) return []
    const lower = q.toLowerCase()
    const out: SearchResult[] = []
    for (const [sid, rec] of this.index.entries()) {
      const cap = rec.lines.length
      if (cap === 0) continue
      for (let i = 0; i < rec.size; i++) {
        const ln = rec.lines[(rec.start + i) % cap]
        if (!ln) continue
        const haystack = (ln.lower ??= ln.text.toLowerCase())
        if (haystack.includes(lower)) {
          out.push({
            sessionId: sid,
            sessionTitle: rec.title,
            lineNumber: ln.lineNumber,
            text: ln.text,
            kind: 'live',
            totalLines: rec.nextLineNumber
          })
          if (out.length >= limit) return out
        }
      }
    }
    return out
  }
}

// Singleton used by IPC + pty data stream.
export const globalSearchIndex = new SearchIndex()

/** Forwarded setter so the main module can wire the renderer's setting
 * without exposing the SearchIndex internals. */
export function setPersistEnabled(v: boolean): void {
  persist.setEnabled(v)
}

export function setSearchIndexMaxLines(v: unknown): void {
  globalSearchIndex.setMaxLines(v)
}

/** Rehydrate a session from its on-disk tail (returns the lines so the
 * caller can decide whether to feed them through `seedLines`). */
export async function rehydrateSession(sessionId: string): Promise<string[]> {
  return persist.rehydrate(sessionId)
}

/** Flush every pending persist write (called on app quit). */
export async function flushPersist(): Promise<void> {
  return persist.flushAll()
}
