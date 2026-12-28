import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join, win32 } from 'path'
import type { BridgeInfo } from '../mcp/server'
import { ANTIGRAVITY_FULL_ACCESS_ARGS } from './full-access'
import type { AgentLaunchExtras, AgentLaunchSpec } from './launch'
import {
  commonPosixBinDirs,
  commonWindowsBinDirs,
  posixCandidates,
  resolveAgentCli,
  windowsCandidates
} from './resolve-cli'
import { buildAntigravityMd } from './context'
import { scrubJsonMcpEntry } from './workspace-dirs'

/** Map DevTerm effort levels onto agy's `--effort` (low | medium | high | xhigh). */
export function antigravityEffort(value: unknown): 'low' | 'medium' | 'high' | 'xhigh' | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim().toLowerCase()
  if (v === 'max' || v === 'xhigh') return 'xhigh'
  return v === 'low' || v === 'medium' || v === 'high' ? v : undefined
}

/**
 * CLI-arg budget for the handoff prompt (same Windows CreateProcess cap
 * concern as the opencode launcher). Oversized prompts fall back to the
 * renderer's PTY injection.
 */
export const ANTIGRAVITY_PROMPT_ARG_LIMIT = 12000

/** Official user-level Antigravity CLI MCP config path (`~/.gemini/config/mcp_config.json`). */
export function antigravityGlobalMcpConfigPath(home: string = homedir()): string {
  return join(home, '.gemini', 'config', 'mcp_config.json')
}

/**
 * Resolve all global Antigravity MCP config files that should receive the
 * per-session bridge entry:
 * - Primary (`agy` v1.0+): `~/.gemini/config/mcp_config.json` (always included)
 * - Existing legacy paths (`~/.gemini/antigravity-cli/mcp_config.json` and
 *   `~/.gemini/antigravity/mcp_config.json`) if present on disk
 * - Alternate `HOME` dir on Windows when it differs from `os.homedir()` and
 *   already has a `.gemini` folder
 */
export function antigravityGlobalMcpConfigPaths(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const paths = new Set<string>([antigravityGlobalMcpConfigPath(home)])
  for (const legacy of [
    join(home, '.gemini', 'antigravity-cli', 'mcp_config.json'),
    join(home, '.gemini', 'antigravity', 'mcp_config.json')
  ]) {
    if (existsSync(legacy)) paths.add(legacy)
  }
  const envHome = env.HOME?.trim()
  if (envHome && envHome !== home && existsSync(join(envHome, '.gemini'))) {
    paths.add(antigravityGlobalMcpConfigPath(envHome))
  }
  return [...paths]
}

/** Build the canonical Antigravity CLI (`agy`) Streamable HTTP MCP config entry. */
export function buildAntigravityMcpConfig(bridge: BridgeInfo): {
  mcpServers: {
    devterm: {
      serverUrl: string
      headers: { Authorization: string }
    }
  }
} {
  return {
    mcpServers: {
      devterm: {
        // Antigravity CLI documents `serverUrl` as the primary HTTP-transport
        // field (older builds ignore `url` silently).
        serverUrl: bridge.url,
        headers: {
          Authorization: `Bearer ${bridge.token}`
        }
      }
    }
  }
}

/**
 * Parse an existing `mcp_config.json`, tolerating a UTF-8 BOM (common on
 * Windows editors/PowerShell) and empty/whitespace-only files.
 */
function readMcpConfigJson(configPath: string): Record<string, unknown> | null {
  const raw = readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')
  if (!raw.trim()) return {}
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return { ...(parsed as Record<string, unknown>) }
}

/**
 * Safely merge `mcpServers.devterm` into Antigravity's global `mcp_config.json`,
 * preserving every other server entry verbatim. Returns an idempotent cleanup
 * callback that restores/removes `devterm` only if it still points at this
 * session's `bridge.url` (so closing an older pane cannot clobber a newer one).
 *
 * If an existing config file is malformed JSON, it is left untouched rather
 * than overwritten (and a warning is logged for diagnostics).
 */
