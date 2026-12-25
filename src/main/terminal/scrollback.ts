import { suffixWithinBytes } from './output-ring'

/** Default persisted tail; the hard cap prevents a restore file from growing with xterm. */
export const DEFAULT_PERSISTED_SCROLLBACK_LINES = 2_000
export const MAX_PERSISTED_SCROLLBACK_LINES = 10_000
export const MAX_PERSISTED_SCROLLBACK_BYTES = 2 * 1024 * 1024

/** Keep the newest raw lines while retaining ANSI bytes exactly. */
export function trimSessionScrollback(
  raw: string,
  maxLines = DEFAULT_PERSISTED_SCROLLBACK_LINES,
  maxBytes = MAX_PERSISTED_SCROLLBACK_BYTES
): string {
  if (!raw) return ''
  const lineLimit = Math.max(
    1,
    Math.min(
      MAX_PERSISTED_SCROLLBACK_LINES,
      Math.floor(Number.isFinite(maxLines) ? maxLines : DEFAULT_PERSISTED_SCROLLBACK_LINES)
    )
  )
  const byteLimit = Math.max(
    1,
    Math.min(
      MAX_PERSISTED_SCROLLBACK_BYTES,
      Math.floor(Number.isFinite(maxBytes) ? maxBytes : MAX_PERSISTED_SCROLLBACK_BYTES)
    )
  )
  // Scan backwards from the end so trimming a multi-megabyte buffer touches
  // only the retained tail instead of regex-matching every historical line.
  let pos = raw.charCodeAt(raw.length - 1) === 10 ? raw.length - 2 : raw.length - 1
  let remaining = lineLimit
  let start = 0
  while (remaining > 0 && pos >= 0) {
    const nl = raw.lastIndexOf('\n', pos)
    if (nl < 0) {
      start = 0
      break
    }
    remaining--
    if (remaining === 0) {
      start = nl + 1
      break
    }
    pos = nl - 1
  }
  const sliced = start === 0 ? raw : raw.slice(start)
  return suffixWithinBytes(sliced, byteLimit)
}
