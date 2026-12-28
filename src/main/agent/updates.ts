import { spawn } from 'child_process'
import { homedir } from 'os'
import {
  EXTERNAL_AGENT_KINDS,
  isCustomAgentKind,
  type AgentUpdateInfo,
  type AgentUpdateResult,
  type CustomAgentKind,
  type ExternalAgentKind
} from '@shared/types'
import { stripAnsi } from '../search/ansi'
import { isBinPath, resolveAgentBin } from './agent-bin'
import { agentProfiles, splitCommand } from './agent-profiles'
import { resolveCommandBin } from './agent-start'
import { buildWindowsCmdLine } from './chat/transport'
import { clearCliCache, isExistingFile, withBinDirOnPath } from './resolve-cli'

/**
 * Version check and update for the external agent CLIs on this computer.
 *
 * Each CLI is updated by its own updater, because only that knows how it was
 * installed (npm, native installer, Homebrew, ...). DevTerm never downloads or
 * replaces a binary itself. The bundled DevTerm Agent ships with the app.
 */

export function isUpdatableAgent(value: unknown): value is ExternalAgentKind {
  return EXTERNAL_AGENT_KINDS.includes(value as ExternalAgentKind)
}

interface UpdateSpec {
  args: string[]
  env?: Record<string, string>
  /** Where the vendor publishes the current version. */
  latestUrl: string
  parseLatest: (body: string) => string | undefined
}

const jsonVersion = (body: string): string | undefined => {
  const version = (JSON.parse(body) as { version?: unknown }).version
  return typeof version === 'string' ? version : undefined
}

const npm = (pkg: string): Pick<UpdateSpec, 'latestUrl' | 'parseLatest'> => ({
  latestUrl: `https://registry.npmjs.org/${pkg}/latest`,
  parseLatest: jsonVersion
})

export function antigravityManifestUrl(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const os = platform === 'win32' ? 'windows' : platform
  const cpu = arch === 'x64' ? 'amd64' : arch
  return `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${os}_${cpu}.json`
}

export const UPDATE_SPECS: Record<ExternalAgentKind, UpdateSpec> = {
  claude: { args: ['update'], ...npm('@anthropic-ai/claude-code') },
  pi: { args: ['update', '--self'], ...npm('@earendil-works/pi-coding-agent') },
  opencode: { args: ['upgrade'], ...npm('opencode-ai') },
  kimi: { args: ['upgrade', '--yes'], ...npm('@moonshot-ai/kimi-code') },
  codex: { args: ['update'], ...npm('@openai/codex') },
  grok: {
    args: ['update'],
    latestUrl: 'https://x.ai/cli/stable',
    parseLatest: (body) => body.trim()
  },
  antigravity: {
    args: ['update'],
    latestUrl: antigravityManifestUrl(),
    parseLatest: jsonVersion
  },
  // Muse has no update subcommand. Its launcher updates itself on start, and
  // this variable makes it finish the update before it prints the version.
  muse: {
    args: ['--version'],
    env: { MUSE_SYNC_UPDATE: '1' },
    latestUrl: 'https://api.meta.ai/muse-code/channels/muse-stable',
    parseLatest: jsonVersion
  },
  // Cursor publishes the version only inside its install script.
  cursor: {
    args: ['update'],
    latestUrl: 'https://cursor.com/install',
    parseLatest: (body) => body.match(/downloads\.cursor\.com\/[^/\s"]+\/([^/\s"]+)\//)?.[1]
  }
}

/** First version number in `--version` output, with any `-suffix`. */
export function parseVersion(text: string | undefined): string | undefined {
  return text?.match(/\d+\.\d+(?:\.\d+)*(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?/)?.[0]
}

export function isOutdated(
  kind: ExternalAgentKind,
  installed: string | undefined,
  latest: string | undefined
): boolean {
  if (!installed || !latest) return false
  const split = (v: string): [number[], string] => {
    const dash = v.indexOf('-')
    const core = dash < 0 ? v : v.slice(0, dash)
    return [core.split('.').map(Number), dash < 0 ? '' : v.slice(dash + 1)]
  }
  const [a, aSuffix] = split(installed)
  const [b, bSuffix] = split(latest)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff < 0
  }
  // Cursor can ship twice a day: same date, different commit.
  if (kind === 'cursor') return aSuffix !== bSuffix
  // 1.2.0-beta is older than 1.2.0. Other suffixes (Muse build ids) are ignored.
  return Boolean(aSuffix && !bSuffix)
}