export function registerAntigravityGlobalMcp(configPath: string, bridge: BridgeInfo): () => void {
  const existed = existsSync(configPath)
  let root: Record<string, unknown> = {}
  let hadPrevDevterm = false
  let prevDevterm: unknown

  if (existed) {
    try {
      const parsed = readMcpConfigJson(configPath)
      if (!parsed) {
        console.warn(`[antigravity] skipping non-object MCP config: ${configPath}`)
        return () => undefined
      }
      root = parsed
    } catch (err) {
      // Never clobber an unreadable/malformed user config file.
      console.warn(
        `[antigravity] skipping malformed MCP config (${configPath}): ${err instanceof Error ? err.message : String(err)}`
      )
      return () => undefined
    }
  }

  const prevServers =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {}
  if (Object.prototype.hasOwnProperty.call(prevServers, 'devterm')) {
    hadPrevDevterm = true
    prevDevterm = prevServers.devterm
  }

  const entry = buildAntigravityMcpConfig(bridge).mcpServers.devterm
  prevServers.devterm = entry
  root.mcpServers = prevServers

  try {
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, JSON.stringify(root, null, 2), { mode: 0o600 })
  } catch (err) {
    console.warn(
      `[antigravity] failed to write MCP config (${configPath}): ${err instanceof Error ? err.message : String(err)}`
    )
    return () => undefined
  }

  let cleaned = false
  return () => {
    if (cleaned) return
    cleaned = true
    try {
      if (!existsSync(configPath)) return
      const current = readMcpConfigJson(configPath)
      if (!current) return
      const servers =
        current.mcpServers &&
        typeof current.mcpServers === 'object' &&
        !Array.isArray(current.mcpServers)
          ? { ...(current.mcpServers as Record<string, unknown>) }
          : undefined
      if (!servers) return
      const liveEntry = servers.devterm as { serverUrl?: unknown } | undefined
      if (!liveEntry || liveEntry.serverUrl !== bridge.url) return

      if (hadPrevDevterm) {
        servers.devterm = prevDevterm
      } else {
        delete servers.devterm
      }

      if (!existed && Object.keys(servers).length === 0) {
        const nextKeys = Object.keys(current).filter((k) => k !== 'mcpServers')
        if (nextKeys.length === 0) {
          rmSync(configPath, { force: true })
          return
        }
      }
      current.mcpServers = servers
      writeFileSync(configPath, JSON.stringify(current, null, 2), { mode: 0o600 })
    } catch {
      /* best-effort cleanup */
    }
  }
}

/**
 * Candidate install paths for Google Antigravity CLI (`agy` / `antigravity`).
 *
 * Official installer defaults:
 * - Windows (`install.ps1` / `install.cmd`): `%LOCALAPPDATA%\agy\bin\agy.exe`
 * - macOS / Linux (`install.sh`): `~/.local/bin/agy`
 * Also checks the legacy `~/.gemini/antigravity-cli/bin/` directory and common
 * user / package-manager bin directories.
 */
export function antigravityBinCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string[] {
  const names = ['agy', 'antigravity']
  if (platform === 'win32') {
    const userProfile = env.USERPROFILE?.trim() || home
    const localAppData =
      env.LOCALAPPDATA?.trim() || (userProfile ? win32.join(userProfile, 'AppData', 'Local') : '')
    const dirs = [
      localAppData ? win32.join(localAppData, 'agy', 'bin') : '',
      localAppData ? win32.join(localAppData, 'antigravity', 'bin') : '',
      userProfile ? win32.join(userProfile, '.gemini', 'antigravity-cli', 'bin') : '',
      ...commonWindowsBinDirs(env, home)
    ].filter(Boolean)
    return windowsCandidates(dirs, names)
  }
  const dirs = [
    home ? join(home, '.local', 'bin') : '',
    home ? join(home, '.gemini', 'antigravity-cli', 'bin') : '',
    ...commonPosixBinDirs(env, home)
  ].filter(Boolean)
  return posixCandidates(dirs, names)
}

/**
 * Resolve the interactive `agy` / `antigravity` binary (Google Antigravity CLI).
 *
 * Checks official install paths (`%LOCALAPPDATA%\agy\bin\` on Windows,
 * `~/.local/bin/` on POSIX), legacy `~/.gemini/antigravity-cli/bin/`,
 * current PATH, and refreshed OS PATH (Windows registry / POSIX login shell).
 */
export async function resolveAntigravityBin(): Promise<string> {
  return resolveAgentCli({
    cacheKey: 'antigravity',
    names: ['agy', 'antigravity'],
    candidates: antigravityBinCandidates(),
    winFallback: 'agy.exe',
    posixFallback: 'agy'
  })
}

