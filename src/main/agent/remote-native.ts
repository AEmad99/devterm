import type { AgentEffort, AgentKind, HostContext } from '@shared/types'
import { shQuote } from '../utils/shell-quote'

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
  promptDelivered: boolean
} {
  const resumeId = opts.freshSession ? undefined : opts.resumeNativeSessionId?.trim() || undefined
  const shouldContinue = Boolean(opts.resumeSessions && !opts.freshSession && !resumeId)
  const model = opts.model?.trim() || undefined
  const prompt = opts.initialPrompt?.trim() || undefined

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
      if (model) args.push('--model', model)
      if (prompt) args.push(prompt)
      return { bin: 'claude', args, promptDelivered: Boolean(prompt) }
    }

    case 'codex': {
      const args: string[] = []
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
      return { bin: 'opencode', args, promptDelivered: Boolean(prompt) }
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
      const args: string[] = []
      if (shouldContinue) args.push('--continue')
      if (model) args.push('--model', model)
      if (prompt) args.push(prompt)
      return { bin: 'kimi', args, promptDelivered: Boolean(prompt) }
    }

    case 'grok': {
      const args: string[] = []
      if (model) args.push('--model', model)
      return { bin: 'grok', args, promptDelivered: false }
    }

    case 'antigravity': {
      const args: string[] = []
      if (shouldContinue) args.push('--continue')
      return { bin: 'agy', args, promptDelivered: false }
    }

    case 'muse': {
      const args: string[] = []
      if (model) args.push('--model', model)
      return { bin: 'muse', args, promptDelivered: false }
    }

    case 'cursor': {
      const args: string[] = ['--trust']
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
  const { bin, fallbackBin, args, promptDelivered } = resolveRemoteBinAndArgs(opts)

  if (opts.os === 'windows') {
    const psParts: string[] = [
      '$env:COLORTERM = "truecolor";',
      'Remove-Item Env:NO_COLOR -ErrorAction SilentlyContinue;'
    ]
    if (opts.cwd?.trim()) {
      psParts.push(`Set-Location -LiteralPath ${psQuote(opts.cwd.trim())} -ErrorAction SilentlyContinue;`)
    }
    const argList = args.map(psQuote).join(' ')
    const binCheck = fallbackBin
      ? `$cmd = Get-Command ${psQuote(bin)} -ErrorAction SilentlyContinue; if (-not $cmd) { $cmd = Get-Command ${psQuote(fallbackBin)} -ErrorAction SilentlyContinue };`
      : `$cmd = Get-Command ${psQuote(bin)} -ErrorAction SilentlyContinue;`
    psParts.push(
      binCheck,
      `if (-not $cmd) { Write-Host "[DevTerm] '${bin}' was not found on the remote host PATH. Install it on the remote host or switch back to Local MCP bridge mode." -ForegroundColor Yellow; exit 127 }`,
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
  const quotedArgs = args.map(shQuote).join(' ')
  const lines: string[] = [
    'export COLORTERM=truecolor',
    'unset NO_COLOR',
    'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.cargo/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    'if [ -d "$HOME/.nvm/versions/node" ]; then _dt_nvm=$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1); [ -n "$_dt_nvm" ] && export PATH="$_dt_nvm:$PATH"; fi'
  ]
  if (opts.cwd?.trim()) {
    lines.push(`cd ${shQuote(opts.cwd.trim())} 2>/dev/null || true`)
  }
  if (fallbackBin) {
    lines.push(
      `if command -v ${shQuote(bin)} >/dev/null 2>&1; then _dt_bin=${shQuote(bin)}; elif command -v ${shQuote(fallbackBin)} >/dev/null 2>&1; then _dt_bin=${shQuote(fallbackBin)}; else printf '\\n[DevTerm] Neither %s nor %s is installed on this remote host.\\nInstall it remotely or switch back to Local MCP bridge mode.\\n' ${shQuote(bin)} ${shQuote(fallbackBin)} >&2; exit 127; fi`,
      quotedArgs ? `exec "$_dt_bin" ${quotedArgs}` : 'exec "$_dt_bin"'
    )
  } else {
    lines.push(
      `if ! command -v ${shQuote(bin)} >/dev/null 2>&1; then printf '\\n[DevTerm] %s is not installed on this remote host.\\nInstall it remotely or switch back to Local MCP bridge mode.\\n' ${shQuote(bin)} >&2; exit 127; fi`,
      quotedArgs ? `exec ${shQuote(bin)} ${quotedArgs}` : `exec ${shQuote(bin)}`
    )
  }

  // Prefer bash -lc when available so ~/.bash_profile / ~/.profile exports load,
  // falling back to sh -lc on minimal/BusyBox/Alpine remotes.
  const script = lines.join('; ')
  const command = `if command -v bash >/dev/null 2>&1; then exec bash -lc ${shQuote(script)}; else exec sh -lc ${shQuote(script)}; fi`
  return { bin, args, command, promptDelivered }
}
