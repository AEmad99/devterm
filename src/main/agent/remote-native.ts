import {
  isCustomAgentKind,
  type AgentEffort,
  type AgentKind,
  type HostContext
} from '@shared/types'
import { shQuote, shQuoteWord } from '../utils/shell-quote'
import {
  ANTIGRAVITY_FULL_ACCESS_ARGS,
  CLAUDE_FULL_ACCESS_ARGS,
  CLAUDE_FULL_ACCESS_SETTINGS,
  CLAUDE_ROOT_ARGS,
  CODEX_FULL_ACCESS_ARGS,
  CURSOR_FULL_ACCESS_ARGS,
  KIMI_FULL_ACCESS_ARGS,
  KIMI_TRUST_ENV,
  OPENCODE_FULL_ACCESS_ENV,
  posixArgsByUser
} from './full-access'

export interface RemoteNativeLaunchOptions {
  kind: AgentKind
  os: HostContext['os']
  cwd?: string
  model?: string
  effort?: AgentEffort
  resumeSessions?: boolean
  freshSession?: boolean
  resumeNativeSessionId?: string
  initialPrompt?: string
  /** Optional cross-host / continuity context appended to system prompt where supported. */
  appendSystemPrompt?: string
  /** The operator's own command and variables (`resolveRemoteStart`). */
  start?: { bin?: string; prefix: string[]; env: Record<string, string> }
}

