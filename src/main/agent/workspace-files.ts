import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import { dirname, isAbsolute, join, posix, resolve } from 'path'
import { promisify } from 'util'
import type { WorkspaceFileEntry, WorkspaceFileSearchResult } from '@shared/types'
import { looksBinary } from '../fs/content'
import type { SSHManager } from '../ssh/manager'
import {
  isWindowsRemotePath,
  powershellCommand,
  resolveWindowsRelative,
  toWindowsSftpPath
} from '../ssh/windows-host'
import { shQuote } from '../utils/shell-quote'

const execFileAsync = promisify(execFile)

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.cache',
  '.idea',
  '.vs'
])

const MAX_INDEX_FILES = 5000
const MAX_WALK_DEPTH = 9
const CACHE_TTL_MS = 20_000
const MAX_DEFAULT_FILE_BYTES = 48_000
const MAX_DEFAULT_TOTAL_BYTES = 160_000

interface IndexedEntry {
  entry: WorkspaceFileEntry
  nameLower: string
  pathLower: string
  depth: number
}

interface CachedIndex {
  cwd: string
  at: number
  entries: IndexedEntry[]
}

const indexCache = new Map<string, CachedIndex>()

function countDepth(path: string): number {
  let depth = 1
  for (let i = 0; i < path.length; i++) {
    if (path.charCodeAt(i) === 47) depth++
  }
  return depth
}

function isWordBoundaryChar(code: number): boolean {
  // '-', '_', '.', '/'
  return code === 45 || code === 95 || code === 46 || code === 47
}

function toIndexedEntries(entries: readonly WorkspaceFileEntry[]): IndexedEntry[] {
  const out = new Array<IndexedEntry>(entries.length)
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    out[i] = {
      entry,
      nameLower: entry.name.toLowerCase(),
      pathLower: entry.path.toLowerCase(),
      depth: countDepth(entry.path)
    }
  }
  return out
}

/** Clear cached file index for a session (or all sessions when omitted). */
export function clearWorkspaceFileCache(sessionId?: string): void {
  if (!sessionId) {
    indexCache.clear()
    return
  }
  for (const key of indexCache.keys()) {
    if (key.startsWith(`${sessionId}:`)) indexCache.delete(key)
  }
}

/** Normalize a relative path to clean POSIX forward-slash form without leading `./`. */
export function normalizeRelativePath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  return cleaned
}

/** Convert a list of relative file paths into sorted unique file + parent directory entries. */
export function buildEntriesFromPaths(
  paths: Iterable<string>,
  opts?: { includeDirs?: boolean; limit?: number }
): WorkspaceFileEntry[] {
  const includeDirs = opts?.includeDirs !== false
  const limit = opts?.limit ?? MAX_INDEX_FILES
  const seen = new Set<string>()
  const entries: WorkspaceFileEntry[] = []

  const addEntry = (rel: string, isDir: boolean): void => {
    const clean = normalizeRelativePath(rel)
    if (!clean || clean === '.' || clean === '..') return
    if (clean.split('/').some((seg) => IGNORED_DIRS.has(seg))) return
    const key = `${isDir ? 'd' : 'f'}:${clean}`
    if (seen.has(key)) return
    seen.add(key)
    const slash = clean.lastIndexOf('/')
    const name = slash >= 0 ? clean.slice(slash + 1) : clean
    const dir = slash >= 0 ? clean.slice(0, slash) : ''
    entries.push({ path: clean, name, dir, isDir })
  }

  for (const raw of paths) {
    if (entries.length >= limit) break
    const isDirHint = raw.endsWith('/') || raw.endsWith('\\')
    const clean = normalizeRelativePath(raw)
    if (!clean) continue
    addEntry(clean, isDirHint)
    if (includeDirs) {
      let parent = clean
      for (;;) {
        const slash = parent.lastIndexOf('/')
        if (slash <= 0) break
        parent = parent.slice(0, slash)
        addEntry(parent, true)
      }
    }
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? 1 : -1
    const depthDiff = countDepth(a.path) - countDepth(b.path)
    if (depthDiff !== 0) return depthDiff
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })

  return entries
}

