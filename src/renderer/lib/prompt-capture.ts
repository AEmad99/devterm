/**
 * Lightweight line-buffered capture of interactive user prompts typed into an
 * AgentPane PTY. Filters out escape sequences (arrows, mouse reports, bracketed
 * paste wrappers) and control keys, supports Backspace / Ctrl+U / Ctrl+C, and
 * emits a clean prompt string on Enter (`\r`) so external CLIs leave real
 * user-prompt entries and titles in Agent History even when MCP isn't called.
 */
export function createPromptInputCapture(onPrompt: (prompt: string) => void): {
  feed: (chunk: string) => void
  reset: () => void
} {
  let buf = ''
  let inEscape = false
  let inCsi = false
  let inOsc = false

  const reset = () => {
    buf = ''
    inEscape = false
    inCsi = false
    inOsc = false
  }

  const commit = () => {
    const clean = buf.replace(/\s+/g, ' ').trim()
    buf = ''
    // Skip empty submits, 1-char confirmations (y/n), and slash TUI commands
    // that are pure navigation/status (/clear, /mcp, /help, /exit, /quit).
    if (clean.length < 3) return
    if (/^\/(?:help|mcp|clear|exit|quit|status|model|models|login|resume|new|reload)\b/i.test(clean)) {
      return
    }
    onPrompt(clean)
  }

  const feed = (chunk: string) => {
    if (!chunk) return
    // Strip bracketed-paste delimiters so pasted prompts are captured cleanly.
    const normalized = chunk.replace(/\x1b\[200~|\x1b\[201~/g, '')
    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized[i]
      const code = ch.charCodeAt(0)

      if (inOsc) {
        if (code === 0x07) {
          inOsc = false
        } else if (ch === '\\' && i > 0 && normalized[i - 1] === '\x1b') {
          inOsc = false
        }
        continue
      }
      if (inCsi) {
        // CSI final byte is in 0x40..0x7E
        if (code >= 0x40 && code <= 0x7e) {
          inCsi = false
        }
        continue
      }
      if (inEscape) {
        inEscape = false
        if (ch === '[') {
          inCsi = true
        } else if (ch === ']') {
          inOsc = true
        }
        continue
      }

      if (code === 0x1b) {
        inEscape = true
        continue
      }
      if (ch === '\r') {
        commit()
        continue
      }
      if (ch === '\n') {
        // Shift+Enter / multiline paste newline — treat as space inside prompt buffer.
        if (buf.length > 0 && !buf.endsWith(' ')) buf += ' '
        continue
      }
      if (code === 0x7f || code === 0x08) {
        // Backspace
        buf = buf.slice(0, -1)
        continue
      }
      if (code === 0x03 || code === 0x15 || code === 0x04) {
        // Ctrl+C / Ctrl+U / Ctrl+D clears pending input
        buf = ''
        continue
      }
      if (code < 0x20) {
        // Other control chars (Ctrl+A, Tab, etc.) — ignore
        continue
      }
      if (buf.length < 2000) {
        buf += ch
      }
    }
  }

  return { feed, reset }
}
