import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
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
import { buildMuseMd } from './context'
import { createRuntimeDir, resolveAgentHomeDir } from './workspace-dirs'

const MUSE_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

/**
 * Muse supports none|minimal|low|medium|high|xhigh|max|ultra.
 */
export function museReasoningEffort(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim().toLowerCase()
  if (v === 'off') return 'none'
  return MUSE_EFFORTS.has(v) ? v : undefined
}

/**
 * Keep initial prompts below the Windows command-line budget. Larger prompts
 * are delivered by the renderer's PTY injection fallback.
 */
export const MUSE_PROMPT_ARG_LIMIT = 12000

/**
 * Resolve Meta's interactive Muse Code launcher.
 *
 * Checks `%LOCALAPPDATA%\Programs\muse\` on Windows, common user/npm/brew bin
 * dirs, current PATH, and refreshed OS PATH (Windows registry / POSIX login shell).
 */
export async function resolveMuseBin(): Promise<string> {
  const home = homedir()
  const localAppData = process.env.LOCALAPPDATA?.trim() || win32.join(home, 'AppData', 'Local')
  const candidates =
    process.platform === 'win32'
      ? windowsCandidates(
          [
            win32.join(localAppData, 'Programs', 'muse'),
            ...commonWindowsBinDirs(process.env, home)
          ],
          ['muse']
        )
      : posixCandidates(commonPosixBinDirs(process.env, home), ['muse'])
  return resolveAgentCli({
    cacheKey: 'muse',
    names: ['muse'],
    candidates,
    winFallback: 'muse.cmd',
    posixFallback: 'muse'
  })
}

function museConfigHomes(): string[] {
  return [
    process.env.XDG_CONFIG_HOME?.trim(),
    join(homedir(), '.config'),
    process.env.APPDATA?.trim()
  ].filter((path): path is string => Boolean(path))
}

function copyMuseAuth(destConfigHome: string): string | undefined {
  const explicit = process.env.MUSE_AUTH_PATH?.trim()
  const source =
    explicit && existsSync(explicit)
      ? explicit
      : museConfigHomes()
          .map((configHome) => join(configHome, 'muse', 'auth.json'))
          .find((path) => existsSync(path))
  if (!source) return undefined

  const dest = join(destConfigHome, 'muse', 'auth.json')
  try {
    mkdirSync(join(destConfigHome, 'muse'), { recursive: true })
    copyFileSync(source, dest)
    return dest
  } catch {
    // Muse can still authenticate interactively in the visible pane.
    return undefined
  }
}

type MuseSettings = Record<string, unknown>

function readMuseSettings(path: string): MuseSettings {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as MuseSettings)
      : {}
  } catch {
    return {}
  }
}

/**
 * Only UI/model preferences cross the isolation boundary. In particular,
 * permissions, hooks, and global MCP servers must never enter a DevTerm agent
 * session; remote host access remains scoped to the per-session bridge.
 */
export function safeMusePreferences(value: unknown): MuseSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as MuseSettings
  const safe: MuseSettings = {}
  const provider =
    typeof source.provider === 'string' ? source.provider.trim().toLowerCase() : 'meta'
  if (provider === 'meta' && typeof source.model === 'string') safe.model = source.model
  if (provider === 'meta' && typeof source.reasoning_effort === 'string') {
    safe.reasoning_effort = source.reasoning_effort
  }
  if (source.tui && typeof source.tui === 'object' && !Array.isArray(source.tui)) {
    // Clone so the generated bridge settings never retain a mutable reference
    // to the parsed user document.
    safe.tui = JSON.parse(JSON.stringify(source.tui)) as MuseSettings
  }
  return safe
}

export function buildMuseSettings(bridge: BridgeInfo, userSettings?: unknown): MuseSettings {
  const prefs = safeMusePreferences(userSettings)
  const tui: MuseSettings =
    prefs.tui && typeof prefs.tui === 'object' && !Array.isArray(prefs.tui)
      ? { ...(prefs.tui as MuseSettings) }
      : {}
  // DevTerm's agent xterm always renders truecolor ANSI. Muse's `auto` probe
  // often settles on 16 colors inside ConPTY (no WT_SESSION / weak COLORTERM
  // inheritance) and then skips the TextMate theme (`tui.theme`) — leaving
  // tool-name accents only. Pin truecolor for the isolated session.
  tui.color_depth = 'truecolor'
  return {
    schema_version: 1,
    ...prefs,
    tui,
    provider: 'meta',
    mcp_servers: {
      devterm: {
        transport: 'streamable_http',
        url: bridge.url,
        headers: {
          Authorization: `Bearer ${bridge.token}`
        },
        enabled: true,
        mode: 'required'
      }
    }
  }
}