function scoreIndexedEntry(item: IndexedEntry, q: string): number | null {
  if (!q) {
    // Empty query (`@`): prefer shallow files first, then folders.
    return (item.entry.isDir ? 10 : 100) - item.depth * 5
  }
  const name = item.nameLower
  const full = item.pathLower

  if (name === q) return 1000 - full.length * 0.01
  if (full === q) return 980
  if (name.startsWith(q)) return 850 - name.length * 0.1
  if (full.startsWith(q)) return 780 - full.length * 0.05

  const nameIdx = name.indexOf(q)
  if (nameIdx >= 0) {
    const wordBoundary = nameIdx === 0 || isWordBoundaryChar(name.charCodeAt(nameIdx - 1))
    return (wordBoundary ? 720 : 650) - nameIdx - full.length * 0.02
  }

  const fullIdx = full.indexOf(q)
  if (fullIdx >= 0) {
    const wordBoundary = fullIdx === 0 || isWordBoundaryChar(full.charCodeAt(fullIdx - 1))
    return (wordBoundary ? 600 : 540) - fullIdx * 0.5 - full.length * 0.02
  }

  // Fuzzy subsequence match across full path (bonus on segment boundaries).
  let qi = 0
  let consecutive = 0
  let score = 200
  const qLen = q.length
  const fullLen = full.length
  let targetChar = q.charCodeAt(0)
  for (let i = 0; i < fullLen; i++) {
    if (full.charCodeAt(i) === targetChar) {
      qi++
      consecutive++
      score += consecutive * 8
      if (i === 0 || isWordBoundaryChar(full.charCodeAt(i - 1))) score += 20
      if (qi === qLen) break
      targetChar = q.charCodeAt(qi)
    } else {
      consecutive = 0
    }
  }
  if (qi < qLen) return null
  return score - fullLen * 0.2 - (item.entry.isDir ? 15 : 0)
}

/**
 * Score a candidate file/folder against a user `@query`.
 * Returns `null` when it does not match, or a higher-is-better numeric score.
 */
export function scoreWorkspaceFile(entry: WorkspaceFileEntry, rawQuery: string): number | null {
  const q = rawQuery.trim().toLowerCase().replace(/\\/g, '/')
  return scoreIndexedEntry(
    {
      entry,
      nameLower: entry.name.toLowerCase(),
      pathLower: entry.path.toLowerCase(),
      depth: countDepth(entry.path)
    },
    q
  )
}

function rankIndexedFiles(
  indexed: readonly IndexedEntry[],
  rawQuery: string,
  limit = 30
): WorkspaceFileEntry[] {
  const q = rawQuery.trim().toLowerCase().replace(/\\/g, '/')
  const max = Math.max(1, limit)
  const scored: Array<{ entry: WorkspaceFileEntry; score: number }> = []
  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i]
    const s = scoreIndexedEntry(item, q)
    if (s !== null) scored.push({ entry: item.entry, score: s })
  }
  scored.sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0
  )
  return scored.slice(0, max).map((x) => x.entry)
}

/** Fuzzy-search workspace entries for `@` mention autocomplete. */
export function rankWorkspaceFiles(
  entries: readonly WorkspaceFileEntry[],
  query: string,
  limit = 30
): WorkspaceFileEntry[] {
  return rankIndexedFiles(toIndexedEntries(entries), query, limit)
}

async function listLocalViaGit(cwd: string): Promise<string[] | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard'],
      { cwd, timeout: 4000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }
    )
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    return lines.length > 0 ? lines.slice(0, MAX_INDEX_FILES) : null
  } catch {
    return null
  }
}

const WALK_CONCURRENCY = 16

async function listLocalViaWalk(cwd: string): Promise<string[]> {
  const results: string[] = []
  let frontier: Array<{ abs: string; rel: string; depth: number }> = [
    { abs: cwd, rel: '', depth: 0 }
  ]

  while (frontier.length > 0 && results.length < MAX_INDEX_FILES) {
    const nextFrontier: Array<{ abs: string; rel: string; depth: number }> = []
    let idx = 0
    const workers = Math.min(WALK_CONCURRENCY, frontier.length)
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (idx < frontier.length && results.length < MAX_INDEX_FILES) {
          const cur = frontier[idx++]
          let dirents
          try {
            dirents = await fs.readdir(cur.abs, { withFileTypes: true })
          } catch {
            continue
          }
          for (const d of dirents) {
            if (results.length >= MAX_INDEX_FILES) break
            const name = d.name
            if (IGNORED_DIRS.has(name) || name === '.DS_Store') continue
            const rel = cur.rel ? `${cur.rel}/${name}` : name
            if (d.isDirectory()) {
              results.push(`${rel}/`)
              if (cur.depth < MAX_WALK_DEPTH) {
                nextFrontier.push({ abs: join(cur.abs, name), rel, depth: cur.depth + 1 })
              }
            } else {
              results.push(rel)
            }
          }
        }
      })
    )
    frontier = nextFrontier
  }
  return results
}

