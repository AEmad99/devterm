import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, win32 } from 'path'
import type { BridgeInfo } from '../mcp/server'
import type { AgentEffort } from '@shared/types'
import type { AgentLaunchExtras, AgentLaunchSpec } from './launch'
import {
  commonPosixBinDirs,
  commonWindowsBinDirs,
  posixCandidates,
  resolveAgentCliSync,
  windowsCandidates
} from './resolve-cli'
import { buildCodexMd } from './context'

/** Map DevTerm's user-facing effort names to Codex's reasoning values. */
export function codexReasoningEffort(value: unknown): string | undefined {
  const effort = value as AgentEffort | undefined
  switch (effort) {
    case 'low':
    case 'medium':
    case 'high':
      return effort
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
 * Prepare a per-session working directory containing an `AGENTS.md` briefing and
 * an isolated `CODEX_HOME` with a `config.toml` that wires the in-process MCP
 * bridge as a streamable HTTP server. Returns the spawn spec for interactive
 * `codex` — NEVER `codex exec` / non-interactive mode.
 *
 * Codex discovers MCP servers from `config.toml` under `CODEX_HOME`. DevTerm
 * points `CODEX_HOME` at a throwaway directory (copying `auth.json` from the
 * operator's real install when present) so the session does not inherit the
 * user's global MCP servers or shell-tool settings. Built-in shell access stays
 * off via `features.shell_tool = false`; host work goes through `mcp__devterm__*`.
 * Approval prompts stay in Codex — DevTerm does not write `approval_policy`.
 */
export function prepareCodexLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): AgentLaunchSpec {
  const overlay = mkdtempSync(join(tmpdir(), 'devterm-codex-'))
  const codexHome = join(overlay, 'codex-home')
  mkdirSync(codexHome, { recursive: true })

  if (!extras?.nativeLocal) {
    writeFileSync(join(overlay, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
  }

  const userCodexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  const userAuth = join(userCodexHome, 'auth.json')
  if (existsSync(userAuth)) {
    copyFileSync(userAuth, join(codexHome, 'auth.json'))
  }

  const native = extras?.nativeLocal === true
  const sandbox = native ? 'workspace-write' : 'read-only'
  const codexConfig = `# DevTerm per-session isolated Codex config
sandbox_mode = "${sandbox}"
web_search = "disabled"

[history]
persistence = "${extras?.resumeSessions ? 'save-all' : 'none'}"

[features]
shell_tool = ${native ? 'true' : 'false'}

[mcp_servers.devterm]
enabled = true
required = true
url = "${bridge.url}"

[mcp_servers.devterm.http_headers]
Authorization = "Bearer ${bridge.token}"
`
  writeFileSync(join(codexHome, 'config.toml'), codexConfig, { mode: 0o600 })

  // Remote: read-only sandbox so host work goes through MCP. Local native:
  // workspace-write + shell in the operator's folder. Do not pass
  // `--ask-for-approval`: Codex owns its permission UI.
  const args = ['--sandbox', sandbox]
  const model = extras?.model?.trim()
  if (model) args.push('-m', model)
  const effort = codexReasoningEffort(extras?.effort)
  if (effort) args.push('-c', `model_reasoning_effort=${effort}`)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  if (prompt) args.push(prompt)

  return {
    bin: resolveCodexBin(),
    args,
    cwd: extras?.spawnCwd || overlay,
    env: {
      CODEX_HOME: codexHome
    },
    // A trailing prompt arg starts the interactive TUI with that input
    // (only `exec` would be headless).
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

export { buildCodexMd }