/**
 * Prepare a per-session working directory containing an `AGENTS.md` briefing
 * and Antigravity MCP config files wiring the in-process MCP bridge.
 *
 * Official Antigravity CLI (`agy`) reads:
 * - Global: `~/.gemini/config/mcp_config.json` (used even in Restricted Mode)
 * - Workspace: `<workspace>/.agents/mcp_config.json` (and legacy `.antigravitycli/mcp_config.json`)
 * with `serverUrl` for Streamable HTTP servers.
 *
 * Both remote (temp overlay cwd) and native local (operator folder cwd) register
 * `mcpServers.devterm` into the global config with URL-checked cleanup so `agy`
 * always discovers the bridge immediately without modifying the operator's repo.
 */
export async function prepareAntigravityLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras,
  options?: { globalConfigPath?: string | null }
): Promise<AgentLaunchSpec> {
  const persistent = Boolean(extras?.dataRoot && (extras.workspaceDir || extras.nativeLocal))
  let overlay: string | undefined
  let workspaceRoot: string | undefined

  if (persistent) {
    workspaceRoot = extras?.nativeLocal ? undefined : extras?.workspaceDir
  } else {
    overlay = mkdtempSync(join(tmpdir(), 'devterm-antigravity-'))
    workspaceRoot = overlay
  }

  const officialJson = JSON.stringify(buildAntigravityMcpConfig(bridge), null, 2)
  const compatJson = JSON.stringify(
    {
      mcpServers: {
        devterm: {
          serverUrl: bridge.url,
          url: bridge.url,
          headers: {
            Authorization: `Bearer ${bridge.token}`
          }
        }
      }
    },
    null,
    2
  )

  const workspaceMcpPaths: string[] = []
  if (workspaceRoot) {
    if (!extras?.nativeLocal) {
      writeFileSync(join(workspaceRoot, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
    } else if (extras.appendSystemPrompt) {
      writeFileSync(join(workspaceRoot, 'DEVTERM.md'), extras.appendSystemPrompt, { mode: 0o600 })
    }

    const agentsDir = join(workspaceRoot, '.agents')
    mkdirSync(agentsDir, { recursive: true })
    const agentsMcp = join(agentsDir, 'mcp_config.json')
    writeFileSync(agentsMcp, officialJson, { mode: 0o600 })
    workspaceMcpPaths.push(agentsMcp)

    const legacyCliDir = join(workspaceRoot, '.antigravitycli')
    mkdirSync(legacyCliDir, { recursive: true })
    const legacyCliMcp = join(legacyCliDir, 'mcp_config.json')
    writeFileSync(legacyCliMcp, officialJson, { mode: 0o600 })
    workspaceMcpPaths.push(legacyCliMcp)

    const antiDir = join(workspaceRoot, '.antigravity')
    mkdirSync(antiDir, { recursive: true })
    const antiMcp = join(antiDir, 'mcp.json')
    writeFileSync(antiMcp, compatJson, { mode: 0o600 })
    workspaceMcpPaths.push(antiMcp)

    const rootMcp = join(workspaceRoot, 'mcp.json')
    writeFileSync(rootMcp, compatJson, { mode: 0o600 })
    workspaceMcpPaths.push(rootMcp)
  }

  // Register globally so both native-local sessions (cwd = operator folder) and
  // remote workspaces see `devterm` immediately (including older `agy` installs
  // that still read legacy config paths).
  const globalPaths =
    options?.globalConfigPath === null
      ? []
      : options?.globalConfigPath
        ? [options.globalConfigPath]
        : antigravityGlobalMcpConfigPaths()
  const cleanups = globalPaths.map((p) => registerAntigravityGlobalMcp(p, bridge))
  const cleanupGlobal = () => {
    for (const fn of cleanups) fn()
  }

  // A positional prompt starts an INTERACTIVE session with that initial input
  // (only `-p`/`--prompt` is headless) — so the handoff task travels on argv.
  const args: string[] = [...ANTIGRAVITY_FULL_ACCESS_ARGS]
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)
  const effort = antigravityEffort(extras?.effort)
  if (effort) args.push('--effort', effort)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  let promptDelivered = false
  if (prompt) {
    if (prompt.length <= ANTIGRAVITY_PROMPT_ARG_LIMIT) {
      args.push(prompt)
      promptDelivered = true
    }
  }

  return {
    bin: await resolveAntigravityBin(),
    args,
    cwd: extras?.spawnCwd || workspaceRoot || homedir(),
    env: {},
    promptDelivered,
    cleanup: () => {
      cleanupGlobal()
      if (persistent) {
        for (const p of workspaceMcpPaths) {
          scrubJsonMcpEntry(p, 'devterm', bridge.url, { removeIfEmpty: true })
        }
      }
      if (overlay) {
        try {
          rmSync(overlay, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    }
  }
}

export { buildAntigravityMd }