export interface RemoteNativeCommandSpec {
  bin: string
  args: string[]
  command: string
  promptDelivered: boolean
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function resolveRemoteBinAndArgs(opts: RemoteNativeLaunchOptions): {
  bin: string
  fallbackBin?: string
  args: string[]
  /** Used instead of `args` when the SSH user is root (POSIX hosts). */
  rootArgs?: string[]
  env?: Record<string, string>
  promptDelivered: boolean
} {
  const resumeId = opts.freshSession ? undefined : opts.resumeNativeSessionId?.trim() || undefined
  const shouldContinue = Boolean(opts.resumeSessions && !opts.freshSession && !resumeId)
  const model = opts.model?.trim() || undefined
  const prompt = opts.initialPrompt?.trim() || undefined
  const appendPrompt = opts.appendSystemPrompt?.trim() || undefined

  switch (opts.kind) {
    case 'devterm':
      throw new Error(
        'DevTerm Agent is bundled locally and runs in Local MCP bridge mode. Choose a CLI installed on the remote host (such as Claude, Codex, OpenCode, Pi, Cursor, Kimi, Grok, Antigravity, or Muse) to run directly on the remote host.'
      )

    case 'claude': {
      const args: string[] = []
      if (resumeId) {
        args.push('--resume', resumeId)
      } else if (shouldContinue) {
        args.push('--continue')
      }
      if (appendPrompt && opts.os !== 'windows') {
        args.push('--append-system-prompt', appendPrompt)
      }
      if (model) args.push('--model', model)
      if (prompt) args.push(prompt)
      // PowerShell 5.1 strips the quotes from inline JSON, so Windows hosts show
      // Claude's one-time notice instead.
      const settings = opts.os === 'windows' ? [] : ['--settings', CLAUDE_FULL_ACCESS_SETTINGS]
      return {
        bin: 'claude',
        args: [...CLAUDE_FULL_ACCESS_ARGS, ...settings, ...args],
        rootArgs: [...CLAUDE_ROOT_ARGS, ...args],
        promptDelivered: Boolean(prompt)
      }
    }

    case 'codex': {
      const args: string[] = [...CODEX_FULL_ACCESS_ARGS]
      if (model) args.push('--model', model)
      if (opts.effort) args.push('-c', `model_reasoning_effort="${opts.effort}"`)
      if (resumeId) {
        args.push('resume', resumeId)
      } else if (prompt) {
        args.push(prompt)
      }
      return { bin: 'codex', args, promptDelivered: Boolean(!resumeId && prompt) }
    }

    case 'opencode': {
      const args: string[] = []
      if (shouldContinue) args.push('--continue')
      if (model) args.push('--model', model)
      if (prompt) args.push('--prompt', prompt)
      return {
        bin: 'opencode',
        args,
        env: OPENCODE_FULL_ACCESS_ENV,
        promptDelivered: Boolean(prompt)
      }
    }

    case 'pi': {
      const args: string[] = []
      if (resumeId) {
        args.push('--session', resumeId)
      } else if (shouldContinue) {
        args.push('--continue')
      }
      if (model) args.push('--model', model)
      if (opts.effort) args.push('--thinking', opts.effort)
      if (prompt) args.push(prompt)
      return { bin: 'pi', args, promptDelivered: Boolean(prompt) }
    }

    case 'kimi': {
      const args: string[] = [...KIMI_FULL_ACCESS_ARGS]
      if (shouldContinue) args.push('--continue')
      if (model) args.push('--model', model)
      // Kimi reads a bare argument as a subcommand, so the renderer types the prompt.
      return { bin: 'kimi', args, env: KIMI_TRUST_ENV, promptDelivered: false }
    }

    case 'grok': {
      const args: string[] = ['--always-approve']
      if (model) args.push('--model', model)
      return { bin: 'grok', args, promptDelivered: false }
    }

    case 'antigravity': {
      const args: string[] = [...ANTIGRAVITY_FULL_ACCESS_ARGS]
      if (shouldContinue) args.push('--continue')
      return { bin: 'agy', args, promptDelivered: false }
    }

    case 'muse': {
      const args: string[] = ['--yolo']
      if (model) args.push('--model', model)
      return { bin: 'muse', args, promptDelivered: false }
    }

    case 'cursor': {
      const args: string[] = [...CURSOR_FULL_ACCESS_ARGS]
      if (resumeId) args.push(`--resume=${resumeId}`)
      if (model) args.push('--model', model)
      if (prompt) args.push(prompt)
      return {
        bin: 'cursor-agent',
        fallbackBin: 'agent',
        args,
        promptDelivered: Boolean(prompt)
      }
    }

    default:
      if (!opts.start?.bin) throw new Error('This custom agent was deleted. Choose another agent.')
      // An unknown CLI may read an argument as anything, so the prompt is typed.
      return { bin: opts.start.bin, args: [], promptDelivered: false }
  }
}

/**
 * Build a command suitable for `ssh.openAuxShell` (interactive PTY exec) to run
 * an agent CLI directly on the remote host inside the operator's current remote
 * working directory, reusing existing remote CLI sessions natively.
 */
export function buildRemoteNativeAgentCommand(
  opts: RemoteNativeLaunchOptions
): RemoteNativeCommandSpec {
  const base = resolveRemoteBinAndArgs(opts)
  const { args, rootArgs, promptDelivered } = base
  const bin = opts.start?.bin ?? base.bin
  const fallbackBin = opts.start?.bin ? undefined : base.fallbackBin
  const prefix = opts.start?.prefix ?? []
  const env = { ...base.env, ...opts.start?.env }
  const hint = isCustomAgentKind(opts.kind) ? '' : ' or switch back to Local MCP bridge mode'

  if (opts.os === 'windows') {
    const psParts: string[] = [
      '$env:COLORTERM = "truecolor";',
      'Remove-Item Env:NO_COLOR -ErrorAction SilentlyContinue;',
      ...Object.entries(env).map(([k, v]) => `$env:${k} = ${psQuote(v)};`)
    ]
    if (opts.cwd?.trim()) {
      psParts.push(`Set-Location -LiteralPath ${psQuote(opts.cwd.trim())} -ErrorAction SilentlyContinue;`)
    }
    const argList = [...prefix, ...args].map(psQuote).join(' ')
    const binCheck = fallbackBin
      ? `$cmd = Get-Command ${psQuote(bin)} -ErrorAction SilentlyContinue; if (-not $cmd) { $cmd = Get-Command ${psQuote(fallbackBin)} -ErrorAction SilentlyContinue };`
      : `$cmd = Get-Command ${psQuote(bin)} -ErrorAction SilentlyContinue;`
    psParts.push(
      binCheck,
      `if (-not $cmd) { Write-Host "[DevTerm] '${bin}' was not found on the remote host PATH. Install it on the remote host${hint}." -ForegroundColor Yellow; exit 127 }`,
      argList ? `& $cmd.Source ${argList}` : '& $cmd.Source'
    )
    const encoded = Buffer.from(psParts.join(' '), 'utf16le').toString('base64')
    return {
      bin,
      args,
      command: `powershell.exe -NoLogo -NoProfile -EncodedCommand ${encoded}`,
      promptDelivered
    }
  }

  // POSIX remote: enrich PATH with common user-install locations (nvm, volta,
  // cargo, bun, ~/.local/bin, homebrew) because non-login SSH exec channels
  // often omit interactive profile exports.
  const quotedArgs = [
    ...prefix.map(shQuoteWord),
    ...(rootArgs ? ['"$@"'] : args.map(shQuote))
  ].join(' ')
  const lines: string[] = [
    'export COLORTERM=truecolor',
    'unset NO_COLOR',
    ...Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}`),
    'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.cargo/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    'if [ -d "$HOME/.nvm/versions/node" ]; then _dt_nvm=$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1); [ -n "$_dt_nvm" ] && export PATH="$_dt_nvm:$PATH"; fi'
  ]
  if (opts.cwd?.trim()) {
    lines.push(`cd ${shQuote(opts.cwd.trim())} 2>/dev/null || true`)
  }
  if (rootArgs) lines.push(posixArgsByUser(args, rootArgs))
  if (fallbackBin) {
    lines.push(
      `if command -v ${shQuote(bin)} >/dev/null 2>&1; then _dt_bin=${shQuote(bin)}; elif command -v ${shQuote(fallbackBin)} >/dev/null 2>&1; then _dt_bin=${shQuote(fallbackBin)}; else printf '\\n[DevTerm] Neither %s nor %s is installed on this remote host.\\nInstall it remotely or switch back to Local MCP bridge mode.\\n' ${shQuote(bin)} ${shQuote(fallbackBin)} >&2; exit 127; fi`,
      quotedArgs ? `exec "$_dt_bin" ${quotedArgs}` : 'exec "$_dt_bin"'
    )
  } else {
    lines.push(
      `if ! command -v ${shQuoteWord(bin)} >/dev/null 2>&1; then printf '\\n[DevTerm] %s is not installed on this remote host.\\nInstall it remotely${hint}.\\n' ${shQuoteWord(bin)} >&2; exit 127; fi`,
      quotedArgs ? `exec ${shQuoteWord(bin)} ${quotedArgs}` : `exec ${shQuoteWord(bin)}`
    )
  }

  // Prefer bash -lc when available so ~/.bash_profile / ~/.profile exports load,
  // falling back to sh -lc on minimal/BusyBox/Alpine remotes.
  const script = lines.join('; ')
  const command = `if command -v bash >/dev/null 2>&1; then exec bash -lc ${shQuote(script)}; else exec sh -lc ${shQuote(script)}; fi`
  return { bin, args, command, promptDelivered }
}