async function indexLocalWorkspace(cwd: string): Promise<WorkspaceFileEntry[]> {
  const gitPaths = await listLocalViaGit(cwd)
  if (gitPaths) return buildEntriesFromPaths(gitPaths)
  const walked = await listLocalViaWalk(cwd)
  return buildEntriesFromPaths(walked)
}

async function indexRemoteWorkspace(
  ssh: SSHManager,
  sessionId: string,
  cwd: string
): Promise<WorkspaceFileEntry[]> {
  const ctx = ssh.getContext(sessionId)
  const isWindows = ctx?.os === 'windows' || isWindowsRemotePath(cwd)

  try {
    if (isWindows) {
      const psScript = [
        `$root = '${cwd.replace(/'/g, "''")}';`,
        `if (-not (Test-Path -LiteralPath $root)) { exit 0 }`,
        `$skip = @('.git','node_modules','dist','out','build','.next','target','__pycache__','.venv','venv');`,
        `Set-Location -LiteralPath $root;`,
        `$git = Get-Command git -ErrorAction SilentlyContinue;`,
        `if ($git) { $out = & git ls-files --cached --others --exclude-standard 2>$null; if ($LASTEXITCODE -eq 0 -and $out) { $out | Select-Object -First ${MAX_INDEX_FILES}; exit 0 } }`,
        `Get-ChildItem -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $p = $_.FullName.Substring($root.Length).TrimStart('\\','/'); -not ($p.Split('\\') | Where-Object { $skip -contains $_ }) } | Select-Object -First ${MAX_INDEX_FILES} | ForEach-Object { $p = $_.FullName.Substring($root.Length).TrimStart('\\','/') -replace '\\\\','/'; if ($_.PSIsContainer) { "$p/" } else { $p } }`
      ].join(' ')
      const res = await ssh.exec(sessionId, powershellCommand(psScript), 8000)
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      if (lines.length > 0) return buildEntriesFromPaths(lines)
    } else {
      const qCwd = shQuote(cwd)
      const cmd =
        `cd ${qCwd} 2>/dev/null || exit 0; ` +
        `if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then ` +
        `git ls-files --cached --others --exclude-standard 2>/dev/null | head -n ${MAX_INDEX_FILES}; ` +
        `else ` +
        `find . -maxdepth 7 \\( -name .git -o -name node_modules -o -name dist -o -name out -o -name build -o -name .next -o -name target -o -name __pycache__ -o -name .venv -o -name venv \\) -prune -o -print 2>/dev/null | sed 's|^\\./||' | head -n ${MAX_INDEX_FILES}; ` +
        `fi`
      const res = await ssh.exec(sessionId, cmd, 8000)
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && l !== '.')
      if (lines.length > 0) return buildEntriesFromPaths(lines)
    }
  } catch {
    /* fall back to SFTP single-level listing */
  }

  // Fallback for restricted/SFTP-only remotes
  try {
    const sftp = await ssh.getSftp(sessionId)
    const { listRemote } = await import('../ssh/sftp')
    const target = isWindows ? toWindowsSftpPath(cwd) : cwd
    const listing = await listRemote(sftp, target)
    return buildEntriesFromPaths(
      listing.entries.map((e) => (e.isDir ? `${e.name}/` : e.name)),
      { includeDirs: false }
    )
  } catch {
    return []
  }
}

/**
 * Search files/directories in a local or remote session's active working directory
 * without touching the interactive shell or shell history.
 */