const ESC = String.fromCharCode(27)
const MAX_OUTPUT = 6000

/** Readable updater output: no colors, and only the last frame of a spinner. */
export function cleanOutput(raw: string): string {
  const eraseLine = new RegExp(`\\r|${ESC}\\[\\d*G|${ESC}\\[\\d*D|${ESC}\\[[0-2]?K`, 'g')
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const frames = line
        .split(eraseLine)
        .map((f) => stripAnsi(f).trimEnd())
        .filter(Boolean)
      return frames[frames.length - 1] ?? ''
    })
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
  return lines.join('\n').slice(-MAX_OUTPUT)
}

export interface CliRun {
  code: number
  output: string
  timedOut: boolean
}

export type RunCli = (
  bin: string,
  args: string[],
  /** `shell` runs `bin` as a command line, for an update command the operator typed. */
  opts: { env?: Record<string, string>; timeoutMs: number; shell?: boolean }
) => Promise<CliRun>

/** Run a CLI without a window or a terminal, and collect what it prints. */
export const runCli: RunCli = (bin, args, { env, timeoutMs, shell }) =>
  new Promise((resolve) => {
    const base: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      // DevTerm's own Electron/Node settings must not reach npm or the CLI.
      if (v === undefined || /^(ELECTRON_|NODE_ENV$|NODE_OPTIONS$|MUSE_NO_AUTO_UPDATE$)/i.test(k)) {
        continue
      }
      base[k] = v
    }
    const fullEnv = { ...withBinDirOnPath(base, bin), NO_COLOR: '1', ...env }
    const win = process.platform === 'win32'
    const batch = !shell && win && /\.(?:cmd|bat)$/i.test(bin)
    const child = spawn(
      batch ? process.env.ComSpec || 'cmd.exe' : bin,
      batch ? ['/d', '/s', '/c', buildWindowsCmdLine(bin, args)] : args,
      {
        cwd: homedir(),
        env: fullEnv,
        // No stdin: an updater that wants to ask something fails instead of hanging.
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell,
        windowsVerbatimArguments: batch,
        // Own process group, so a timeout also stops the npm it started.
        detached: !win
      }
    )
    const chunks: Buffer[] = []
    let timedOut = false
    let done = false
    const finish = (code: number, extra = '') => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({
        code,
        output: cleanOutput(Buffer.concat(chunks).toString('utf8') + extra),
        timedOut
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (win) {
          spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).on(
            'error',
            () => undefined
          )
        } else if (child.pid) {
          process.kill(-child.pid, 'SIGKILL')
        }
      } catch {
        /* already gone */
      }
      finish(1)
    }, timeoutMs)
    child.stdout?.on('data', (d: Buffer) => chunks.push(d))
    child.stderr?.on('data', (d: Buffer) => chunks.push(d))
    child.on('error', (err) => finish(127, `\n${err.message}`))
    child.on('close', (code) => finish(code ?? 1))
  })

type UpdateKind = ExternalAgentKind | CustomAgentKind

export interface AgentUpdaterDeps {
  fetchText: (url: string) => Promise<string>
  /** Agents of this kind running on this computer right now. */
  runningCount: (kind: UpdateKind) => number
  resolveBin?: (kind: ExternalAgentKind) => Promise<string | undefined>
  run?: RunCli
}

const LATEST_TTL_MS = 10 * 60_000
const VERSION_TIMEOUT_MS = 20_000
const UPDATE_TIMEOUT_MS = 10 * 60_000

const updateOutput = (run: CliRun): string =>
  run.timedOut ? `${run.output}\nStopped after 10 minutes without finishing.`.trim() : run.output

export class AgentUpdater {
  private latest = new Map<ExternalAgentKind, { version: string; at: number }>()
  private active = new Map<UpdateKind, Promise<AgentUpdateResult>>()

  constructor(private deps: AgentUpdaterDeps) {}

