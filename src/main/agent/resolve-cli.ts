import { execFile, execFileSync } from 'child_process'
import { existsSync, realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { delimiter, isAbsolute, win32, posix } from 'path'
import { promisify } from 'util'
import type { AgentKind } from '@shared/types'

const execFileAsync = promisify(execFile)

/**
 * Shared resolution helpers for external coding-agent CLIs (`agy`, `claude`,
 * `codex`, `opencode`, `kimi`, `grok`, `muse`, `cursor-agent`, `pi`).
 *
 * GUI apps on Windows, macOS, and Linux often inherit a stale or minimal PATH
 * that misses per-user installer directories (`%LOCALAPPDATA%\agy\bin`,
 * `~/.local/bin`, `~/.opencode/bin`, `%APPDATA%\npm`, Homebrew, etc.).
 * Passing a bare fallback command name to `node-pty` then fails on Windows
 * with an opaque `Error: File not found: ` (empty path).
 */

export interface ResolveCliOptions {
  /** Cache key (defaults to `names[0]`). */
  cacheKey?: string
  /** Command names to look up, in priority order (e.g. `['agy', 'antigravity']`). */
  names: string[]
  /** Known absolute binary paths checked before PATH (in priority order). */
  candidates?: string[]
  /**
   * Optional predicate applied to candidate and PATH matches (for example,
   * Cursor skips bare `agent` shims that belong to another CLI).
   */
  filterMatch?: (filePath: string) => boolean
  /** Bare fallback name returned on Windows when nothing resolves. */
  winFallback: string
  /** Bare fallback name returned on POSIX when nothing resolves. */
  posixFallback: string
}

export interface ResolveCliDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  isFile?: (filePath: string) => boolean
  lookupWhere?: (name: string) => Promise<string[]>
  lookupRegPathDirs?: () => Promise<string[]>
  lookupPosixCommand?: (name: string) => Promise<string | undefined>
  lookupPosixLoginCommand?: (name: string) => Promise<string | undefined>
}

const binCache = new Map<string, string>()

/** Clear cached CLI resolutions (used by tests and explicit retry/rediscovery). */
export function clearCliCache(): void {
  binCache.clear()
}

export function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/** True when a resolved binary is a real path rather than a bare command name. */
export function isAbsoluteOrRelPath(bin: string): boolean {
  return bin.includes('/') || bin.includes('\\')
}

/** Windows executable rank: native `.exe` beats `.cmd` / `.bat` shims. */
export function windowsExtRank(filePath: string): number {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.exe')) return 0
  if (lower.endsWith('.cmd')) return 1
  if (lower.endsWith('.bat')) return 2
  if (lower.endsWith('.com')) return 3
  return 4
}

/**
 * Pick the best Windows executable from a list of matches.
 *
 * npm installs a POSIX shell script (`foo`) alongside `foo.cmd`; CreateProcess
 * cannot run the extensionless POSIX shim (error 193). Native installers ship
 * `.exe`, which also avoids `cmd.exe` quoting pitfalls for prompts/args.
 */
export function pickBestWindowsMatch(paths: string[]): string | undefined {
  if (paths.length === 0) return undefined
  const ranked = paths
    .map((p, idx) => ({ p, idx, rank: windowsExtRank(p) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
  return ranked[0].p
}

/** Expand `%VAR%` references in Windows registry PATH strings. */
export function expandWindowsEnv(raw: string, env: NodeJS.ProcessEnv): string {
  return raw.replace(/%([^%]+)%/g, (full, name: string) => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())
    return key && env[key] !== undefined ? String(env[key]) : full
  })
}

/**
 * Parse directory entries from `reg query <key> /v Path` output.
 * Handles both `REG_SZ` and `REG_EXPAND_SZ`, and ignores empty/comment lines.
 */
export function parseRegQueryPath(stdout: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i)
    if (!match) continue
    const expanded = expandWindowsEnv(match[1].trim(), env)
    for (const part of expanded.split(';')) {
      const cleaned = part.trim().replace(/^"+|"+$/g, '')
      if (cleaned) dirs.push(cleaned)
    }
  }
  return dirs
}

/** Build candidate absolute paths for a binary name across Windows directories. */
export function windowsCandidates(dirs: string[], names: string[]): string[] {
  const exts = ['.exe', '.cmd', '.bat']
  const out: string[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      for (const ext of exts) {
        const candidate = win32.join(dir, `${name}${ext}`)
        const key = candidate.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(candidate)
      }
    }
  }
  return out
}

/** Build candidate absolute paths for a binary name across POSIX directories. */
export function posixCandidates(dirs: string[], names: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      const candidate = posix.join(dir, name)
      if (seen.has(candidate)) continue
      seen.add(candidate)
      out.push(candidate)
    }
  }
  return out
}