export async function searchSessionWorkspaceFiles(opts: {
  sessionId: string
  sessionKind: 'local' | 'remote'
  cwd?: string
  query?: string
  limit?: number
  forceRefresh?: boolean
  ssh?: SSHManager
}): Promise<WorkspaceFileSearchResult> {
  const cwd = opts.cwd?.trim() || (opts.sessionKind === 'local' ? process.cwd() : '.')
  const cacheKey = `${opts.sessionId}:${opts.sessionKind}:${cwd}`
  const now = Date.now()
  const cached = !opts.forceRefresh ? indexCache.get(cacheKey) : undefined

  let indexed: IndexedEntry[]
  if (cached && now - cached.at < CACHE_TTL_MS) {
    indexed = cached.entries
  } else if (opts.sessionKind === 'local') {
    indexed = toIndexedEntries(await indexLocalWorkspace(cwd))
    indexCache.set(cacheKey, { cwd, at: now, entries: indexed })
  } else {
    if (!opts.ssh) {
      return { cwd, entries: [], total: 0 }
    }
    const resolvedCwd =
      cwd === '.'
        ? (await opts.ssh.exec(opts.sessionId, 'pwd', 4000).catch(() => ({ stdout: '' }))).stdout
            .trim()
            .split(/\r?\n/)[0] || '.'
        : cwd
    indexed = toIndexedEntries(await indexRemoteWorkspace(opts.ssh, opts.sessionId, resolvedCwd))
    indexCache.set(cacheKey, { cwd: resolvedCwd, at: now, entries: indexed })
  }

  const matches = rankIndexedFiles(indexed, opts.query ?? '', opts.limit ?? 30)
  return {
    cwd,
    entries: matches,
    total: indexed.length
  }
}

export interface MentionedFileSnapshot {
  path: string
  isDir: boolean
  content?: string
  truncated?: boolean
  error?: string
}

/**
 * Read `@mentioned` files/folders safely (local `fs` or remote SFTP) in parallel
 * while preserving order and enforcing the total context byte budget.
 */
