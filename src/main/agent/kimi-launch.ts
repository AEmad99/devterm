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
import { KIMI_FULL_ACCESS_ARGS, KIMI_TRUST_ENV } from './full-access'
import { resolveAgentHomeDir, scrubJsonMcpEntry } from './workspace-dirs'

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
 * Prepare a persistent `KIMI_CODE_HOME` (under `dataRoot/agent-homes/kimi`)
 * and persistent per-host workspace with `mcp.json` pointing at the in-process
 * MCP bridge, and return the spawn spec for interactive `kimi`.
 */
export async function prepareKimiLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  const persistent = Boolean(extras?.dataRoot)
  let overlay: string | undefined
  let kimiHome: string
  let cwd: string

  if (persistent && extras?.dataRoot) {
    kimiHome = resolveAgentHomeDir(extras.dataRoot, 'kimi')
    cwd = extras.spawnCwd || extras.workspaceDir || mkdtempSync(join(tmpdir(), 'devterm-kimi-'))
    if (!extras.spawnCwd && !extras.workspaceDir) overlay = cwd
  } else {
    overlay = mkdtempSync(join(tmpdir(), 'devterm-kimi-'))
    kimiHome = join(overlay, 'kimi-home')
    mkdirSync(kimiHome, { recursive: true, mode: 0o700 })
    cwd = extras?.spawnCwd || overlay
  }

  const userKimiHome = process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code')
  copyUserKimiState(userKimiHome, kimiHome)

  if (!extras?.nativeLocal) {
    writeFileSync(join(cwd, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
  } else if (extras.appendSystemPrompt) {
    writeFileSync(join(kimiHome, 'DEVTERM.md'), extras.appendSystemPrompt, { mode: 0o600 })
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
  const homeMcpPath = join(kimiHome, 'mcp.json')
  writeFileSync(homeMcpPath, mcpJson, { mode: 0o600 })

  let projMcpPath: string | undefined
  if (!extras?.nativeLocal) {
    const kimiCodeDir = join(cwd, '.kimi-code')
    mkdirSync(kimiCodeDir, { recursive: true })
    projMcpPath = join(kimiCodeDir, 'mcp.json')
    writeFileSync(projMcpPath, mcpJson, { mode: 0o600 })
  }

  // `-m` selects a model alias for this launch and keeps the interactive TUI.
  // `-p` would switch to non-interactive print mode, so the handoff prompt is
  // NOT passed here — the renderer types it into the TUI after startup.
  const args: string[] = [...KIMI_FULL_ACCESS_ARGS]
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)

  return {
    bin: await resolveKimiBin(),
    args,
    cwd,
    env: {
      KIMI_CODE_HOME: kimiHome,
      ...KIMI_TRUST_ENV
    },
    cleanup: () => {
      if (persistent) {
        scrubJsonMcpEntry(homeMcpPath, 'devterm', bridge.url, { removeIfEmpty: true })
        if (projMcpPath) {
          scrubJsonMcpEntry(projMcpPath, 'devterm', bridge.url, { removeIfEmpty: true })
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

export { buildKimiMd }