function findMuseSettingsPath(): string {
  const candidates = museConfigHomes().map((home) => join(home, 'muse', 'settings.json'))
  return candidates.find((path) => existsSync(path)) ?? candidates[0]
}

function configuredMuseModel(extras?: AgentLaunchExtras): string | undefined {
  const explicit = extras?.model?.trim()
  if (explicit) return normalizeMuseModel(explicit)

  const provider = extras?.preferences?.provider.trim().toLowerCase()
  const configured = extras?.preferences?.model.trim()
  // The shared DevTerm model field can contain another provider's model. Only
  // carry it into Muse when the persisted provider is automatic or Meta.
  return configured && (!provider || provider === 'meta')
    ? normalizeMuseModel(configured)
    : undefined
}

function normalizeMuseModel(value: string): string {
  return value.toLowerCase().startsWith('meta/') ? value.slice('meta/'.length) : value
}

/**
 * Prepare an isolated Muse Code configuration with the DevTerm MCP bridge.
 *
 * The config home is temporary so global Muse MCP servers and permission
 * profiles cannot leak into a DevTerm session. Safe model/TUI preferences are
 * copied in, while the operator's Muse auth file is copied when available,
 * never moved or modified. `--yolo` disables Muse's own approval/sandbox layer
 * as requested; DevTerm's MCP approval rules remain enforced by the bridge
 * before any host tool runs.
 *
 * Remote sessions additionally disable Muse's native shell and workspace
 * writes. Host work therefore goes through the DevTerm MCP bridge. Local
 * sessions keep Muse's native tools in the operator's folder and use MCP for
 * browser and local-agent handoff.
 */
export async function prepareMuseLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  let overlay: string | undefined
  let configHome: string
  let dataHome: string | undefined
  let cwd: string
  let cleanupConfig: () => void

  if (extras?.dataRoot) {
    const rt = createRuntimeDir(extras.dataRoot, 'muse-config')
    configHome = rt.dir
    cleanupConfig = rt.cleanup
    dataHome = join(resolveAgentHomeDir(extras.dataRoot, 'muse'), 'data')
    mkdirSync(dataHome, { recursive: true })
    cwd = extras.spawnCwd || extras.workspaceDir || mkdtempSync(join(tmpdir(), 'devterm-muse-'))
    if (!extras.spawnCwd && !extras.workspaceDir) overlay = cwd
  } else {
    overlay = mkdtempSync(join(tmpdir(), 'devterm-muse-'))
    configHome = join(overlay, 'config')
    cwd = extras?.spawnCwd || overlay
    cleanupConfig = () => undefined
  }

  const museConfigDir = join(configHome, 'muse')
  mkdirSync(museConfigDir, { recursive: true })

  if (!extras?.nativeLocal) {
    writeFileSync(join(cwd, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
  }
  const sourceSettingsPath = findMuseSettingsPath()
  const isolatedSettingsPath = join(museConfigDir, 'settings.json')
  const isolatedSettings = buildMuseSettings(bridge, readMuseSettings(sourceSettingsPath))
  writeFileSync(isolatedSettingsPath, JSON.stringify(isolatedSettings, null, 2), { mode: 0o600 })
  const authPath = copyMuseAuth(configHome)

  const args = ['--yolo']
  if (!extras?.nativeLocal) {
    // Host files and commands are exposed through DevTerm's MCP backend.
    args.push('--disable-shell', '--disable-write')
  }
  const model = configuredMuseModel(extras)
  if (model) args.push('--model', model)
  const effort = museReasoningEffort(extras?.effort)
  if (effort) args.push('--reasoning-effort', effort)

  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  let promptDelivered = false
  if (prompt && prompt.length <= MUSE_PROMPT_ARG_LIMIT) {
    args.push(prompt)
    promptDelivered = true
  }

  return {
    bin: await resolveMuseBin(),
    args,
    cwd,
    env: {
      MUSE_NO_AUTO_UPDATE: '1',
      XDG_CONFIG_HOME: configHome,
      ...(dataHome ? { XDG_DATA_HOME: dataHome } : {}),
      ...(authPath ? { MUSE_AUTH_PATH: authPath } : {})
    },
    promptDelivered,
    cleanup: () => {
      cleanupConfig()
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

export { buildMuseMd }
