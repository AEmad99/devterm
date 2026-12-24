import { randomUUID } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export interface WorkspaceHostMeta {
  hostKey: string
  hostLabel?: string
  connectionId?: string
  updatedAt: number
}

const WORKSPACE_META_FILE = '.devterm-workspace.json'

/** Sanitize an identifier into a cross-platform (Windows + POSIX) safe directory name. */
export function safeDirSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96)
  return cleaned || 'default'
}

/**
 * Deterministic, persistent local workspace directory for a remote host.
 * Replaces throwaway `tmpdir()/devterm-<kind>-*` directories so every agent CLI
 * sees a stable `cwd` across reconnects and restarts (enabling native `/resume`,
 * `--continue`, project memory, and one-time folder trust) without polluting
 * the OS temp folder or CLI project indexes.
 */
export function resolveAgentWorkspaceDir(
  dataRoot: string,
  hostKey: string,
  meta?: { hostLabel?: string; connectionId?: string }
): string {
  const dir = join(dataRoot, 'agent-workspaces', safeDirSegment(hostKey))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (meta) {
    try {
      const payload: WorkspaceHostMeta = {
        hostKey,
        hostLabel: meta.hostLabel,
        connectionId: meta.connectionId,
        updatedAt: Date.now()
      }
      writeFileSync(join(dir, WORKSPACE_META_FILE), JSON.stringify(payload, null, 2), {
        mode: 0o600
      })
    } catch {
      /* best-effort metadata marker */
    }
  }
  return dir
}

/** Read the host metadata marker inside a persistent DevTerm remote workspace. */
export function readWorkspaceHostMeta(workspaceDir: string): WorkspaceHostMeta | null {
  try {
    const raw = readFileSync(join(workspaceDir, WORKSPACE_META_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<WorkspaceHostMeta>
    if (typeof parsed.hostKey === 'string' && parsed.hostKey) {
      return {
        hostKey: parsed.hostKey,
        hostLabel: typeof parsed.hostLabel === 'string' ? parsed.hostLabel : undefined,
        connectionId: typeof parsed.connectionId === 'string' ? parsed.connectionId : undefined,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
      }
    }
  } catch {
    /* not a DevTerm workspace dir */
  }
  return null
}

/**
 * Persistent per-agent home/data directory under `userData/agent-homes/<kind>`.
 * Unlike throwaway temp homes, sessions, chat histories, and auth caches saved
 * here survive agent closes and app restarts.
 */
export function resolveAgentHomeDir(dataRoot: string, kind: string): string {
  const dir = join(dataRoot, 'agent-homes', safeDirSegment(kind))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** Shared directory for small transient per-session MCP bridge config files. */
export function resolveAgentRuntimeDir(dataRoot: string): string {
  const dir = join(dataRoot, 'agent-runtime')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/**
 * Write a transient per-session runtime file (e.g. an MCP config JSON carrying
 * the ephemeral localhost port + bearer token) under `userData/agent-runtime/`.
 * Returns an idempotent cleanup that deletes only this file.
 */
export function createRuntimeFile(
  dataRoot: string,
  prefix: string,
  ext: string,
  content: string
): { path: string; cleanup: () => void } {
  const dir = resolveAgentRuntimeDir(dataRoot)
  const file = join(dir, `${safeDirSegment(prefix)}-${randomUUID().slice(0, 12)}${ext}`)
  writeFileSync(file, content, { mode: 0o600 })
  let cleaned = false
  return {
    path: file,
    cleanup: () => {
      if (cleaned) return
      cleaned = true
      try {
        if (existsSync(file)) unlinkSync(file)
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Create a transient subdir inside `userData/agent-runtime/` for CLIs whose
 * config root must be a directory (e.g. Muse `XDG_CONFIG_HOME`) while keeping
 * their data/session directory persistent.
 */
export function createRuntimeDir(
  dataRoot: string,
  prefix: string
): { dir: string; cleanup: () => void } {
  const root = resolveAgentRuntimeDir(dataRoot)
  const dir = join(root, `${safeDirSegment(prefix)}-${randomUUID().slice(0, 12)}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let cleaned = false
  return {
    dir,
    cleanup: () => {
      if (cleaned) return
      cleaned = true
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
}

/** Sweep crashed/orphaned transient MCP config files under `userData/agent-runtime/`. */
export function sweepStaleRuntimeFiles(dataRoot: string, maxAgeMs = 12 * 60 * 60 * 1000): void {
  const dir = join(dataRoot, 'agent-runtime')
  if (!existsSync(dir)) return
  try {
    for (const entry of readdirSync(dir)) {
      // Keep the reusable Pi bridge extension script in place.
      if (entry === 'devterm-mcp.mjs') continue
      const full = join(dir, entry)
      try {
        const st = statSync(full)
        if (Date.now() - st.mtimeMs < maxAgeMs) continue
        rmSync(full, { recursive: true, force: true })
      } catch {
        /* ignore individual failures */
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * Safely remove `serverName` from a JSON MCP config file only if its URL still
 * matches `expectedUrl` (so closing an older pane never clobbers a newer pane).
 * Removes the file if no servers remain and `removeIfEmpty` is true.
 */
export function scrubJsonMcpEntry(
  filePath: string,
  serverName: string,
  expectedUrl: string,
  opts?: { rootKey?: 'mcpServers' | 'mcp' | 'mcp_servers'; removeIfEmpty?: boolean }
): void {
  const rootKey = opts?.rootKey ?? 'mcpServers'
  try {
    if (!existsSync(filePath)) return
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
    if (!raw.trim()) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const group = parsed[rootKey]
    if (!group || typeof group !== 'object' || Array.isArray(group)) return
    const servers = { ...(group as Record<string, unknown>) }
    const entry = servers[serverName] as { url?: unknown; serverUrl?: unknown } | undefined
    if (!entry) return
    if (entry.url !== expectedUrl && entry.serverUrl !== expectedUrl) return
    delete servers[serverName]
    if (opts?.removeIfEmpty && Object.keys(servers).length === 0) {
      const otherKeys = Object.keys(parsed).filter((k) => k !== rootKey)
      if (otherKeys.length === 0) {
        unlinkSync(filePath)
        return
      }
    }
    parsed[rootKey] = servers
    writeFileSync(filePath, JSON.stringify(parsed, null, 2), { mode: 0o600 })
  } catch {
    /* best-effort scrub */
  }
}

/**
 * Encode a filesystem path the way Claude Code names subdirectories under
 * `~/.claude/projects/` (each path separator, colon, space, or dot becomes `-`).
 */
export function claudeProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9_-]/g, '-')
}

/**
 * Check whether Claude Code already has at least one saved JSONL conversation
 * for `cwd`, so `--continue` is only passed when a session actually exists.
 */
export function hasClaudeSessionForCwd(cwd: string, home: string = homedir()): boolean {
  const projectsDir = join(home, '.claude', 'projects')
  if (!existsSync(projectsDir)) return false
  const exactSlug = claudeProjectSlug(cwd)
  const collapsed = cwd.replace(/[:\\/ ]+/g, '-').replace(/^-+/, '-')
  const candidates = new Set<string>([
    exactSlug.toLowerCase(),
    exactSlug.replace(/^-/, '').toLowerCase(),
    collapsed.toLowerCase()
  ])
  try {
    for (const dirName of readdirSync(projectsDir)) {
      if (!candidates.has(dirName.toLowerCase())) continue
      const full = join(projectsDir, dirName)
      try {
        if (!statSync(full).isDirectory()) continue
        const files = readdirSync(full)
        if (files.some((f) => f.endsWith('.jsonl'))) return true
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return false
}
