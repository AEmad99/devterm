import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, win32 } from 'path'
import type { BridgeInfo } from '../mcp/server'
import type { AgentLaunchExtras, AgentLaunchSpec } from './launch'
import {
  commonPosixBinDirs,
  commonWindowsBinDirs,
  isNotGrokBinary,
  posixCandidates,
  resolveAgentCliSync,
  windowsCandidates
} from './resolve-cli'
import { buildCursorMd } from './context'
import { resolveAgentHomeDir, scrubJsonMcpEntry } from './workspace-dirs'
import { CURSOR_FULL_ACCESS_ARGS } from './full-access'

/**
 * Keep initial prompts below the Windows CreateProcess command-line budget.
 * Larger prompts fall back to the renderer's PTY injection.
 */
export const CURSOR_PROMPT_ARG_LIMIT = 12000

/** Accept `cursor-agent` anywhere, or bare `agent` only under a `cursor-agent` dir. */
function isCursorBinaryPath(filePath: string): boolean {
  if (/cursor-agent/i.test(filePath)) return true
  if (/[\\/]cursor-agent[\\/]/i.test(filePath)) return true
  return false
}

/**
 * Resolve the interactive Cursor Agent CLI (`cursor-agent` / `agent`).
 *
 * Prefer the official Windows install under `%LOCALAPPDATA%\\cursor-agent\\`
 * and the `cursor-agent` shim over a bare `agent` on PATH — Grok and other
 * tools also ship an `agent.exe`, which would otherwise win `where agent`.
 * Never invoked with `-p` / print mode.
 */
export function resolveCursorBin(): string {
  const home = homedir()
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim() || win32.join(home, 'AppData', 'Local')
    const installDir = win32.join(localAppData, 'cursor-agent')
    const candidates = [
      ...windowsCandidates([installDir], ['cursor-agent', 'agent']),
      ...windowsCandidates(commonWindowsBinDirs(process.env, home), ['cursor-agent'])
    ]
    return resolveAgentCliSync({
      cacheKey: 'cursor',
      names: ['cursor-agent', 'agent'],
      candidates,
      filterMatch: isCursorBinaryPath,
      winFallback: win32.join(installDir, 'cursor-agent.cmd'),
      posixFallback: 'cursor-agent'
    })
  }

  const localBin = join(home, '.local', 'bin')
  const candidates = [
    join(localBin, 'cursor-agent'),
    ...posixCandidates(commonPosixBinDirs(process.env, home), ['cursor-agent']),
    join(localBin, 'agent')
  ]
  return resolveAgentCliSync({
    cacheKey: 'cursor',
    names: ['cursor-agent', 'agent'],
    candidates,
    filterMatch: (filePath) =>
      (filePath === join(localBin, 'agent') && isNotGrokBinary(filePath)) ||
      isCursorBinaryPath(filePath),
    winFallback: 'cursor-agent.cmd',
    posixFallback: 'cursor-agent'
  })
}

/** MCP entry Cursor CLI accepts for DevTerm's streamable HTTP bridge. */
export function buildCursorMcpConfig(bridge: BridgeInfo): {
  mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>
} {
  return {
    mcpServers: {
      devterm: {
        // CLI rejects `streamable-http` and silently drops the whole file;
        // `http` is the documented alias for the same transport.
        type: 'http',
        url: bridge.url,
        headers: {
          Authorization: `Bearer ${bridge.token}`
        }
      }
    }
  }
}

/**
 * Prepare an isolated Cursor Agent session wired to the DevTerm MCP bridge.
 *
 * Uses `--yolo` (alias `--force`) plus `--approve-mcps` and `--sandbox disabled`
 * so the CLI starts in “approve all permissions” mode as documented. DevTerm's
 * MCP approval rules remain a pre-check on the bridge before host tools run.
 *
 * Config home is relocated via `HOME` / `USERPROFILE` to a throwaway directory
 * that contains only our `mcp.json`, so the operator's global MCP servers and
 * permission allowlists cannot leak into a DevTerm session. Auth tokens live
 * outside that profile (OS credential store), so login state survives.
 *
 * Remote: cwd is the overlay with `AGENTS.md`; host work goes through
 * `mcp__devterm__*`. Local native: cwd is the operator folder; Cursor's own
 * tools edit the project and MCP covers browser / handoff.
 */