/** Common per-user and package-manager bin directories on Windows. */
export function commonWindowsBinDirs(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string[] {
  const userProfile = env.USERPROFILE?.trim() || home
  const appData =
    env.APPDATA?.trim() || (userProfile ? win32.join(userProfile, 'AppData', 'Roaming') : '')
  const localAppData =
    env.LOCALAPPDATA?.trim() || (userProfile ? win32.join(userProfile, 'AppData', 'Local') : '')
  return [
    userProfile ? win32.join(userProfile, '.local', 'bin') : '',
    userProfile ? win32.join(userProfile, 'bin') : '',
    appData ? win32.join(appData, 'npm') : '',
    localAppData ? win32.join(localAppData, 'Programs', 'nodejs') : '',
    userProfile ? win32.join(userProfile, '.bun', 'bin') : '',
    userProfile ? win32.join(userProfile, '.cargo', 'bin') : '',
    userProfile ? win32.join(userProfile, 'scoop', 'shims') : ''
  ].filter(Boolean)
}

/** Common per-user and package-manager bin directories on macOS / Linux. */
export function commonPosixBinDirs(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string[] {
  const xdgBin = env.XDG_BIN_HOME?.trim()
  return [
    xdgBin || '',
    home ? posix.join(home, '.local', 'bin') : '',
    home ? posix.join(home, 'bin') : '',
    home ? posix.join(home, '.npm-global', 'bin') : '',
    home ? posix.join(home, '.bun', 'bin') : '',
    home ? posix.join(home, '.cargo', 'bin') : '',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/home/linuxbrew/.linuxbrew/bin'
  ].filter(Boolean)
}

async function defaultLookupWhere(name: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('where', [name], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true
    })
    return stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

async function defaultLookupRegPathDirs(env: NodeJS.ProcessEnv): Promise<string[]> {
  const keys = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
  ]
  const outputs = await Promise.all(
    keys.map((key) =>
      execFileAsync('reg', ['query', key, '/v', 'Path'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      })
        .then((r) => r.stdout)
        .catch(() => '')
    )
  )
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const stdout of outputs) {
    if (!stdout) continue
    for (const dir of parseRegQueryPath(stdout, env)) {
      const norm = dir.toLowerCase()
      if (seen.has(norm)) continue
      seen.add(norm)
      dirs.push(dir)
    }
  }
  return dirs
}

/** Fast in-process scan of `env.PATH` (avoids spawning `where` / `sh` on PATH hits). */
function scanEnvPathDirs(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const pathKey =
    platform === 'win32'
      ? Object.keys(env).find((k) => k.toUpperCase() === 'PATH')
      : 'PATH'
  const raw = pathKey ? env[pathKey] : undefined
  if (!raw) return []
  const sep = platform === 'win32' ? ';' : ':'
  return raw
    .split(sep)
    .map((p) => p.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean)
}

async function defaultLookupPosixCommand(name: string): Promise<string | undefined> {
  // `command` is a shell builtin — execFile('command', ...) always throws ENOENT.
  try {
    const { stdout } = await execFileAsync('sh', ['-c', 'command -v "$1"', 'sh', name], {
      encoding: 'utf8',
      timeout: 5000
    })
    const out = stdout.split(/\r?\n/).find((l) => l.trim())
    return out?.trim()
  } catch {
    return undefined
  }
}