  /** One agent's state. `force` skips the cached latest version. */
  async check(kind: UpdateKind, force = false): Promise<AgentUpdateInfo> {
    if (isCustomAgentKind(kind)) return this.checkCustom(kind)
    const bin = await this.bin(kind)
    if (!bin) return { kind, installed: false, outdated: false, running: 0 }
    const [version, latest] = await Promise.all([
      this.installedVersion(kind, bin),
      this.latestVersion(kind, force).catch(() => undefined)
    ])
    return {
      kind,
      installed: true,
      path: bin,
      version,
      latestVersion: latest,
      outdated: isOutdated(kind, version, latest),
      running: this.deps.runningCount(kind)
    }
  }

  /** Run the CLI's own updater. A second call joins the one in progress. */
  update(kind: UpdateKind): Promise<AgentUpdateResult> {
    const existing = this.active.get(kind)
    if (existing) return existing
    const start = isCustomAgentKind(kind) ? this.updateCustom(kind) : this.runUpdate(kind)
    const job = start.finally(() => this.active.delete(kind))
    this.active.set(kind, job)
    return job
  }

  /** DevTerm can't know a custom agent's versions, only whether it is there. */
  private async checkCustom(kind: CustomAgentKind): Promise<AgentUpdateInfo> {
    const word = splitCommand(agentProfiles().get(kind)?.command ?? '')[0]
    const path = word ? await resolveCommandBin(word) : undefined
    return {
      kind,
      installed: Boolean(path),
      path,
      outdated: false,
      running: this.deps.runningCount(kind)
    }
  }

  private async updateCustom(kind: CustomAgentKind): Promise<AgentUpdateResult> {
    const command = agentProfiles().get(kind)?.updateCommand
    if (!command) throw new Error('This agent has no update command.')
    const run = await this.run(command, [], {
      env: agentProfiles().env(kind),
      timeoutMs: UPDATE_TIMEOUT_MS,
      shell: true
    })
    clearCliCache()
    return {
      ok: run.code === 0,
      changed: false,
      output: updateOutput(run),
      info: await this.checkCustom(kind)
    }
  }

  private async runUpdate(kind: ExternalAgentKind): Promise<AgentUpdateResult> {
    const bin = await this.bin(kind)
    if (!bin) {
      return {
        ok: false,
        changed: false,
        output: 'The CLI was not found on this computer.',
        info: { kind, installed: false, outdated: false, running: 0 }
      }
    }
    const before = await this.installedVersion(kind, bin)
    const spec = UPDATE_SPECS[kind]
    const run = await this.run(bin, spec.args, { env: spec.env, timeoutMs: UPDATE_TIMEOUT_MS })
    // The updater may have moved the binary.
    clearCliCache()
    const info = await this.check(kind)
    return {
      ok: run.code === 0,
      changed: Boolean(info.version && info.version !== before),
      output: updateOutput(run),
      info
    }
  }

  private get run(): RunCli {
    return this.deps.run ?? runCli
  }

  private async bin(kind: ExternalAgentKind): Promise<string | undefined> {
    try {
      const bin = await (this.deps.resolveBin ?? resolveAgentBin)(kind)
      if (!bin || !isBinPath(bin)) return undefined
      // Cursor falls back to a fixed path that may not exist.
      return this.deps.resolveBin || isExistingFile(bin) ? bin : undefined
    } catch {
      return undefined
    }
  }

  private async installedVersion(
    kind: ExternalAgentKind,
    bin: string
  ): Promise<string | undefined> {
    const { output, code } = await this.run(bin, ['--version'], {
      // Reading the version must not start Muse's background update.
      env: kind === 'muse' ? { MUSE_NO_AUTO_UPDATE: '1' } : undefined,
      timeoutMs: VERSION_TIMEOUT_MS
    })
    return code === 0 ? parseVersion(output) : undefined
  }

  private async latestVersion(
    kind: ExternalAgentKind,
    force: boolean
  ): Promise<string | undefined> {
    const cached = this.latest.get(kind)
    if (!force && cached && Date.now() - cached.at < LATEST_TTL_MS) return cached.version
    const spec = UPDATE_SPECS[kind]
    const version = parseVersion(spec.parseLatest(await this.deps.fetchText(spec.latestUrl)))
    if (version) this.latest.set(kind, { version, at: Date.now() })
    return version
  }
}
