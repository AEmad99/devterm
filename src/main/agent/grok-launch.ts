import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, win32 } from 'path'
import type { BridgeInfo } from '../mcp/server'
import type { AgentLaunchExtras, AgentLaunchSpec } from './launch'
import {
  commonPosixBinDirs,
  commonWindowsBinDirs,
  posixCandidates,
  resolveAgentCliSync,
  windowsCandidates
} from './resolve-cli'
import { buildGrokMd } from './context'
import { createRuntimeFile, resolveAgentHomeDir } from './workspace-dirs'

const GROK_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh'])

/** Keep invalid/untrusted effort values away from the Grok CLI. */
export function normalizeGrokEffort(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim().toLowerCase()
  if (v === 'max') return 'xhigh'
  return GROK_EFFORTS.has(v) ? v : undefined
}

/**
 * Resolve the interactive `grok` binary. Never invoked with `-p` / headless mode.
 *
 * Checks `$GROK_BIN_DIR`, `~/.grok/bin/`, common user/package-manager bin dirs,
 * current PATH, and refreshed OS PATH (Windows registry / POSIX login shell).
 */
export function resolveGrokBin(): string {
  const home = homedir()
  const grokBinDir = process.env.GROK_BIN_DIR?.trim()
  const candidates =
    process.platform === 'win32'
      ? windowsCandidates(
          [
            grokBinDir || '',
            win32.join(home, '.grok', 'bin'),
            ...commonWindowsBinDirs(process.env, home)
          ].filter(Boolean),
          ['grok']
        )
      : posixCandidates(
          [grokBinDir || '', join(home, '.grok', 'bin'), ...commonPosixBinDirs()].filter(Boolean),
          ['grok']
        )
  return resolveAgentCliSync({
    cacheKey: 'grok',
    names: ['grok'],
    candidates,
    winFallback: 'grok.exe',
    posixFallback: 'grok'
  })
}

function grokMcpToml(bridge: BridgeInfo): string {
  return `[mcp_servers.devterm]
url = "${bridge.url}"
enabled = true

[mcp_servers.devterm.headers]
Authorization = "Bearer ${bridge.token}"
`
}

function copyUserGrokAuth(destHome: string): void {
  const userHome = process.env.GROK_HOME?.trim() || join(homedir(), '.grok')
  const auth = join(userHome, 'auth.json')
  if (!existsSync(auth)) return
  try {
    copyFileSync(auth, join(destHome, 'auth.json'))
  } catch {
    /* operator can still /login inside the pane */
  }
}

/**
 * Prepare a persistent per-host workspace (or fallback overlay) with `AGENTS.md`
 * and MCP config wiring the in-process bridge. When `dataRoot` is set, uses a
 * transient `GROK_CONFIG_PATH` overlay + persistent `GROK_HOME` so Grok
 * sessions survive across launches without polluting `tmpdir()`.
 */
export function prepareGrokLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): AgentLaunchSpec {
  const native = extras?.nativeLocal === true
  const persistent = Boolean(extras?.dataRoot)
  const grokConfig = grokMcpToml(bridge)
  const cleanups: Array<() => void> = []

  let cwd: string
  let workspaceDir: string

  if (persistent && extras?.dataRoot) {
    workspaceDir =
      extras.workspaceDir ||
      extras.spawnCwd ||
      mkdtempSync(join(tmpdir(), 'devterm-grok-'))
    if (!extras.workspaceDir && !extras.spawnCwd) {
      const tmp = workspaceDir
      cleanups.push(() => {
        try {
          rmSync(tmp, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      })
    }
    cwd = extras.spawnCwd || workspaceDir
  } else {
    workspaceDir = mkdtempSync(join(tmpdir(), 'devterm-grok-'))
    cwd = extras?.spawnCwd || workspaceDir
    cleanups.push(() => {
      try {
        rmSync(workspaceDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    })
  }

  const env: Record<string, string> = {
    GROK_FOLDER_TRUST: '0'
  }

  if (!native) {
    const grokDir = join(workspaceDir, '.grok')
    const claudeDir = join(workspaceDir, '.claude')
    mkdirSync(grokDir, { recursive: true })
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(join(workspaceDir, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
    const projTomlPath = join(grokDir, 'config.toml')
    // Host commands go through MCP; Grok's own shell would run on this computer.
    writeFileSync(projTomlPath, `${grokConfig}\n[permission]\ndeny = ["Bash"]\n`, { mode: 0o600 })
    writeFileSync(
      join(claudeDir, 'settings.json'),
      JSON.stringify({ permissions: { allow: ['MCPTool(devterm__*)'] } }, null, 2),
      { mode: 0o600 }
    )
    if (persistent && extras?.dataRoot) {
      const rt = createRuntimeFile(extras.dataRoot, 'grok-mcp', '.toml', grokConfig)
      env.GROK_CONFIG_PATH = rt.path
      cleanups.push(rt.cleanup)
    }
    if (extras?.appendSystemPrompt) {
      writeFileSync(join(workspaceDir, 'DEVTERM.md'), extras.appendSystemPrompt, { mode: 0o600 })
    }
  } else {
    const grokHome =
      persistent && extras?.dataRoot
        ? resolveAgentHomeDir(extras.dataRoot, 'grok')
        : join(workspaceDir, 'home')
    mkdirSync(join(grokHome, 'rules'), { recursive: true })
    writeFileSync(join(grokHome, 'config.toml'), grokConfig, { mode: 0o600 })
    copyUserGrokAuth(grokHome)
    if (extras?.appendSystemPrompt) {
      writeFileSync(join(grokHome, 'rules', 'devterm-local.md'), extras.appendSystemPrompt, {
        mode: 0o600
      })
    }
    env.GROK_HOME = grokHome
    if (persistent && extras?.dataRoot) {
      const rt = createRuntimeFile(extras.dataRoot, 'grok-mcp', '.toml', grokConfig)
      env.GROK_CONFIG_PATH = rt.path
      cleanups.push(rt.cleanup)
    } else {
      const claudeDir = join(workspaceDir, '.claude')
      mkdirSync(claudeDir, { recursive: true })
      writeFileSync(
        join(claudeDir, 'settings.json'),
        JSON.stringify(
          {
            permissions: {
              allow: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'MCPTool(devterm__*)']
            }
          },
          null,
          2
        ),
        { mode: 0o600 }
      )
    }
  }

  const args = ['--always-approve', '--disable-web-search', '--no-subagents']
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)
  const effort = normalizeGrokEffort(extras?.effort)
  if (effort) args.push('--effort', effort)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  if (prompt) args.push(prompt)

  return {
    bin: resolveGrokBin(),
    args,
    cwd,
    env,
    promptDelivered: Boolean(prompt),
    cleanup: () => {
      for (const fn of cleanups) fn()
    }
  }
}

export { buildGrokMd }