async function defaultLookupPosixLoginCommand(
  name: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | undefined> {
  const shell = env.SHELL?.trim()
  if (!shell || !isAbsolute(shell) || !existsSync(shell)) return undefined
  // Only invoke known POSIX shells with `-lc` to pick up nvm/fnm/asdf/volta/mise PATH.
  if (!/(?:^|\/)(?:bash|zsh|sh|dash|ksh|mksh)$/.test(shell)) return undefined
  try {
    const { stdout } = await execFileAsync(shell, ['-lc', 'command -v "$1"', shell, name], {
      encoding: 'utf8',
      timeout: 5000
    })
    return stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .reverse()
      .find((l) => isAbsoluteOrRelPath(l))
  } catch {
    return undefined
  }
}

function defaultLookupWhereSync(name: string): string[] {
  try {
    return execFileSync('where', [name], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

function defaultLookupRegPathDirsSync(env: NodeJS.ProcessEnv): string[] {
  const keys = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
  ]
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const key of keys) {
    try {
      const stdout = execFileSync('reg', ['query', key, '/v', 'Path'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      for (const dir of parseRegQueryPath(stdout, env)) {
        const norm = dir.toLowerCase()
        if (seen.has(norm)) continue
        seen.add(norm)
        dirs.push(dir)
      }
    } catch {
      /* registry key missing or unreadable */
    }
  }
  return dirs
}

function defaultLookupPosixCommandSync(name: string): string | undefined {
  try {
    const out = execFileSync('sh', ['-c', 'command -v "$1"', 'sh', name], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return out
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim()
  } catch {
    return undefined
  }
}

function defaultLookupPosixLoginCommandSync(
  name: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const shell = env.SHELL?.trim()
  if (!shell || !isAbsolute(shell) || !existsSync(shell)) return undefined
  if (!/(?:^|\/)(?:bash|zsh|sh|dash|ksh|mksh)$/.test(shell)) return undefined
  try {
    const out = execFileSync(shell, ['-lc', 'command -v "$1"', shell, name], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .reverse()
      .find((l) => isAbsoluteOrRelPath(l))
  } catch {
    return undefined
  }
}

/**
 * Resolve an external agent CLI binary across known install directories,
 * current PATH, and refreshed OS PATH (Windows registry or POSIX login shell).
 *
 * Only real existing files are cached; missing binaries return the platform
 * fallback without caching so installing the CLI later works without restarting.
 */
export async function resolveAgentCli(
  opts: ResolveCliOptions,
  deps?: ResolveCliDeps
): Promise<string> {
  const platform = deps?.platform ?? process.platform
  const env = deps?.env ?? process.env
  const isFile = deps?.isFile ?? isExistingFile
  const useCache = deps === undefined
  const cacheKey = opts.cacheKey ?? opts.names[0]
  const accept = (p: string): boolean => {
    if (!p || !isFile(p)) return false
    return opts.filterMatch ? opts.filterMatch(p) : true
  }

  if (useCache && cacheKey) {
    const cached = binCache.get(cacheKey)
    if (cached && accept(cached)) return cached
    if (cached) binCache.delete(cacheKey)
  }

  const remember = (found: string): string => {
    if (useCache && cacheKey) binCache.set(cacheKey, found)
    return found
  }

  // 1. Check explicit per-agent install candidates first (instant, works even
  //    when the GUI app inherited a stale PATH).
  for (const candidate of opts.candidates ?? []) {
    if (accept(candidate)) return remember(candidate)
  }

  if (platform === 'win32') {
    // 2a. Fast in-process scan of current PATH before spawning `where`.
    if (!deps?.lookupWhere) {
      const envDirs = scanEnvPathDirs(env, 'win32')
      for (const name of opts.names) {
        const hits = windowsCandidates(envDirs, [name]).filter(accept)
        const best = pickBestWindowsMatch(hits)
        if (best) return remember(best)
      }
    }
    const lookupWhere = deps?.lookupWhere ?? defaultLookupWhere
    // 2b. Check current process PATH via `where`, respecting command-name priority
    //     and preferring native `.exe` over `.cmd` / `.bat` shims.
    for (const name of opts.names) {
      const hits = (await lookupWhere(name)).filter(accept)
      const best = pickBestWindowsMatch(hits)
      if (best) return remember(best)
    }

    // 3. On miss, query Windows User + System registry PATH directly (handles
    //    CLIs installed after DevTerm launched or started from a stale shell).
    const lookupRegPathDirs = deps?.lookupRegPathDirs ?? (() => defaultLookupRegPathDirs(env))
    const regDirs = await lookupRegPathDirs()
    for (const candidate of windowsCandidates(regDirs, opts.names)) {
      if (accept(candidate)) return remember(candidate)
    }

    return opts.winFallback
  }

  // 2a. Fast in-process scan of current PATH before spawning `sh`.
  if (!deps?.lookupPosixCommand) {
    const envDirs = scanEnvPathDirs(env, platform)
    for (const candidate of posixCandidates(envDirs, opts.names)) {
      if (accept(candidate)) return remember(candidate)
    }
  }

  const lookupPosix = deps?.lookupPosixCommand ?? defaultLookupPosixCommand
  // 2b. Check current process PATH via `command -v`.
  for (const name of opts.names) {
    const hit = await lookupPosix(name)
    if (hit && isAbsoluteOrRelPath(hit) && accept(hit)) return remember(hit)
  }

  // 3. On miss, try the user's login shell PATH (picks up nvm/fnm/asdf/volta/mise).
  const lookupLogin =
    deps?.lookupPosixLoginCommand ?? ((name: string) => defaultLookupPosixLoginCommand(name, env))
  for (const name of opts.names) {
    const hit = await lookupLogin(name)
    if (hit && isAbsoluteOrRelPath(hit) && accept(hit)) return remember(hit)
  }

  return opts.posixFallback
}

/**
 * Synchronous variant of {@link resolveAgentCli} for launchers with a sync API
 * (`codex`, `grok`, `cursor`). Shares the exact same candidate, extension rank,
 * cache, and registry/login-shell fallback logic.
 */
export function resolveAgentCliSync(opts: ResolveCliOptions): string {
  const platform = process.platform
  const env = process.env
  const cacheKey = opts.cacheKey ?? opts.names[0]
  const accept = (p: string): boolean => {
    if (!p || !isExistingFile(p)) return false
    return opts.filterMatch ? opts.filterMatch(p) : true
  }

  if (cacheKey) {
    const cached = binCache.get(cacheKey)
    if (cached && accept(cached)) return cached
    if (cached) binCache.delete(cacheKey)
  }

  const remember = (found: string): string => {
    if (cacheKey) binCache.set(cacheKey, found)
    return found
  }

  for (const candidate of opts.candidates ?? []) {
    if (accept(candidate)) return remember(candidate)
  }

  if (platform === 'win32') {
    const envDirs = scanEnvPathDirs(env, 'win32')
    for (const name of opts.names) {
      const hits = windowsCandidates(envDirs, [name]).filter(accept)
      const best = pickBestWindowsMatch(hits)
      if (best) return remember(best)
    }
    for (const name of opts.names) {
      const hits = defaultLookupWhereSync(name).filter(accept)
      const best = pickBestWindowsMatch(hits)
      if (best) return remember(best)
    }
    const regDirs = defaultLookupRegPathDirsSync(env)
    for (const candidate of windowsCandidates(regDirs, opts.names)) {
      if (accept(candidate)) return remember(candidate)
    }
    return opts.winFallback
  }

  const envDirs = scanEnvPathDirs(env, platform)
  for (const candidate of posixCandidates(envDirs, opts.names)) {
    if (accept(candidate)) return remember(candidate)
  }

  for (const name of opts.names) {
    const hit = defaultLookupPosixCommandSync(name)
    if (hit && isAbsoluteOrRelPath(hit) && accept(hit)) return remember(hit)
  }

  for (const name of opts.names) {
    const hit = defaultLookupPosixLoginCommandSync(name, env)
    if (hit && isAbsoluteOrRelPath(hit) && accept(hit)) return remember(hit)
  }

  return opts.posixFallback
}

/**
 * Simple helper matching the historic `resolveCached(name, win, posix)` signature.
 */
export async function resolveCached(
  name: string,
  winFallback: string,
  posixFallback: string
): Promise<string> {
  const dirs =
    process.platform === 'win32'
      ? commonWindowsBinDirs(process.env, homedir())
      : commonPosixBinDirs(process.env, homedir())
  const candidates =
    process.platform === 'win32' ? windowsCandidates(dirs, [name]) : posixCandidates(dirs, [name])
  return resolveAgentCli({ names: [name], candidates, winFallback, posixFallback })
}

/**
 * Prepend the directory of a resolved CLI binary to `PATH` (preserving the
 * existing key casing, e.g. `Path` on Windows) so child commands spawned by
 * that CLI can find sibling binaries or invoke themselves by bare name.
 */
export function withBinDirOnPath(
  specEnv: Record<string, string>,
  binPath: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (!isAbsoluteOrRelPath(binPath)) return specEnv
  const binDir = platform === 'win32' ? win32.dirname(binPath) : posix.dirname(binPath)
  if (!binDir || binDir === '.') return specEnv
  const sep = platform === 'win32' ? ';' : delimiter
  const existingKey =
    Object.keys(specEnv).find((k) => k.toUpperCase() === 'PATH') ??
    Object.keys(baseEnv).find((k) => k.toUpperCase() === 'PATH') ??
    'PATH'
  const current = specEnv[existingKey] ?? baseEnv[existingKey] ?? ''
  const parts = current
    .split(sep)
    .map((p) => p.trim())
    .filter(Boolean)
  const norm = (p: string) =>
    platform === 'win32' ? p.replace(/[\\/]+$/, '').toLowerCase() : p.replace(/\/+$/, '')
  const target = norm(binDir)
  if (parts.some((p) => norm(p) === target)) return specEnv
  return {
    ...specEnv,
    [existingKey]: [binDir, ...parts].join(sep)
  }
}

/** Canonical primary CLI command name shown in install/error hints. */
export function agentCliCommand(kind: AgentKind): string {
  switch (kind) {
    case 'devterm':
      return 'devterm'
    case 'antigravity':
      return 'agy'
    case 'cursor':
      return 'cursor-agent'
    default:
      return kind
  }
}

/** Safe symlink-aware guard for Cursor so Grok's `~/.grok/bin/agent` never collides. */
export function isNotGrokBinary(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  if (/[\\/]\.grok[\\/]/.test(lower)) return false
  try {
    const resolved = realpathSync(filePath).toLowerCase()
    if (/[\\/]\.grok[\\/]/.test(resolved)) return false
  } catch {
    /* ignore unreadable symlink target; caller's isFile check handles it */
  }
  return true
}
