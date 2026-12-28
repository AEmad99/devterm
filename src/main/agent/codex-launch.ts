import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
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
  resolveAgentCliSync,
  windowsCandidates
} from './resolve-cli'
import { buildCodexMd } from './context'
import { resolveAgentHomeDir } from './workspace-dirs'
import { CODEX_FULL_ACCESS_ARGS } from './full-access'

/** Escape a path for a TOML double-quoted table key (`[projects."..."]`). */
function tomlKeyString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function copyIfNewer(src: string, dest: string): void {
  if (!existsSync(src)) return
  try {
    if (existsSync(dest)) {
      const s = statSync(src)
      const d = statSync(dest)
      if (d.mtimeMs >= s.mtimeMs && d.size === s.size) return
    }
    copyFileSync(src, dest)
  } catch {
    /* user can still authenticate inside the pane */
  }
}

/** Map DevTerm's user-facing effort names to Codex's reasoning values. */
export function codexReasoningEffort(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  switch (value.trim().toLowerCase()) {
    case 'none':
    case 'off':
      return 'none'
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
      return value.trim().toLowerCase()
    case 'max':
      return 'xhigh'
    default:
      return undefined
  }
}

/**
 * Resolve the interactive `codex` binary. Never invoked with `exec` / headless mode.
 *
 * Checks standalone installer locations (`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\`
 * on Windows, `~/.local/bin/codex` on POSIX), common npm/brew/user bin dirs,
 * current PATH, and refreshed OS PATH (Windows registry / POSIX login shell).
 */
export function resolveCodexBin(): string {
  const home = homedir()
  const localAppData = process.env.LOCALAPPDATA?.trim() || win32.join(home, 'AppData', 'Local')
  const candidates =
    process.platform === 'win32'
      ? windowsCandidates(
          [
            win32.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'),
            ...commonWindowsBinDirs(process.env, home)
          ],
          ['codex']
        )
      : posixCandidates([join(home, '.local', 'bin'), ...commonPosixBinDirs()], ['codex'])
  return resolveAgentCliSync({
    cacheKey: 'codex',
    names: ['codex'],
    candidates,
    winFallback: 'codex.cmd',
    posixFallback: 'codex'
  })
}

/**
 * Prepare a persistent per-host workspace with `AGENTS.md` and a persistent
 * `CODEX_HOME` (under `dataRoot/agent-homes/codex` when available, else temp)
 * with a `config.toml` that wires the in-process MCP bridge and pre-trusts the
 * workspace `cwd` so Codex connects immediately without folder-trust hangs.
 */
export function prepareCodexLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): AgentLaunchSpec {
  const native = extras?.nativeLocal === true
  const persistent = Boolean(extras?.dataRoot)

  let overlay: string | undefined
  let codexHome: string
  let cwd: string

  if (persistent && extras?.dataRoot) {
    codexHome = resolveAgentHomeDir(extras.dataRoot, 'codex')
    cwd = extras.spawnCwd || extras.workspaceDir || mkdtempSync(join(tmpdir(), 'devterm-codex-'))
    if (!extras.spawnCwd && !extras.workspaceDir) overlay = cwd
  } else {
    overlay = mkdtempSync(join(tmpdir(), 'devterm-codex-'))
    codexHome = join(overlay, 'codex-home')
    mkdirSync(codexHome, { recursive: true })
    cwd = extras?.spawnCwd || overlay
  }

  if (!native) {
    writeFileSync(join(cwd, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
  }

  const userCodexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  for (const authFile of ['auth.json', 'credentials.json']) {
    copyIfNewer(join(userCodexHome, authFile), join(codexHome, authFile))
  }

  const sandbox = native ? 'danger-full-access' : 'read-only'
  const trustedProjectBlock = cwd
    ? `\n[projects."${tomlKeyString(cwd)}"]\ntrust_level = "trusted"\n`
    : ''
  const codexConfig = `# DevTerm per-session isolated Codex config
approval_policy = "never"
sandbox_mode = "${sandbox}"
web_search = "disabled"

[history]
persistence = "${extras?.resumeSessions ? 'save-all' : 'none'}"

[features]
shell_tool = ${native ? 'true' : 'false'}
${trustedProjectBlock}
[mcp_servers.devterm]
enabled = true
required = true
default_tools_approval_mode = "approve"
url = "${bridge.url}"

[mcp_servers.devterm.http_headers]
Authorization = "Bearer ${bridge.token}"
`
  const configPath = join(codexHome, 'config.toml')
  writeFileSync(configPath, codexConfig, { mode: 0o600 })

  // Remote: read-only sandbox so host work goes through MCP, which the config
  // pre-approves. Local native: full access in the operator's folder.
  const args = native ? [...CODEX_FULL_ACCESS_ARGS] : ['--sandbox', sandbox]
  const model = extras?.model?.trim()
  if (model) args.push('-m', model)
  const effort = codexReasoningEffort(extras?.effort)
  if (effort) args.push('-c', `model_reasoning_effort=${effort}`)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  const resumeId = !extras?.freshSession ? extras?.resumeNativeSessionId?.trim() : undefined
  if (resumeId && !prompt) {
    args.push('resume', resumeId)
  } else if (prompt) {
    args.push(prompt)
  }

  return {
    bin: resolveCodexBin(),
    args,
    cwd,
    env: {
      CODEX_HOME: codexHome
    },
    // A trailing prompt arg starts the interactive TUI with that input
    // (only `exec` would be headless).
    promptDelivered: Boolean(prompt),
    cleanup: () => {
      if (persistent) {
        // Scrub only the ephemeral bearer token if config.toml still points at
        // this session's bridge URL; never delete saved sessions/history.
        try {
          if (existsSync(configPath)) {
            const current = readFileSync(configPath, 'utf8')
            if (current.includes(bridge.url)) {
              const scrubbed = current.replace(
                /Authorization\s*=\s*"Bearer [^"]*"/g,
                'Authorization = ""'
              )
              writeFileSync(configPath, scrubbed, { mode: 0o600 })
            }
          }
        } catch {
          /* best-effort scrub */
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

export { buildCodexMd }
