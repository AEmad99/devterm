import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, win32 } from 'path'
import type { BridgeInfo } from '../mcp/server'
import type { AgentEffort } from '@shared/types'
import type { AgentLaunchExtras, AgentLaunchSpec } from './launch'
import {
  commonPosixBinDirs,
  commonWindowsBinDirs,
  posixCandidates,
  resolveAgentCli,
  windowsCandidates
} from './resolve-cli'
import { buildAntigravityMd } from './context'

/** Map DevTerm effort levels onto agy's `--effort` (low | medium | high). */
export function antigravityEffort(value: unknown): AgentEffort | undefined {
  if (value === 'max') return 'high'
  return value === 'low' || value === 'medium' || value === 'high' ? value : undefined
}

/**
 * CLI-arg budget for the handoff prompt (same Windows CreateProcess cap
 * concern as the opencode launcher). Oversized prompts fall back to the
 * renderer's PTY injection.
 */
export const ANTIGRAVITY_PROMPT_ARG_LIMIT = 12000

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
 * and `.antigravity/mcp.json` / `mcp.json` files wiring the in-process MCP bridge.
 * Returns the spawn spec for interactive `agy` / `antigravity`.
 *
 * Remote: cwd is the overlay, so those files are discovered. Native local: cwd
 * is the operator folder and the overlay MCP files are not on the walk — same
 * class of bug Grok had before GROK_HOME isolation. Tokens stay in the overlay.
 */
export async function prepareAntigravityLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  const overlay = mkdtempSync(join(tmpdir(), 'devterm-antigravity-'))
  if (!extras?.nativeLocal) {
    writeFileSync(join(overlay, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
  } else if (extras.appendSystemPrompt) {
    writeFileSync(join(overlay, 'DEVTERM.md'), extras.appendSystemPrompt, { mode: 0o600 })
  }

  const mcpConfig = {
    mcpServers: {
      devterm: {
        url: bridge.url,
        headers: {
          Authorization: `Bearer ${bridge.token}`
        }
      }
    }
  }

  const jsonContent = JSON.stringify(mcpConfig, null, 2)
  const antiDir = join(overlay, '.antigravity')
  mkdirSync(antiDir, { recursive: true })
  writeFileSync(join(antiDir, 'mcp.json'), jsonContent, { mode: 0o600 })

  const geminiDir = join(overlay, '.gemini', 'antigravity-cli')
  mkdirSync(geminiDir, { recursive: true })
  writeFileSync(join(geminiDir, 'mcp.json'), jsonContent, { mode: 0o600 })

  writeFileSync(join(overlay, 'mcp.json'), jsonContent, { mode: 0o600 })

  // A positional prompt starts an INTERACTIVE session with that initial input
  // (only `-p`/`--prompt` is headless) — so the handoff task travels on argv.
  // `--model` takes the model slug/display name for this session; `--effort`
  // takes low | medium | high.
  const args: string[] = []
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
    // Oversized prompts stay out of argv (CreateProcess command-line cap) and
    // are typed into the TUI by the renderer's PTY injection fallback.
  }

  return {
    bin: await resolveAntigravityBin(),
    args,
    cwd: extras?.spawnCwd || overlay,
    env: {},
    promptDelivered,
    cleanup: () => {
      try {
        rmSync(overlay, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
}

export { buildAntigravityMd }
