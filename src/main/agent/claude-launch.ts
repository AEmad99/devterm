import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, win32 } from 'path'
import type { BridgeInfo } from '../mcp/server'
import type { AgentLaunchExtras, AgentLaunchSpec } from './launch'
import {
  commonPosixBinDirs,
  commonWindowsBinDirs,
  posixCandidates,
  resolveAgentCli,
  windowsCandidates
} from './resolve-cli'
import { buildClaudeMd } from './context'

/**
 * Resolve the interactive `claude` binary. Never invoked with -p / SDK mode.
 *
 * Checks official native install locations (`%USERPROFILE%\.local\bin\claude.exe`
 * on Windows, `~/.local/bin/claude` on POSIX), legacy `~/.claude/local`,
 * common package-manager dirs, current PATH, and refreshed OS PATH.
 */
export async function resolveClaudeBin(): Promise<string> {
  const home = homedir()
  const candidates =
    process.platform === 'win32'
      ? windowsCandidates(
          [
            win32.join(home, '.local', 'bin'),
            win32.join(home, '.claude', 'local'),
            ...commonWindowsBinDirs(process.env, home)
          ],
          ['claude']
        )
      : posixCandidates(
          [join(home, '.local', 'bin'), join(home, '.claude', 'local'), ...commonPosixBinDirs()],
          ['claude']
        )
  return resolveAgentCli({
    cacheKey: 'claude',
    names: ['claude'],
    candidates,
    winFallback: 'claude.exe',
    posixFallback: 'claude'
  })
}

/**
 * Prepare a working directory with a per-session CLAUDE.md and an --mcp-config
 * pointing at the localhost bridge (URL + bearer token), and return the spawn
 * spec for interactive `claude` scoped to the bridge tools. NEVER `-p`.
 *
 * Unlike the pi launch, the bridge is wired through Claude's native
 * `--mcp-config` (HTTP transport + bearer header) rather than a loaded
 * extension, so no bridge env vars are needed — `env` is empty but kept so the
 * spec matches {@link AgentLaunchSpec}.
 */
export async function prepareClaudeLaunch(
  claudeMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  const overlay = mkdtempSync(join(tmpdir(), 'devterm-claude-'))
  if (!extras?.nativeLocal) {
    writeFileSync(join(overlay, 'CLAUDE.md'), claudeMd, { mode: 0o600 })
  }

  const mcpConfig = {
    mcpServers: {
      devterm: {
        type: 'http',
        url: bridge.url,
        headers: { Authorization: `Bearer ${bridge.token}` }
      }
    }
  }
  const mcpPath = join(overlay, 'mcp-config.json')
  writeFileSync(mcpPath, JSON.stringify(mcpConfig, null, 2), { mode: 0o600 })

  const args = [
    '--mcp-config',
    mcpPath,
    '--strict-mcp-config',
    // Do not pass `--permission-mode bypassPermissions` or
    // `--dangerously-skip-permissions`: Claude owns its permission UI
    // (`/permissions`). `--allowedTools` scopes which tools exist; it is not
    // a DevTerm policy. Repeated positional values — one rule per arg.
    '--allowedTools',
    'mcp__devterm__*',
    '--allowedTools',
    'Read',
    '--allowedTools',
    'Write',
    '--allowedTools',
    'Edit'
  ]
  if (extras?.nativeLocal) {
    for (const tool of ['Bash', 'Glob', 'Grep']) {
      args.push('--allowedTools', tool)
    }
    if (extras.appendSystemPrompt) {
      args.push('--append-system-prompt', extras.appendSystemPrompt)
    }
  }
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  if (prompt) args.push(prompt)

  return {
    bin: await resolveClaudeBin(),
    args,
    cwd: extras?.spawnCwd || overlay,
    env: {},
    // A trailing prompt arg starts the interactive session with that input.
    promptDelivered: Boolean(prompt),
    cleanup: () => {
      try {
        rmSync(overlay, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
}

export { buildClaudeMd }
