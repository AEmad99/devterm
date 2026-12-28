import { spawn } from 'child_process'
import type { HostContext } from '@shared/types'
import type { SSHManager } from '../../ssh/manager'
import { shQuote, shQuoteWord } from '../../utils/shell-quote'
import { posixArgsByUser } from '../full-access'

export interface ChatProcessHandle {
  write(data: string): void
  endInput(): void
  close(): void
}

export interface ChatProcessCallbacks {
  onStdout: (chunk: string) => void
  onStderr?: (chunk: string) => void
  onExit: (code: number) => void
}

/**
 * Pure LF-delimited JSONL frame splitter. Strips a single trailing `\r` per
 * line and never splits on Unicode U+2028/U+2029 (which Node's `readline`
 * splits on, corrupting JSON payloads).
 */
export function createLineSplitter(onLine: (line: string) => void): {
  push: (chunk: string) => void
  flush: () => void
} {
  let buf = ''
  return {
    push(chunk: string) {
      buf += chunk
      for (;;) {
        const nl = buf.indexOf('\n')
        if (nl < 0) break
        let line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.length > 0) onLine(line)
      }
    },
    flush() {
      let line = buf
      buf = ''
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.length > 0) onLine(line)
    }
  }
}

function mergeNoProxy(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === 'string') env[k] = v
  }
  const required = ['127.0.0.1', 'localhost', '::1']
  const existing = (env.NO_PROXY || env.no_proxy || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const host of required) {
    if (!existing.includes(host)) existing.push(host)
  }
  const merged = existing.join(',')
  env.NO_PROXY = merged
  env.no_proxy = merged
  return env
}

/**
 * Escape a single argument for `cmd.exe /d /s /c "..."` so spaces, quotes,
 * percent variables, and shell metacharacters (`& | < > ^ ( ) !`) cannot break
 * Windows `.cmd` / `.bat` CLI shims (`codex.cmd`, `cursor-agent.cmd`, `muse.cmd`).
 */
export function quoteWindowsCmdArg(arg: string): string {
  const clean = arg.replace(/\r?\n/g, ' ')
  if (!clean) return '""'
  // Escape backslashes preceding quotes, double internal quotes, and guard `%`
  // from cmd.exe environment expansion.
  let out = '"'
  let backslashes = 0
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (ch === '\\') {
      backslashes++
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"'
      backslashes = 0
    } else if (ch === '%') {
      out += '\\'.repeat(backslashes) + '%%'
      backslashes = 0
    } else {
      out += '\\'.repeat(backslashes) + ch
      backslashes = 0
    }
  }
  out += '\\'.repeat(backslashes * 2) + '"'
  return out
}

/** Build a complete `cmd.exe /d /s /c` command string for a Windows batch shim. */
export function buildWindowsCmdLine(bin: string, args: string[]): string {
  const quotedBin = `"${bin.replace(/"/g, '')}"`
  const parts = [quotedBin, ...args.map(quoteWindowsCmdArg)]
  // Outer quotes are stripped by `cmd.exe /s /c`, preserving inner quoted args verbatim.
  return `"${parts.join(' ')}"`
}

/**
 * Spawn a local child process with clean piped stdin/stdout/stderr (no PTY).
 * Handles Windows `.cmd` / `.bat` shims safely without shell metacharacter corruption.
 */
