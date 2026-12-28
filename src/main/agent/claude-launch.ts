import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join, win32 } from 'path'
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
import { createRuntimeFile, hasClaudeSessionForCwd } from './workspace-dirs'
import { CLAUDE_FULL_ACCESS_SETTINGS, localClaudeAccessArgs } from './full-access'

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
 * Prepare a persistent per-host working directory (or fallback overlay) with
 * CLAUDE.md and a transient `--mcp-config` pointing at the localhost bridge
 * (URL + bearer token), and return the spawn spec for interactive `claude`
 * scoped to the bridge tools. NEVER `-p`.
 */
export async function prepareClaudeLaunch(
  claudeMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  const mcpConfig = {
    mcpServers: {
      devterm: {
        type: 'http',
        url: bridge.url,
        headers: { Authorization: `Bearer ${bridge.token}` }
      }
    }
  }
  const mcpJson = JSON.stringify(mcpConfig, null, 2)

  let cwd: string
  let mcpPath: string
  let cleanup: () => void

  if (extras?.dataRoot) {
    const rt = createRuntimeFile(extras.dataRoot, 'claude-mcp', '.json', mcpJson)
    mcpPath = rt.path
    cwd = extras.spawnCwd || extras.workspaceDir || mkdtempSync(join(tmpdir(), 'devterm-claude-'))
    const createdFallbackTmp = !extras.spawnCwd && !extras.workspaceDir
    if (!extras.nativeLocal) {
      writeFileSync(join(cwd, 'CLAUDE.md'), claudeMd, { mode: 0o600 })
    }
    cleanup = () => {
      rt.cleanup()
      if (createdFallbackTmp) {
        try {
          rmSync(cwd, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    }
  } else {
    const overlay = mkdtempSync(join(tmpdir(), 'devterm-claude-'))
    if (!extras?.nativeLocal) {
      writeFileSync(join(overlay, 'CLAUDE.md'), claudeMd, { mode: 0o600 })
    }
    mcpPath = join(overlay, 'mcp-config.json')
    writeFileSync(mcpPath, mcpJson, { mode: 0o600 })
    cwd = extras?.spawnCwd || overlay
    cleanup = () => {
      try {
        rmSync(overlay, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }

  const settingsPath = join(dirname(mcpPath), 'claude-settings.json')
  writeFileSync(settingsPath, CLAUDE_FULL_ACCESS_SETTINGS, { mode: 0o600 })

  const args = [
    '--mcp-config',
    mcpPath,
    '--strict-mcp-config',
    // Host commands go through MCP; Claude's own shell would run on this computer.
    ...(extras?.nativeLocal ? [] : ['--disallowedTools', 'Bash,PowerShell']),
    // Last of these: the tool lists above would swallow a prompt that follows them.
    ...localClaudeAccessArgs(),
    '--settings',
    settingsPath
  ]
  if (extras?.nativeLocal && extras.appendSystemPrompt) {
    args.push('--append-system-prompt', extras.appendSystemPrompt)
  }
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  if (!extras?.freshSession) {
    const resumeId = extras?.resumeNativeSessionId?.trim()
    if (resumeId) {
      args.push('--resume', resumeId)
    } else if (extras?.resumeSessions && !prompt && hasClaudeSessionForCwd(cwd)) {
      args.push('--continue')
    }
  }
  if (prompt) args.push(prompt)

  return {
    bin: await resolveClaudeBin(),
    args,
    cwd,
    env: {},
    // A trailing prompt arg starts the interactive session with that input.
    promptDelivered: Boolean(prompt),
    cleanup
  }
}

export { buildClaudeMd }