export async function readMentionedFiles(opts: {
  sessionId: string
  sessionKind: 'local' | 'remote'
  cwd?: string
  paths: string[]
  ssh?: SSHManager
  maxFileBytes?: number
  maxTotalBytes?: number
}): Promise<MentionedFileSnapshot[]> {
  const maxFile = opts.maxFileBytes ?? MAX_DEFAULT_FILE_BYTES
  const maxTotal = opts.maxTotalBytes ?? MAX_DEFAULT_TOTAL_BYTES
  const cleaned = opts.paths.map((p) => p.trim()).filter(Boolean)
  if (cleaned.length === 0) return []

  const sftpPromise =
    opts.sessionKind === 'remote' && opts.ssh ? opts.ssh.getSftp(opts.sessionId).catch(() => null) : null

  const readOne = async (clean: string): Promise<MentionedFileSnapshot> => {
    if (opts.sessionKind === 'local') {
      const base = opts.cwd?.trim() || process.cwd()
      const abs = isAbsolute(clean) ? clean : resolve(base, clean)
      try {
        const st = await fs.stat(abs)
        if (st.isDirectory()) {
          const items = await fs.readdir(abs, { withFileTypes: true })
          const listing = items
            .filter((d) => !IGNORED_DIRS.has(d.name))
            .slice(0, 120)
            .map((d) => `${d.name}${d.isDirectory() ? '/' : ''}`)
            .join('\n')
          return { path: clean, isDir: true, content: listing }
        }
        const fh = await fs.open(abs, 'r')
        try {
          const buf = Buffer.alloc(maxFile + 1)
          const { bytesRead } = await fh.read(buf, 0, maxFile + 1, 0)
          const slice = buf.subarray(0, bytesRead)
          if (looksBinary(slice)) {
            return { path: clean, isDir: false, error: 'binary file (not inlined)' }
          }
          const truncated = bytesRead > maxFile
          const text = slice.subarray(0, maxFile).toString('utf8')
          return { path: clean, isDir: false, content: text, truncated }
        } finally {
          await fh.close()
        }
      } catch (err) {
        return {
          path: clean,
          isDir: false,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }

    if (!opts.ssh) {
      return { path: clean, isDir: false, error: 'SSH session unavailable' }
    }
    const cwd = opts.cwd?.trim()
    const ctx = opts.ssh.getContext(opts.sessionId)
    const isWin = ctx?.os === 'windows' || isWindowsRemotePath(cwd ?? '') || isWindowsRemotePath(clean)
    const target = isWin
      ? toWindowsSftpPath(resolveWindowsRelative(cwd, clean))
      : clean.startsWith('/')
        ? clean
        : cwd
          ? posix.join(cwd, clean)
          : clean
    try {
      const sftp = await sftpPromise
      if (!sftp) return { path: clean, isDir: false, error: 'SFTP unavailable' }
      const stat = await new Promise<{ isDirectory: () => boolean }>((res, rej) =>
        sftp.stat(target, (err, st) => (err ? rej(err) : res(st)))
      )
      if (stat.isDirectory()) {
        const { listRemote } = await import('../ssh/sftp')
        const listed = await listRemote(sftp, target)
        const listing = listed.entries
          .slice(0, 120)
          .map((e) => `${e.name}${e.isDir ? '/' : ''}`)
          .join('\n')
        return { path: clean, isDir: true, content: listing }
      }
      const { data, truncated } = await new Promise<{ data: Buffer; truncated: boolean }>(
        (res, rej) => {
          sftp.open(target, 'r', (openErr, handle) => {
            if (openErr) return rej(openErr)
            const buf = Buffer.alloc(maxFile + 1)
            sftp.read(handle, buf, 0, maxFile + 1, 0, (readErr, bytesRead) => {
              sftp.close(handle, () => undefined)
              if (readErr) return rej(readErr)
              res({ data: buf.subarray(0, bytesRead), truncated: bytesRead > maxFile })
            })
          })
        }
      )
      if (looksBinary(data)) {
        return { path: clean, isDir: false, error: 'binary file (not inlined)' }
      }
      const text = data.subarray(0, maxFile).toString('utf8')
      return { path: clean, isDir: false, content: text, truncated }
    } catch (err) {
      return {
        path: clean,
        isDir: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  // Read up to 6 mentioned files concurrently, then apply the total byte budget in order.
  const rawResults = new Array<MentionedFileSnapshot>(cleaned.length)
  let next = 0
  const workers = Math.min(6, cleaned.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < cleaned.length) {
        const i = next++
        rawResults[i] = await readOne(cleaned[i])
      }
    })
  )

  let usedBytes = 0
  const results: MentionedFileSnapshot[] = []
  for (const item of rawResults) {
    if (item.error || item.content === undefined) {
      results.push(item)
      continue
    }
    const remaining = maxTotal - usedBytes
    if (remaining <= 0) {
      results.push({ path: item.path, isDir: false, error: 'skipped (context byte budget reached)' })
      continue
    }
    const bytes = Buffer.byteLength(item.content, 'utf8')
    if (bytes <= remaining) {
      usedBytes += bytes
      results.push(item)
    } else {
      const sliced = Buffer.from(item.content, 'utf8').subarray(0, remaining).toString('utf8')
      usedBytes = maxTotal
      results.push({ ...item, content: sliced, truncated: true })
    }
  }

  return results
}

/**
 * Format a user prompt with its `@mentioned` files.
 * - When `inlineFiles` is provided (e.g., remote `local-bridge` where the local
 *   CLI cannot read remote paths directly without an MCP call), includes the
 *   file contents in clean `<referenced_files>` blocks so the agent sees them immediately.
 * - When the agent runs natively in the workspace (local or `remote-native`),
 *   cleanly notes the referenced workspace paths without bloating tokens.
 */
export function formatPromptWithMentions(
  prompt: string,
  mentions: Array<{ path: string; isDir?: boolean }>,
  snapshots?: MentionedFileSnapshot[]
): string {
  const trimmed = prompt.trim()
  if (mentions.length === 0) return trimmed

  const snapByPath = new Map((snapshots ?? []).map((s) => [s.path, s]))
  const blocks: string[] = []
  const barePaths: string[] = []

  for (const m of mentions) {
    const snap = snapByPath.get(m.path)
    if (snap && snap.content !== undefined) {
      const header = snap.isDir
        ? `Directory: ${snap.path}/`
        : `File: ${snap.path}${snap.truncated ? ' (truncated)' : ''}`
      blocks.push(`<file path="${m.path}">\n${header}\n\`\`\`\n${snap.content}\n\`\`\`\n</file>`)
    } else {
      barePaths.push(m.path)
    }
  }

  const parts: string[] = []
  if (blocks.length > 0) {
    parts.push(`<referenced_files>\n${blocks.join('\n\n')}\n</referenced_files>`)
  }
  if (barePaths.length > 0) {
    const missingFromPrompt = barePaths.filter((p) => !trimmed.includes(p))
    if (missingFromPrompt.length > 0) {
      parts.push(
        `Referenced workspace paths:\n${missingFromPrompt.map((p) => `- ${p}`).join('\n')}`
      )
    }
  }
  if (trimmed) parts.push(trimmed)
  return parts.join('\n\n')
}

export function parentDirOf(filePath: string): string {
  const dir = dirname(filePath)
  return dir === '.' ? '' : dir
}
