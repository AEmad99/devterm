import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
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
import { buildKimiMd } from './context'

/**
 * Resolve the interactive `kimi` binary (Moonshot AI Kimi Code CLI). Never
 * invoked in non-interactive mode.
 *
 * Checks `~/.local/bin`, `~/.kimi-code/bin`, `%LOCALAPPDATA%\Programs\kimi`,
 * common npm/brew/user bin dirs, current PATH, and refreshed OS PATH.
 */
export async function resolveKimiBin(): Promise<string> {
  const home = homedir()
  const localAppData = process.env.LOCALAPPDATA?.trim() || win32.join(home, 'AppData', 'Local')
  const candidates =
    process.platform === 'win32'
      ? windowsCandidates(
          [
            win32.join(home, '.local', 'bin'),
            win32.join(home, '.kimi-code', 'bin'),
            win32.join(localAppData, 'Programs', 'kimi'),
            win32.join(localAppData, 'Programs', 'kimi-code'),
            ...commonWindowsBinDirs(process.env, home)
          ],
          ['kimi']
        )
      : posixCandidates(
          [join(home, '.local', 'bin'), join(home, '.kimi-code', 'bin'), ...commonPosixBinDirs()],
          ['kimi']
        )
  return resolveAgentCli({
    cacheKey: 'kimi',
    names: ['kimi'],
    candidates,
    winFallback: 'kimi.exe',
    posixFallback: 'kimi'
  })
}

/**
 * Copy the user's Kimi Code config and OAuth credentials into an isolated
 * `KIMI_CODE_HOME`, intentionally excluding the user's global `mcp.json`.
 */
export function copyUserKimiState(srcHome: string, destHome: string): void {
  for (const file of ['config.toml', 'tui.toml']) {
    const src = join(srcHome, file)
    if (!existsSync(src)) continue
    try {
      copyFileSync(src, join(destHome, file))
    } catch {
      /* user can reconfigure inside the pane */
    }
  }
  const srcCreds = join(srcHome, 'credentials')
  if (existsSync(srcCreds)) {
    try {
      cpSync(srcCreds, join(destHome, 'credentials'), { recursive: true, force: true })
    } catch {
      /* operator can still /login inside the pane */
    }
  }
}

/**
 * Prepare an isolated `KIMI_CODE_HOME` with `mcp.json` pointing at the
 * in-process MCP bridge (HTTP transport, bearer header), and return the spawn
 * spec for interactive `kimi`. NEVER non-interactive / `--prompt` mode.
 *
 * Kimi Code CLI honors `KIMI_CODE_HOME` for its data root (`config.toml`,
 * `credentials/`, and user-level `mcp.json`). Isolating it ensures DevTerm MCP
 * loads on BOTH remote and native-local sessions (where cwd is the operator's
 * folder, not the temp overlay) without planting a bearer token in the project
 * tree or leaking the operator's global MCP servers.
 */
export async function prepareKimiLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  const overlay = mkdtempSync(join(tmpdir(), 'devterm-kimi-'))
  const kimiHome = join(overlay, 'kimi-home')
  mkdirSync(kimiHome, { recursive: true, mode: 0o700 })

  const userKimiHome = process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code')
  copyUserKimiState(userKimiHome, kimiHome)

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
  const mcpJson = JSON.stringify(mcpConfig, null, 2)
  writeFileSync(join(kimiHome, 'mcp.json'), mcpJson, { mode: 0o600 })

  // On remote (cwd = overlay), also plant project-level .kimi-code/mcp.json.
  if (!extras?.nativeLocal) {
    const kimiCodeDir = join(overlay, '.kimi-code')
    mkdirSync(kimiCodeDir, { recursive: true })
    writeFileSync(join(kimiCodeDir, 'mcp.json'), mcpJson, { mode: 0o600 })
  }

  // `-m` selects a model alias for this launch and keeps the interactive TUI.
  // `-p` would switch to non-interactive print mode, so the handoff prompt is
  // NOT passed here — the renderer types it into the TUI after startup.
  const args: string[] = []
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)

  return {
    bin: await resolveKimiBin(),
    args,
    cwd: extras?.spawnCwd || overlay,
    env: {
      KIMI_CODE_HOME: kimiHome
    },
    cleanup: () => {
      try {
        rmSync(overlay, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
}

export { buildKimiMd }
