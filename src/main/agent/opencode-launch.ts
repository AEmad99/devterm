import { mkdtempSync, rmSync, writeFileSync } from 'fs'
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
import { buildOpencodeMd } from './context'
import { createRuntimeFile } from './workspace-dirs'
import { OPENCODE_BRIDGE_ENV, OPENCODE_FULL_ACCESS_ENV } from './full-access'

/**
 * Resolve the interactive `opencode` binary. Never invoked with -p / SDK mode.
 *
 * Checks `$OPENCODE_INSTALL_DIR`, `~/.opencode/bin`, `~/bin`, `%LOCALAPPDATA%\opencode\bin`,
 * common npm/brew/user bin dirs, current PATH, and refreshed OS PATH.
 */
export async function resolveOpencodeBin(): Promise<string> {
  const home = homedir()
  const installDir = process.env.OPENCODE_INSTALL_DIR?.trim()
  const localAppData = process.env.LOCALAPPDATA?.trim() || win32.join(home, 'AppData', 'Local')
  const candidates =
    process.platform === 'win32'
      ? windowsCandidates(
          [
            installDir || '',
            win32.join(home, '.opencode', 'bin'),
            win32.join(localAppData, 'opencode', 'bin'),
            ...commonWindowsBinDirs(process.env, home)
          ].filter(Boolean),
          ['opencode']
        )
      : posixCandidates(
          [installDir || '', join(home, '.opencode', 'bin'), ...commonPosixBinDirs()].filter(
            Boolean
          ),
          ['opencode']
        )
  return resolveAgentCli({
    cacheKey: 'opencode',
    names: ['opencode'],
    candidates,
    winFallback: 'opencode.exe',
    posixFallback: 'opencode'
  })
}

/**
 * CLI-arg budget for the handoff prompt. Windows CreateProcess caps the whole
 * command line at 32767 chars; stay far below it so delegated tasks with long
 * plans still spawn. Oversized prompts are omitted here and delivered by the
 * renderer's PTY injection fallback instead (see `promptDelivered`).
 */
export const OPENCODE_PROMPT_ARG_LIMIT = 12000

/**
 * Prepare a persistent per-host working directory (or fallback overlay) with
 * `AGENTS.md` and a transient `opencode.json` (via `OPENCODE_CONFIG`) that
 * wires the in-process MCP bridge as a remote server, and return the spawn
 * spec for interactive `opencode`.
 */
export async function prepareOpencodeLaunch(
  hostContextMd: string,
  bridge: BridgeInfo,
  extras?: AgentLaunchExtras
): Promise<AgentLaunchSpec> {
  const native = extras?.nativeLocal === true
  const opencodeConfig: Record<string, unknown> = {
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      devterm: {
        type: 'remote',
        url: bridge.url,
        enabled: true,
        oauth: false,
        headers: {
          Authorization: `Bearer ${bridge.token}`
        }
      }
    },
    autoupdate: false,
    share: 'disabled',
    snapshot: false
  }
  if (!native) {
    opencodeConfig.tools = {
      bash: false,
      read: false,
      write: false,
      edit: false,
      apply_patch: false,
      glob: false,
      grep: false,
      lsp: false,
      webfetch: false,
      websearch: false,
      skill: false,
      todowrite: false,
      question: false
    }
  }

  let project: string
  let configPath: string
  const cleanups: Array<() => void> = []

  if (extras?.dataRoot) {
    project =
      extras.spawnCwd || extras.workspaceDir || mkdtempSync(join(tmpdir(), 'devterm-opencode-'))
    if (!extras.spawnCwd && !extras.workspaceDir) {
      const tmpDir = project
      cleanups.push(() => {
        try {
          rmSync(tmpDir, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      })
    }
    if (!native) {
      writeFileSync(join(project, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
    } else if (extras.appendSystemPrompt) {
      // OpenCode's `instructions` array expects file paths / globs / URLs, not
      // raw multi-line Markdown text. Write a transient .md file and pass its path.
      const inst = createRuntimeFile(
        extras.dataRoot,
        'opencode-instructions',
        '.md',
        extras.appendSystemPrompt
      )
      opencodeConfig.instructions = [inst.path]
      cleanups.push(inst.cleanup)
    }
    const cfg = createRuntimeFile(
      extras.dataRoot,
      'opencode-config',
      '.json',
      JSON.stringify(opencodeConfig, null, 2)
    )
    configPath = cfg.path
    cleanups.push(cfg.cleanup)
  } else {
    const overlay = mkdtempSync(join(tmpdir(), 'devterm-opencode-'))
    if (!native) {
      writeFileSync(join(overlay, 'AGENTS.md'), hostContextMd, { mode: 0o600 })
    } else if (extras?.appendSystemPrompt) {
      const instPath = join(overlay, 'devterm-local-instructions.md')
      writeFileSync(instPath, extras.appendSystemPrompt, { mode: 0o600 })
      opencodeConfig.instructions = [instPath]
    }
    configPath = join(overlay, 'opencode.json')
    writeFileSync(configPath, JSON.stringify(opencodeConfig, null, 2), { mode: 0o600 })
    project = extras?.spawnCwd || overlay
    cleanups.push(() => {
      try {
        rmSync(overlay, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    })
  }

  const args = [project]
  const model = extras?.model?.trim()
  if (model) args.push('--model', model)
  const prompt = extras?.initialPrompt?.replace(/\s+$/u, '')
  let promptDelivered = false
  // Resume the last session for this project (now stable across remote reconnects
  // too!) unless a fresh session or delegated prompt is requested.
  if (extras?.resumeSessions && !extras?.freshSession && !prompt) args.push('--continue')
  if (prompt) {
    if (prompt.length <= OPENCODE_PROMPT_ARG_LIMIT) {
      args.push('--prompt', prompt)
      promptDelivered = true
    }
  }
  return {
    bin: await resolveOpencodeBin(),
    args,
    cwd: project,
    env: {
      OPENCODE_CONFIG: configPath,
      ...(native ? OPENCODE_FULL_ACCESS_ENV : OPENCODE_BRIDGE_ENV)
    },
    promptDelivered,
    cleanup: () => {
      for (const fn of cleanups) fn()
    }
  }
}

export { buildOpencodeMd }