export function spawnLocalChatProcess(
  opts: {
    bin: string
    args: string[]
    cwd: string
    env?: Record<string, string>
  },
  cb: ChatProcessCallbacks
): ChatProcessHandle {
  const env = mergeNoProxy({ ...process.env, ...opts.env })
  const isWinBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(opts.bin)
  const child = isWinBatch
    ? spawn(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', buildWindowsCmdLine(opts.bin, opts.args)],
        {
          cwd: opts.cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true
        }
      )
    : spawn(opts.bin, opts.args, {
        cwd: opts.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })

  const outDec = new TextDecoder('utf-8')
  const errDec = new TextDecoder('utf-8')
  let exited = false

  const finish = (code: number) => {
    if (exited) return
    exited = true
    const outTail = outDec.decode()
    if (outTail) cb.onStdout(outTail)
    const errTail = errDec.decode()
    if (errTail && cb.onStderr) cb.onStderr(errTail)
    cb.onExit(code)
  }

  child.stdout?.on('data', (d: Buffer) => {
    const text = outDec.decode(d, { stream: true })
    if (text) cb.onStdout(text)
  })
  child.stderr?.on('data', (d: Buffer) => {
    const text = errDec.decode(d, { stream: true })
    if (text && cb.onStderr) cb.onStderr(text)
  })
  // A CLI that quits at once (an old one without `acp`) breaks the pipe mid-write.
  child.stdin?.on('error', () => undefined)
  child.on('error', (err) => {
    cb.onStderr?.(err.message)
    finish(127)
  })
  child.on('close', (code) => {
    finish(typeof code === 'number' ? code : 0)
  })

  return {
    write(data: string) {
      if (exited || !child.stdin || child.stdin.destroyed) return
      try {
        child.stdin.write(data)
      } catch {
        /* ignore EPIPE */
      }
    },
    endInput() {
      if (exited || !child.stdin || child.stdin.destroyed) return
      try {
        child.stdin.end()
      } catch {
        /* ignore */
      }
    },
    close() {
      if (exited) return
      try {
        child.kill('SIGTERM')
      } catch {
        /* already gone */
      }
      setTimeout(() => {
        if (!exited) {
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
        }
      }, 1500).unref()
    }
  }
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Build a non-interactive SSH `exec` command for running a structured agent CLI
 * directly on a remote host in the active `cwd`, with zero shell history
 * pollution and enriched user PATH (nvm, cargo, bun, ~/.local/bin, homebrew).
 */
export function buildRemoteChatShellCommand(opts: {
  os: HostContext['os']
  cwd?: string
  bin: string
  fallbackBin?: string
  /** Arguments of the operator's own start command; they come before `args`. */
  prefix?: string[]
  args: string[]
  /** Used instead of `args` when the SSH user is root (POSIX hosts). */
  rootArgs?: string[]
  env?: Record<string, string>
}): string {
  if (opts.os === 'windows') {
    const psParts: string[] = ['[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;']
    if (opts.env) {
      for (const [k, v] of Object.entries(opts.env)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
          psParts.push(`$env:${k} = ${psQuote(v)};`)
        }
      }
    }
    if (opts.cwd?.trim()) {
      psParts.push(
        `Set-Location -LiteralPath ${psQuote(opts.cwd.trim())} -ErrorAction SilentlyContinue;`
      )
    }
    const argList = [...(opts.prefix ?? []), ...opts.args].map(psQuote).join(' ')
    const binCheck = opts.fallbackBin
      ? `$cmd = Get-Command ${psQuote(opts.bin)} -ErrorAction SilentlyContinue; if (-not $cmd) { $cmd = Get-Command ${psQuote(opts.fallbackBin)} -ErrorAction SilentlyContinue };`
      : `$cmd = Get-Command ${psQuote(opts.bin)} -ErrorAction SilentlyContinue;`
    psParts.push(
      binCheck,
      `if (-not $cmd) { [Console]::Error.WriteLine("[DevTerm] '${opts.bin}' was not found on the remote host PATH."); exit 127 }`,
      argList ? `& $cmd.Source ${argList}` : '& $cmd.Source'
    )
    const encoded = Buffer.from(psParts.join(' '), 'utf16le').toString('base64')
    return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`
  }

  const quotedArgs = [
    ...(opts.prefix ?? []).map(shQuoteWord),
    ...(opts.rootArgs ? ['"$@"'] : opts.args.map(shQuote))
  ].join(' ')
  const lines: string[] = [
    'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.opencode/bin:$HOME/.grok/bin:$HOME/.pi/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    'if [ -d "$HOME/.nvm/versions/node" ]; then _dt_nvm=$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1); [ -n "$_dt_nvm" ] && export PATH="$_dt_nvm:$PATH"; fi'
  ]
  if (opts.env) {
    for (const [k, v] of Object.entries(opts.env)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        lines.push(`export ${k}=${shQuote(v)}`)
      }
    }
  }
  if (opts.cwd?.trim()) {
    lines.push(`cd ${shQuote(opts.cwd.trim())} 2>/dev/null || true`)
  }
  if (opts.rootArgs) lines.push(posixArgsByUser(opts.args, opts.rootArgs))
  if (opts.fallbackBin) {
    lines.push(
      `if command -v ${shQuote(opts.bin)} >/dev/null 2>&1; then _dt_bin=${shQuote(opts.bin)}; elif command -v ${shQuote(opts.fallbackBin)} >/dev/null 2>&1; then _dt_bin=${shQuote(opts.fallbackBin)}; else printf '[DevTerm] Neither %s nor %s is installed on this remote host.\\n' ${shQuote(opts.bin)} ${shQuote(opts.fallbackBin)} >&2; exit 127; fi`,
      quotedArgs ? `exec "$_dt_bin" ${quotedArgs}` : 'exec "$_dt_bin"'
    )
  } else {
    lines.push(
      `if ! command -v ${shQuoteWord(opts.bin)} >/dev/null 2>&1; then printf '[DevTerm] %s is not installed on this remote host.\\n' ${shQuoteWord(opts.bin)} >&2; exit 127; fi`,
      quotedArgs ? `exec ${shQuoteWord(opts.bin)} ${quotedArgs}` : `exec ${shQuoteWord(opts.bin)}`
    )
  }

  const script = lines.join('; ')
  return `if command -v bash >/dev/null 2>&1; then exec bash -lc ${shQuote(script)}; else exec sh -lc ${shQuote(script)}; fi`
}

/** Spawn a remote non-PTY structured CLI process over SSH `openAuxProcess`. */
export async function spawnRemoteChatProcess(
  ssh: SSHManager,
  sessionId: string,
  command: string,
  cb: ChatProcessCallbacks
): Promise<ChatProcessHandle> {
  return ssh.openAuxProcess(sessionId, {
    command,
    onStdout: cb.onStdout,
    onStderr: cb.onStderr,
    onExit: cb.onExit
  })
}