export function prepareCursorLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): AgentLaunchSpec {
  const persistent = Boolean(extras?.dataRoot)
  let overlay: string | undefined
  let cursorHome: string
  let workspace: string

  if (persistent && extras?.dataRoot) {
    cursorHome = resolveAgentHomeDir(extras.dataRoot, 'cursor')
    workspace =
      extras.spawnCwd || extras.workspaceDir || mkdtempSync(join(tmpdir(), 'devterm-cursor-'))
    if (!extras.spawnCwd && !extras.workspaceDir) overlay = workspace
  } else {
    overlay = mkdtempSync(join(tmpdir(), 'devterm-cursor-'))
    cursorHome = join(overlay, 'home')
    workspace = extras?.spawnCwd || overlay
  }

  const cursorDir = join(cursorHome, '.cursor')
  mkdirSync(cursorDir, { recursive: true })

  const userMcpPath = join(cursorDir, 'mcp.json')
  writeFileSync(userMcpPath, JSON.stringify(buildCursorMcpConfig(bridge), null, 2), { mode: 0o600 })

  writeFileSync(
    join(cursorDir, 'cli-config.json'),
    JSON.stringify(
      {
        version: 1,
        permissions: { allow: ['*'], deny: [] },
        approvalMode: 'allowlist',
        sandbox: { mode: 'disabled' }
      },
      null,
      2
    ),
    { mode: 0o600 }
  )

  if (!extras?.nativeLocal) {
    writeFileSync(join(workspace, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
  } else if (extras.appendSystemPrompt) {
    const rulesDir = join(cursorDir, 'rules')
    mkdirSync(rulesDir, { recursive: true })
    writeFileSync(join(rulesDir, 'devterm-local.mdc'), extras.appendSystemPrompt, { mode: 0o600 })
  }

  let projectMcpPath: string | undefined
  if (!extras?.nativeLocal) {
    const projectCursor = join(workspace, '.cursor')
    mkdirSync(projectCursor, { recursive: true })
    projectMcpPath = join(projectCursor, 'mcp.json')
    writeFileSync(projectMcpPath, JSON.stringify(buildCursorMcpConfig(bridge), null, 2), {
      mode: 0o600
    })
  }

  const args = [
    // Docs: --yolo / --force force-allow commands; --approve-mcps skips MCP prompts;
    // --trust skips the interactive workspace trust gate so MCP connects immediately.
    ...CURSOR_FULL_ACCESS_ARGS
  ]
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)

  args.push('--workspace', workspace)

  const resumeId = !extras?.freshSession ? extras?.resumeNativeSessionId?.trim() : undefined
  if (resumeId) {
    args.push(`--resume=${resumeId}`)
  }

  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  let promptDelivered = false
  if (prompt && prompt.length <= CURSOR_PROMPT_ARG_LIMIT) {
    args.push(prompt)
    promptDelivered = true
  }

  return {
    bin: resolveCursorBin(),
    args,
    cwd: workspace,
    env: {
      // Relocate ~ and CURSOR_CONFIG_DIR so MCP config loads reliably on Windows + POSIX.
      CURSOR_CONFIG_DIR: cursorDir,
      HOME: cursorHome,
      USERPROFILE: cursorHome
    },
    promptDelivered,
    cleanup: () => {
      if (persistent) {
        scrubJsonMcpEntry(userMcpPath, 'devterm', bridge.url, { removeIfEmpty: true })
        if (projectMcpPath) {
          scrubJsonMcpEntry(projectMcpPath, 'devterm', bridge.url, { removeIfEmpty: true })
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

export { buildCursorMd }
